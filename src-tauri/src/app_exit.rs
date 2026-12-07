//! App exit. The provider processes (the Codex app-server, Claude Code and
//! Cursor turns, kept Claude processes) are stopped before the process
//! exits, and the main thread never waits on the async runtime to do it.
//!
//! The stops await the runtime: locks, child exits and their own timeouts.
//! A thread outside the runtime that blocks on it does not drive its timers
//! or I/O; an idle worker does. A worker answering a command reply to the
//! webview waits for the main thread (WebKit runs that reply there). If the
//! main thread blocks on the runtime meanwhile, and that worker was the one
//! driving timers, nothing fires again, not even the stops' own timeouts, and
//! quitting hangs for good.
//!
//! So an exit request is held back while a helper thread stops everything,
//! then requested again. Where an exit cannot be held back (a restart, or the
//! run loop already ending) the main thread waits for the same stops, bounded
//! by the wall clock alone. Either way, once the stops end or `BUDGET` has
//! passed, every provider process still running is killed by pid (only while
//! it is still this app's own child), without the runtime and without
//! waiting on any lock a task can hold.
//!
//! Every Claude and Cursor process is recorded here as it is spawned, so the
//! fallback reaches it even when no turn map or stop still holds it, and no
//! new one is spawned once the exit began. Those kills are bounded too: each
//! runs on its own thread (on Windows it is a `taskkill` process) and the
//! exit waits for them only until `KILL_WAIT`.

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError,
    },
    thread,
    time::{Duration, Instant},
};

use tauri::{AppHandle, ExitRequestApi, Manager};

use crate::{
    claude_warm, identity_still_managed, kill_managed_process_tree, managed_identity_for, observe_process,
    server_identity, ClaudeState, ManagedProcessIdentity, ObservedProcess, RuntimeState,
};

/// How long the stops may take before the remaining processes are killed.
/// The Codex stop allows 2.5 s, each Claude or Cursor turn 1-2 s, and kept
/// Claude processes 3 s; a normal quit finishes well within it.
pub(crate) const BUDGET: Duration = Duration::from_secs(6);
/// How long the fallback kills may take, all together. On Windows each is a
/// `taskkill` process that could itself stall.
const KILL_WAIT: Duration = Duration::from_secs(3);
/// Spawned children are pruned (reaped ones dropped) past this many.
const PRUNE_AT: usize = 32;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
struct Progress {
    started: Option<Instant>,
    stopped: bool,
}

/// One app exit: the stops run once, on their own thread; the final step
/// (fallback kills and the remaining cleanup) runs once, after them.
pub(crate) struct Shutdown {
    budget: Duration,
    progress: Mutex<Progress>,
    changed: Condvar,
    closed: Mutex<bool>,
    finished: AtomicBool,
    repeating: AtomicBool,
}

impl Shutdown {
    pub(crate) const fn new(budget: Duration) -> Self {
        Self {
            budget,
            progress: Mutex::new(Progress { started: None, stopped: false }),
            changed: Condvar::new(),
            closed: Mutex::new(false),
            finished: AtomicBool::new(false),
            repeating: AtomicBool::new(false),
        }
    }

    pub(crate) fn finished(&self) -> bool {
        self.finished.load(Ordering::Acquire)
    }

    /// True for the one caller that should request the exit again.
    fn claim_repeat(&self) -> bool {
        !self.repeating.swap(true, Ordering::AcqRel)
    }

