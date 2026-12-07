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

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Condvar, Mutex, MutexGuard, OnceLock, PoisonError,
    },
    thread,
    time::{Duration, Instant},
};

use tauri::{AppHandle, ExitRequestApi, Manager};

use crate::{
    claude_warm, kill_managed_process_tree, managed_identity_for, server_identity, ClaudeState,
    ManagedProcessIdentity, RuntimeState,
};

/// How long the stops may take before the remaining processes are killed.
/// The Codex stop allows 2.5 s, each Claude or Cursor turn 1-2 s, and kept
/// Claude processes 3 s; a normal quit finishes well within it.
pub(crate) const BUDGET: Duration = Duration::from_secs(6);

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
    let mut signalled = Vec::new();
    for identity in targets {
        if signalled.contains(&identity.pid) {
            continue;
        }
        signalled.push(identity.pid);
        kill_managed_process_tree(identity);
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
    fn only_the_first_held_request_repeats_the_exit() {
        let exit = leaked(Duration::from_secs(1));
        assert!(exit.claim_repeat());
        assert!(!exit.claim_repeat());
    }
}