    /// Starts `stops` on their own thread, once. Returns when they started.
    fn begin(&'static self, stops: impl FnOnce() + Send + 'static) -> Instant {
        let mut progress = lock(&self.progress);
        if let Some(started) = progress.started {
            return started;
        }
        let started = Instant::now();
        progress.started = Some(started);
        drop(progress);
        struct Stopped(&'static Shutdown);
        impl Drop for Stopped {
            // Also on a panic, so nobody waits out the budget for nothing.
            fn drop(&mut self) {
                lock(&self.0.progress).stopped = true;
                self.0.changed.notify_all();
            }
        }
        let spawned = thread::Builder::new()
            .name("mythra-exit-stops".into())
            .spawn(move || {
                let _stopped = Stopped(self);
                stops();
            });
        if spawned.is_err() {
            // The fallback kills below still run.
            drop(Stopped(self));
        }
        started
    }

    /// Waits, by the wall clock only, until the stops ended or `deadline`.
    fn wait_until(&self, deadline: Instant) -> bool {
        let mut progress = lock(&self.progress);
        while !progress.stopped {
            let now = Instant::now();
            if now >= deadline {
                return false;
            }
            progress = self
                .changed
                .wait_timeout(progress, deadline - now)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        true
    }

    /// Runs the stops (once) and waits for them within the budget, then runs
    /// `close` (once). A second caller returns only after `close` finished.
    /// Never blocks on the async runtime.
    pub(crate) fn settle(&'static self, stops: impl FnOnce() + Send + 'static, close: impl FnOnce()) {
        if self.finished() {
            return;
        }
        let started = self.begin(stops);
        self.wait_until(started + self.budget);
        let mut closed = lock(&self.closed);
        if !*closed {
            close();
            *closed = true;
            self.finished.store(true, Ordering::Release);
        }
    }
}

fn shutdown() -> &'static Shutdown {
    static SHUTDOWN: Shutdown = Shutdown::new(BUDGET);
    &SHUTDOWN
}

/// Provider processes a stop took over (and may still be stopping), as
/// identities read while the process was known to be ours.
fn noted() -> &'static Mutex<Vec<ManagedProcessIdentity>> {
    static NOTED: OnceLock<Mutex<Vec<ManagedProcessIdentity>>> = OnceLock::new();
    NOTED.get_or_init(Default::default)
}

/// Records a provider process a stop is about to cut off, so the fallback can
/// still kill it if that stop never finishes.
pub(crate) fn note(pid: Option<u32>) {
    if let Some(pid) = pid {
        let identity = managed_identity_for(pid);
        lock(noted()).push(identity);
    }
}

#[derive(Default)]
struct Children {
    /// Set once the exit began: nothing is spawned after it.
    closing: bool,
    /// Every Claude and Cursor process spawned, kept while it may still be
    /// this app's child (pruned only once the OS no longer reports it so).
    spawned: Vec<ManagedProcessIdentity>,
}

fn children() -> &'static Mutex<Children> {
    static CHILDREN: OnceLock<Mutex<Children>> = OnceLock::new();
    CHILDREN.get_or_init(Default::default)
}

pub(crate) const QUITTING: &str = "Mythra Code is quitting, so no new provider process was started.";

/// Spawns a Claude or Cursor process unless the app is exiting, and records
/// its identity for the exit's fallback in the same step, so no process can
/// start unrecorded between a turn map being drained and the fallback.
pub(crate) fn spawn_child(spawn: impl FnOnce() -> std::io::Result<tokio::process::Child>) -> Result<tokio::process::Child, String> {
    spawn_recorded(children(), spawn)
}

fn spawn_recorded(
    children: &Mutex<Children>,
    spawn: impl FnOnce() -> std::io::Result<tokio::process::Child>,
) -> Result<tokio::process::Child, String> {
    let mut children = lock(children);
    if children.closing {
        return Err(QUITTING.into());
    }
    let child = spawn().map_err(|error| error.to_string())?;
    if let Some(pid) = child.id() {
        if children.spawned.len() >= PRUNE_AT {
            let own = std::process::id();
            children.spawned.retain(|identity| identity_still_managed(*identity, observe_process(identity.pid), own));
        }
        children.spawned.push(managed_identity_for(pid));
    }
    Ok(child)
}

/// Fences new spawns and returns every child spawned so far.
fn close_spawning() -> Vec<ManagedProcessIdentity> {
    close_recorded(children())
}

fn close_recorded(children: &Mutex<Children>) -> Vec<ManagedProcessIdentity> {
    let mut children = lock(children);
    children.closing = true;
    children.spawned.clone()
}

/// `RunEvent::ExitRequested`, after the app window has been closed. Holds the
/// exit back while a helper thread stops everything, then requests it again.
/// A restart cannot be held back: it waits here, bounded.
pub(crate) fn exit_requested(app: &AppHandle, code: Option<i32>, api: &ExitRequestApi) {
    let exit = shutdown();
    if code == Some(tauri::RESTART_EXIT_CODE) || exit.finished() {
        settle(app);
        return;
    }
    api.prevent_exit();
    if !exit.claim_repeat() {
        // A helper is already stopping everything and will exit.
        return;
    }
    let code = code.unwrap_or(0);
    let helper = app.clone();
    let spawned = thread::Builder::new()
        .name("mythra-exit".into())
        .spawn(move || {
            settle(&helper);
            helper.exit(code);
        });
    if spawned.is_err() {
        settle(app);
        app.exit(code);
    }
}

/// `RunEvent::Exit`: the process ends after this returns.
pub(crate) fn exiting(app: &AppHandle) {
    settle(app);
}

fn settle(app: &AppHandle) {
    // Fence new provider spawns before anything is stopped.
    lock(children()).closing = true;
    let stopping = app.clone();
    shutdown().settle(move || stop_providers(&stopping), || close(app));
}

/// The ordinary stops. Each is bounded by its own (runtime) timeouts.
fn stop_providers(app: &AppHandle) {
    crate::shutdown_runtime_on_exit(app);
    crate::shutdown_claude_on_exit(app);
    crate::cursor::shutdown_cursor_on_exit(app);
}

/// After the stops ended or ran out of time: kill whatever provider process
/// is still running, then the remaining cleanup, none of which waits on the
/// runtime.
fn close(app: &AppHandle) {
    kill_remaining(app);
    crate::agents::shutdown_agent_bridges_on_exit(app);
    // Per-turn MCP configs and system prompt files of this process.
    crate::shared_mcp::remove_own(app);
    crate::run_discovery::shutdown_run_discoveries_on_exit(app);
    crate::remote::shutdown_on_exit(app);
}

/// Kills, by identity, every provider process the stops took over or that is
/// still registered. A process already reaped is no longer this app's child,
/// so it is never signalled (its pid may have been reused).
fn kill_remaining(app: &AppHandle) {
    let mut targets = std::mem::take(&mut *lock(noted()));
    targets.extend(close_spawning());
    if let Some(state) = app.try_state::<RuntimeState>() {
        // Cleared only once its cutoff was confirmed.
        targets.extend(server_identity(&state.server_identity));
    }
    let mut pids = Vec::new();
    if let Some(state) = app.try_state::<ClaudeState>() {
        pids.extend(claude_warm::pids(&state.warm));
        if let Ok(turns) = state.turns.try_lock() {
            pids.extend(turns.values().filter_map(|turn| turn.pid));
        }
    }
    pids.extend(crate::cursor::registered_pids(app));
    targets.extend(pids.into_iter().map(managed_identity_for));
    let targets = live_targets(targets, observe_process, std::process::id());
    kill_all_bounded(targets, KILL_WAIT, |identity| {
        kill_managed_process_tree(identity);
    });
}

/// The targets that are still this app's own children, one per pid. Each
/// record is checked before pids are deduplicated, so a stale record whose
/// pid was reused never shadows the live child's record.
fn live_targets(
    targets: Vec<ManagedProcessIdentity>,
    observe: impl Fn(u32) -> Option<ObservedProcess>,
    own_pid: u32,
) -> Vec<ManagedProcessIdentity> {
    let mut signalled = Vec::new();
    targets
        .into_iter()
        .filter(|identity| identity_still_managed(*identity, observe(identity.pid), own_pid))
        .filter(|identity| {
            let first = !signalled.contains(&identity.pid);
            signalled.push(identity.pid);
            first
        })
        .collect()
}

/// Runs `kill` for every target, each on its own thread, and waits for them
/// only until `wait` has passed. A kill that stalls is left behind; the exit
/// goes on.
fn kill_all_bounded<T: Send + 'static>(targets: Vec<T>, wait: Duration, kill: impl Fn(T) + Send + Sync + 'static) {
    let kill = std::sync::Arc::new(kill);
    let deadline = Instant::now() + wait;
    let (done, finished) = mpsc::channel::<()>();
    let mut pending = 0usize;
    for target in targets {
        let done = done.clone();
        let kill = kill.clone();
        let spawned = thread::Builder::new().name("mythra-exit-kill".into()).spawn(move || {
            kill(target);
            let _ = done.send(());
        });
        if spawned.is_ok() {
            pending += 1;
        }
    }
    drop(done);
    while pending > 0 {
        let now = Instant::now();
        if now >= deadline || finished.recv_timeout(deadline - now).is_err() {
            break;
        }
        pending -= 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::AtomicUsize,
        mpsc, Arc,
    };

    fn leaked(budget: Duration) -> &'static Shutdown {
        Box::leak(Box::new(Shutdown::new(budget)))
    }

    /// The hang this module exists for: a timer-woken worker blocks on the
    /// main thread, which then blocks on the runtime. The runtime's own
    /// timeouts never fire; the wall-clock budget still ends the wait.
    #[test]
    fn a_starved_runtime_cannot_hold_the_exit_past_the_budget() {
        let runtime = Arc::new(
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(4)
                .enable_all()
                .build()
                .unwrap(),
        );
        thread::sleep(Duration::from_millis(100));
        let (to_main, from_worker) = mpsc::channel::<mpsc::Sender<()>>();
        runtime.spawn(async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            // Like a command reply waiting for the main thread.
            let (reply, wait) = mpsc::channel();
            to_main.send(reply).unwrap();
            let _ = wait.recv();
        });
        let main_work = from_worker.recv().unwrap();
        thread::sleep(Duration::from_millis(50));

        let exit = leaked(Duration::from_millis(400));
        let closes = Arc::new(AtomicUsize::new(0));
        let stops_runtime = runtime.clone();
        let started = Instant::now();
        let counted = closes.clone();
        exit.settle(
            move || {
                // A stop bounded only by a runtime timeout.
                stops_runtime.block_on(async {
                    let _ = tokio::time::timeout(Duration::from_millis(50), std::future::pending::<()>()).await;
                });
            },
            || {
                counted.fetch_add(1, Ordering::SeqCst);
            },
        );
        let waited = started.elapsed();
        assert!(waited < Duration::from_secs(3), "the exit waited {waited:?}");
        assert_eq!(closes.load(Ordering::SeqCst), 1);
        assert!(exit.finished());
        // The main thread is free again: the worker's reply goes through.
        drop(main_work);
    }

    #[test]
    fn a_stop_that_never_returns_is_cut_off_at_the_budget() {
        let exit = leaked(Duration::from_millis(300));
        let (_never, hang) = mpsc::channel::<()>();
        let closes = Arc::new(AtomicUsize::new(0));
        let counted = closes.clone();
        let started = Instant::now();
        exit.settle(
            move || {
                let _ = hang.recv();
            },
            || {
                counted.fetch_add(1, Ordering::SeqCst);
            },
        );
        let waited = started.elapsed();
        assert!(waited >= Duration::from_millis(300) && waited < Duration::from_secs(3), "{waited:?}");
        assert_eq!(closes.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn stops_and_close_run_once_and_later_callers_wait_for_close() {
        let exit = leaked(Duration::from_secs(5));
        let stops = Arc::new(AtomicUsize::new(0));
        let closes = Arc::new(AtomicUsize::new(0));
        let (stops_a, closes_a) = (stops.clone(), closes.clone());
        let first = thread::spawn(move || {
            exit.settle(
                move || {
                    stops_a.fetch_add(1, Ordering::SeqCst);
                },
                || {
                    thread::sleep(Duration::from_millis(200));
                    closes_a.fetch_add(1, Ordering::SeqCst);
                },
            );
        });
        thread::sleep(Duration::from_millis(50));
        let (stops_b, closes_b) = (stops.clone(), closes.clone());
        exit.settle(
            move || {
                stops_b.fetch_add(1, Ordering::SeqCst);
            },
            || {
                closes_b.fetch_add(1, Ordering::SeqCst);
            },
        );
        // The second caller returned only after the first one's close.
        assert_eq!(closes.load(Ordering::SeqCst), 1);
        first.join().unwrap();
        assert_eq!(stops.load(Ordering::SeqCst), 1);
        assert_eq!(closes.load(Ordering::SeqCst), 1);
        // Finished: nothing runs again.
        exit.settle(|| panic!("stops ran twice"), || panic!("close ran twice"));
    }

    #[test]
    fn finished_stops_end_the_wait_early_and_a_panicking_stop_does_not_wait_out_the_budget() {
        let exit = leaked(Duration::from_secs(30));
        let started = Instant::now();
        exit.settle(|| {}, || {});
        assert!(started.elapsed() < Duration::from_secs(2));

        let exit = leaked(Duration::from_secs(30));
        let started = Instant::now();
        exit.settle(|| panic!("a stop failed"), || {});
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(exit.finished());
    }

    #[test]
    fn fallback_kills_that_stall_cannot_hold_the_exit() {
        let killed = Arc::new(AtomicUsize::new(0));
        let started = Instant::now();
        let counted = killed.clone();
        // Like a `taskkill` that never returns, beside ordinary ones.
        kill_all_bounded(vec![0u64, 1, 2, 3], Duration::from_millis(300), move |target| {
            if target == 0 {
                thread::sleep(Duration::from_secs(30));
            }
            counted.fetch_add(1, Ordering::SeqCst);
        });
        let waited = started.elapsed();
        assert!(waited >= Duration::from_millis(300) && waited < Duration::from_secs(3), "{waited:?}");
        assert_eq!(killed.load(Ordering::SeqCst), 3);
        // All quick kills: no wait at all.
        let started = Instant::now();
        kill_all_bounded(vec![1u64, 2], Duration::from_secs(30), |_| {});
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn every_spawned_child_is_kept_for_the_fallback_and_none_spawn_after_the_exit_began() {
        let children = Mutex::new(Children::default());
        let mut first = spawn_recorded(&children, || tokio::process::Command::new("sleep").arg("30").kill_on_drop(true).spawn()).unwrap();
        let mut second = spawn_recorded(&children, || tokio::process::Command::new("sleep").arg("30").kill_on_drop(true).spawn()).unwrap();
        // Nothing else holds them (no turn map): the fallback still has both.
        let recorded = close_recorded(&children);
        let pids: Vec<u32> = recorded.iter().map(|identity| identity.pid).collect();
        assert_eq!(pids, vec![first.id().unwrap(), second.id().unwrap()]);
        let spawned = Arc::new(AtomicUsize::new(0));
        let counted = spawned.clone();
        let refused = spawn_recorded(&children, move || {
            counted.fetch_add(1, Ordering::SeqCst);
            tokio::process::Command::new("sleep").arg("30").kill_on_drop(true).spawn()
        });
        assert_eq!(refused.err().as_deref(), Some(QUITTING));
        assert_eq!(spawned.load(Ordering::SeqCst), 0, "nothing may be spawned once the exit began");
        let _ = first.kill().await;
        let _ = second.kill().await;
    }

    #[test]
    fn a_stale_record_after_pid_reuse_never_shadows_the_live_childs_record() {
        let own = 4_000;
        // Pid 77 was reused: the noted record started at 100, the live
        // child (also ours) at 200.
        let observe = |pid: u32| match pid {
            77 => Some(ObservedProcess { parent: Some(own), start_time: 200 }),
            88 => Some(ObservedProcess { parent: Some(1), start_time: 300 }),
            _ => None,
        };
        let stale = ManagedProcessIdentity { pid: 77, start_time: 100 };
        let live = ManagedProcessIdentity { pid: 77, start_time: 200 };
        let not_ours = ManagedProcessIdentity { pid: 88, start_time: 300 };
        let gone = ManagedProcessIdentity { pid: 99, start_time: 400 };
        let targets = live_targets(vec![stale, not_ours, gone, live, live], observe, own);
        assert_eq!(targets, vec![live]);
    }

    #[test]
    fn only_the_first_held_request_repeats_the_exit() {
        let exit = leaked(Duration::from_secs(1));
        assert!(exit.claim_repeat());
        assert!(!exit.claim_repeat());
    }
}
