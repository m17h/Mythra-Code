//! Warm Claude Code processes. A stream-json Claude Code process accepts any
//! number of user messages, so after a turn ends cleanly its process is kept
//! open, idle, and the thread's next turn hands its prompt to it instead of
//! spawning, initializing and confirming billing again.
//!
//! A process is only reused by a turn with exactly the same launch: binary,
//! home, folder, model, effort, permission, prompt, plugins, MCP servers,
//! sub-agent settings, attachment folders and billing (key, selection and
//! Claude auth generation). A subscription process is also bound to the
//! account its own `initialize` answer reported, and is reused only while
//! that is the account Models & accounts last verified and shows; when the
//! app sees a different account (or cannot tell) every idle process is
//! retired and turns start fresh. Anything else retires it and the turn
//! spawns fresh, as before.
//!
//! Ownership. Each process has exactly one owner at a time: the turn that
//! runs it, or (while idle) the pool entry. The stdout reader parks the
//! process under its turn's ownership lock, so a Stop either cuts the turn's
//! process off or finds it parked and retires it; it can never miss it. A
//! process stays registered here until its reader has reaped it (or recorded
//! that its cutoff could not be confirmed), so a fresh `--resume` of the same
//! session never runs beside a retiring process.
//!
//! Handoff. A turn claims the idle entry and sends its prompt to the reader,
//! which writes it while still draining stdout, within a deadline, and only
//! when the process produced no work while idle. The adopted turn then
//! attributes nothing to its prompt until the CLI reports starting it (any
//! other work before that stops the process and fails the turn), and
//! accepts only results for prompts it wrote. Only a CLI that reports that
//! lifecycle, names each result's prompt and states each result's own usage
//! is kept warm at all.
//!
//! A handed-over prompt is written only after the starter's admission is
//! checked again by the reader, under the lock account publication holds, so
//! an account published after the starter's own check still stops the write.
//! A credential change made outside the app while a turn or an idle process
//! runs is detected only when Models & accounts checks the account again;
//! until then the app still shows the account that process verified.
//!
//! Idle processes are bounded in time (`IDLE`) and number (`LIMIT`), and are
//! retired when their conversation is deleted and killed at app exit (the
//! exit also cuts short any reader's reap grace, and waits, bounded, for
//! those readers to confirm their cutoff). An idle process that starts work
//! on its own (for example a background task notification) is killed:
//! nothing may be billed without a turn.

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex as StdMutex, OnceLock, PoisonError,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufRead, AsyncWrite, AsyncWriteExt},
    process::Child,
    sync::{oneshot, watch, Mutex},
    time::{sleep_until, timeout, Instant},
};

/// How long an idle process is kept for its thread's next turn.
pub(crate) const IDLE: Duration = Duration::from_secs(10 * 60);
/// The most idle processes kept at once; the longest-idle one is retired.
pub(crate) const LIMIT: usize = 3;
/// How long a start waits for its thread's retiring process to be reaped.
/// The reader allows a closed process its result grace, then kills it.
pub(crate) const RETIRE_WAIT: Duration = Duration::from_secs(20);
/// How long the reader may take to write a handed-over prompt. Stdout is
/// drained meanwhile, so only a CLI that stops reading its input reaches it.
pub(crate) const HANDOFF_WRITE_TIMEOUT: Duration = Duration::from_secs(60);
/// Stdout kept while a handed-over prompt is written. Past this the drain
/// pauses, without discarding anything, and the write deadline applies.
const HANDOFF_OUTPUT_BYTES: usize = 8 * 1024 * 1024;

/// The credential a process is bound to.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) enum Account {
    /// API-key billing: the key itself is part of the launch key.
    ApiKey,
    /// A subscription sign-in: whatever the CLI reported of its email and
    /// organization (at least one), trimmed and lowercased. Partial evidence
    /// is kept, so a reported email is compared even when no organization was.
    Subscription { email: Option<String>, organization: Option<String> },
    /// Unreported or unverified: continuity cannot be established.
    #[default]
    Unknown,
}

fn identity_part(value: Option<&str>) -> Option<String> {
    value.map(str::trim).filter(|value| !value.is_empty()).map(str::to_lowercase)
}

impl Account {
    /// A subscription identity from whatever was reported, or `Unknown` when
    /// neither the email nor the organization was.
    pub(crate) fn subscription(email: Option<&str>, organization: Option<&str>) -> Self {
        match (identity_part(email), identity_part(organization)) {
            (None, None) => Self::Unknown,
            (email, organization) => Self::Subscription { email, organization },
        }
    }

    /// The account a process's own `initialize` answer reported.
    pub(crate) fn from_initialize(api_key: bool, account: Option<&Value>) -> Self {
        if api_key {
            return Self::ApiKey;
        }
        let field = |name: &str| account.and_then(|account| account.get(name)).and_then(Value::as_str);
        Self::subscription(field("email"), field("organization"))
    }

    /// The reported email, if any.
    pub(crate) fn email(&self) -> Option<&str> {
        match self {
            Self::Subscription { email, .. } => email.as_deref(),
            _ => None,
        }
    }

    /// Two bindings name the same credential: both the API key, or the same
    /// fully reported subscription (email and organization). Partial or
    /// unknown identities match nothing, so they are never reused.
    pub(crate) fn same_as(&self, other: &Account) -> bool {
        match (self, other) {
            (Self::ApiKey, Self::ApiKey) => true,
            (
                Self::Subscription { email: Some(email), organization: Some(organization) },
                Self::Subscription { email: Some(other_email), organization: Some(other_organization) },
            ) => email == other_email && organization == other_organization,
            _ => false,
        }
    }

    /// Whether a process bound to this account could ever be reused.
    pub(crate) fn reusable(&self) -> bool {
        self.same_as(self)
    }

    /// Two subscription identities that disagree on any part both reported.
    pub(crate) fn conflicts_with(&self, other: &Account) -> bool {
        let differs = |a: &Option<String>, b: &Option<String>| matches!((a, b), (Some(a), Some(b)) if a != b);
        match (self, other) {
            (
                Self::Subscription { email, organization },
                Self::Subscription { email: other_email, organization: other_organization },
            ) => differs(email, other_email) || differs(organization, other_organization),
            _ => false,
        }
    }
}

/// What a process was launched with. Only a turn with the same key, Claude
/// auth generation, account and attachment folders may reuse it.
#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct LaunchIdentity {
    pub(crate) key: [u8; 32],
    /// Canonical `--add-dir` grants. Equal sets only: a process granted an
    /// extra folder for an earlier attachment must not serve a turn without it.
    pub(crate) add_dirs: BTreeSet<PathBuf>,
    pub(crate) auth_generation: u64,
    pub(crate) account: Account,
}

impl LaunchIdentity {
    pub(crate) fn reusable_for(&self, wanted: &LaunchIdentity) -> bool {
        self.key == wanted.key
            && self.auth_generation == wanted.auth_generation
            && self.add_dirs == wanted.add_dirs
            && self.account.same_as(&wanted.account)
    }
}

/// Builds a launch key from labelled, length-prefixed fields.
pub(crate) struct LaunchKey(Sha256);

impl LaunchKey {
    pub(crate) fn new() -> Self {
        Self(Sha256::new())
    }

    pub(crate) fn bytes(&mut self, label: &str, value: &[u8]) -> &mut Self {
        self.0.update((label.len() as u64).to_le_bytes());
        self.0.update(label.as_bytes());
        self.0.update((value.len() as u64).to_le_bytes());
        self.0.update(value);
        self
    }

    pub(crate) fn text(&mut self, label: &str, value: &str) -> &mut Self {
        self.bytes(label, value.as_bytes())
    }

    pub(crate) fn optional(&mut self, label: &str, value: Option<&str>) -> &mut Self {
        match value {
            Some(value) => self.text(label, &format!("some:{value}")),
            None => self.text(label, "none"),
        }
    }

    pub(crate) fn path(&mut self, label: &str, value: Option<&Path>) -> &mut Self {
        self.optional(label, value.map(|path| path.to_string_lossy()).as_deref())
    }

    pub(crate) fn finish(&self) -> [u8; 32] {
        self.0.clone().finalize().into()
    }
}

/// The starter's admission (its start is current, its authorization and the
/// process's account still hold), checked again by the reader right before
/// it writes the prompt.
pub(crate) type Admit = Box<dyn FnOnce() -> Result<(), String> + Send + Sync>;

/// A turn handing its prompt to an idle process's reader.
pub(crate) struct Claim<T> {
    pub(crate) turn: Arc<T>,
    pub(crate) prompt: Value,
    pub(crate) prompt_id: String,
    pub(crate) admit: Admit,
    pub(crate) reply: oneshot::Sender<Result<(), Handoff>>,
}

/// Why a handoff did not deliver the prompt.
#[derive(Debug)]
pub(crate) enum Handoff {
    /// The process did work while idle; nothing was written. It is being
    /// stopped, and the turn should start a fresh process.
    Refused,
    /// The admission no longer held when the prompt was about to be written
    /// (for example, another account was published); nothing was written and
    /// the process is being stopped. The turn fails with this message.
    Revoked(String),
    /// Writing the prompt failed or timed out; the process was cut off, with
    /// `cutoff` reporting whether that was confirmed.
    Failed { error: String, cutoff: Result<(), String> },
}

/// Who may stop a turn's process. Parking and Stop both decide under this
/// lock, so a Stop can never find the process neither owned nor parked.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) enum Ownership {
    #[default]
    Owned,
    /// Kept idle in the pool under `serial`; the pool entry owns it now.
    Parked { serial: u64 },
    /// A stop began: the turn cuts its process off, and it is never parked.
    Stopping,
}

enum State<T> {
    Parked { launch: LaunchIdentity, handoff: oneshot::Sender<Claim<T>>, parked_at: Instant },
    /// A turn is handing its prompt over.
    Claimed,
    /// Its input is closed (or it is being killed) and it is not yet reaped.
    Retiring,
    /// Its reader could not confirm the cutoff.
    Uncertain(String),
}

struct Entry<T> {
    serial: u64,
    pid: Option<u32>,
    child: Arc<Mutex<Child>>,
    /// Changes (closes) when the reader has finished, after reaping.
    exited: watch::Receiver<()>,
    process: Process,
    state: State<T>,
}

/// What a running process has shown about itself, carried to every turn it
/// serves.
#[derive(Clone, Debug)]
pub(crate) struct Process {
    pub(crate) native_background_enabled: bool,
    /// The process's own `system/init` allowed context summary reads.
    pub(crate) context_summary_supported: bool,
    /// The process's own `system/init` reported Deliver Now support.
    pub(crate) send_now_supported: bool,
    /// Set once a tree cutoff of this process succeeded. Kept with the
    /// process, so a later reap or Force Stop can still rely on it (Windows
    /// cannot inspect a reaped tree).
    pub(crate) tree_cutoff_confirmed: Arc<AtomicBool>,
}

pub(crate) struct Pool<T> {
    entries: HashMap<String, Entry<T>>,
    serial: u64,
}

impl<T> Default for Pool<T> {
    fn default() -> Self {
        Self { entries: HashMap::new(), serial: 0 }
    }
}

pub(crate) type SharedPool<T> = Arc<StdMutex<Pool<T>>>;

fn lock<T>(pool: &SharedPool<T>) -> std::sync::MutexGuard<'_, Pool<T>> {
    pool.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A finished turn's process offered for its thread's next turn.
pub(crate) struct Offer {
    pub(crate) launch: LaunchIdentity,
    pub(crate) child: Arc<Mutex<Child>>,
    pub(crate) pid: Option<u32>,
    pub(crate) process: Process,
    pub(crate) exited: watch::Receiver<()>,
}

/// Parks the turn's process for its thread's next turn, unless a stop has
/// begun or the thread already has a registered process. Returns the entry
/// serial and the receiver the reader waits on. The longest-idle processes
/// past `LIMIT` are retired.
pub(crate) fn park<T>(
    ownership: &StdMutex<Ownership>,
    pool: &SharedPool<T>,
    thread: &str,
    offer: Offer,
) -> Option<(u64, oneshot::Receiver<Claim<T>>)> {
    let mut ownership = ownership.lock().unwrap_or_else(PoisonError::into_inner);
    if *ownership != Ownership::Owned {
        return None;
    }
    let mut retired = Vec::new();
    let (serial, claims) = {
        let mut pool = lock(pool);
        if pool.entries.contains_key(thread) {
            return None;
        }
        loop {
            let parked = pool.entries.iter().filter(|(_, entry)| matches!(entry.state, State::Parked { .. }));
            if parked.clone().count() < LIMIT {
                break;
            }
            let Some(oldest) = parked
                .min_by_key(|(_, entry)| match &entry.state { State::Parked { parked_at, .. } => *parked_at, _ => Instant::now() })
                .map(|(thread, _)| thread.clone())
            else { break };
            if let Some(entry) = pool.entries.get_mut(&oldest) {
                retired.push(std::mem::replace(&mut entry.state, State::Retiring));
            }
        }
        pool.serial += 1;
        let serial = pool.serial;
        let (handoff, claims) = oneshot::channel();
        pool.entries.insert(thread.to_string(), Entry {
            serial,
            pid: offer.pid,
            child: offer.child,
            exited: offer.exited,
            process: offer.process,
            state: State::Parked { launch: offer.launch, handoff, parked_at: Instant::now() },
        });
        (serial, claims)
    };
    *ownership = Ownership::Parked { serial };
    drop(ownership);
    // Dropping a parked state's handoff tells its reader to retire it.
    drop(retired);
    Some((serial, claims))
}

/// Begins a stop of a turn's process. True when the turn still owns it and
/// must cut it off itself; false when it was parked (it is now retiring,
/// unless a later turn has already claimed it, which a stop of the finished
/// turn must not touch).
pub(crate) fn begin_stop<T>(ownership: &StdMutex<Ownership>, pool: &SharedPool<T>, thread: &str) -> bool {
    let mut ownership = ownership.lock().unwrap_or_else(PoisonError::into_inner);
    match *ownership {
        Ownership::Owned | Ownership::Stopping => {
            *ownership = Ownership::Stopping;
            true
        }
        Ownership::Parked { serial } => {
            drop(ownership);
            retire_if_parked(pool, thread, serial);
            false
        }
    }
}

/// A claimed idle process, handed to a starting turn.
pub(crate) struct Reuse<T> {
    pub(crate) handoff: oneshot::Sender<Claim<T>>,
    pub(crate) child: Arc<Mutex<Child>>,
    pub(crate) pid: Option<u32>,
    pub(crate) process: Process,
    pub(crate) account: Account,
}

pub(crate) enum Take<T> {
    /// No process is registered for the thread: spawn one.
    Fresh,
    /// The thread's idle process may serve this turn.
    Reuse(Reuse<T>),
    /// The thread's process is retiring (or being handed over); `settle`,
    /// then take again.
    Wait,
    /// The thread's process could not be confirmed stopped.
    Uncertain(String),
}

/// What a starting turn finds for its thread. `wanted` is None for a turn
/// that must have its own process. An idle process it cannot reuse is
/// retired, and the turn waits for it.
pub(crate) fn take<T>(pool: &SharedPool<T>, thread: &str, wanted: Option<&LaunchIdentity>) -> Take<T> {
    let mut pool = lock(pool);
    let Some(entry) = pool.entries.get_mut(thread) else { return Take::Fresh };
    if entry.exited.has_changed().is_err() && !matches!(entry.state, State::Uncertain(_)) {
        // Its reader ended without deregistering it, so nothing confirmed
        // that it was reaped. Force Stop cuts it off again.
        let previous = std::mem::replace(&mut entry.state, State::Uncertain("Its output reader stopped unexpectedly.".into()));
        drop(pool);
        drop(previous);
        return Take::Uncertain("Its output reader stopped unexpectedly.".into());
    }
    let reusable = match &entry.state {
        State::Parked { launch, .. } => wanted.is_some_and(|wanted| launch.reusable_for(wanted)),
        State::Uncertain(error) => return Take::Uncertain(error.clone()),
        State::Claimed | State::Retiring => return Take::Wait,
    };
    let next = if reusable { State::Claimed } else { State::Retiring };
    let State::Parked { handoff, launch, .. } = std::mem::replace(&mut entry.state, next) else { unreachable!() };
    if !reusable {
        drop(pool);
        drop(handoff);
        return Take::Wait;
    }
    Take::Reuse(Reuse {
        handoff,
        child: entry.child.clone(),
        pid: entry.pid,
        process: entry.process.clone(),
        account: launch.account,
    })
}

/// Waits (bounded) until the thread's process is no longer retiring or being
/// handed over: reaped and deregistered, adopted, or known to be uncertain.
/// False when it is still in flight at `limit`.
pub(crate) async fn settle<T>(pool: &SharedPool<T>, thread: &str, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        let settled = lock(pool).entries.get(thread).is_none_or(|entry| {
            matches!(entry.state, State::Parked { .. } | State::Uncertain(_)) || entry.exited.has_changed().is_err()
        });
        if settled {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// Whether the thread has a process that is not idle: being handed over,
/// retiring, or not confirmed stopped. Recovery reports such a thread as
/// still working, so Force Stop stays offered until it is settled.
pub(crate) fn blocks<T>(pool: &SharedPool<T>, thread: &str) -> bool {
    lock(pool).entries.get(thread).is_some_and(|entry| {
        !matches!(entry.state, State::Parked { .. }) || entry.exited.has_changed().is_err()
    })
}

/// Parked to retiring. True when it was parked under `serial`.
pub(crate) fn retire_if_parked<T>(pool: &SharedPool<T>, thread: &str, serial: u64) -> bool {
    let mut pool = lock(pool);
    let Some(entry) = pool.entries.get_mut(thread).filter(|entry| entry.serial == serial) else { return false };
    if !matches!(entry.state, State::Parked { .. }) {
        return false;
    }
    let previous = std::mem::replace(&mut entry.state, State::Retiring);
    drop(pool);
    drop(previous);
    true
}

/// A claimed (or parked) process is being stopped instead of adopted.
pub(crate) fn retiring<T>(pool: &SharedPool<T>, thread: &str, serial: u64) {
    let mut pool = lock(pool);
    let Some(entry) = pool.entries.get_mut(thread).filter(|entry| entry.serial == serial) else { return };
    if matches!(entry.state, State::Parked { .. } | State::Claimed) {
        let previous = std::mem::replace(&mut entry.state, State::Retiring);
        drop(pool);
        drop(previous);
    }
}

/// The handed-over prompt was written: the adopting turn owns the process.
pub(crate) fn adopted<T>(pool: &SharedPool<T>, thread: &str, serial: u64) {
    let mut pool = lock(pool);
    if pool.entries.get(thread).is_some_and(|entry| entry.serial == serial) {
        pool.entries.remove(thread);
    }
}

/// The reader has reaped its process (or failed to confirm its cutoff).
pub(crate) fn finished<T>(pool: &SharedPool<T>, thread: &str, serial: u64, cutoff: Result<(), String>) {
    let mut pool = lock(pool);
    let Some(entry) = pool.entries.get_mut(thread).filter(|entry| entry.serial == serial) else { return };
    match cutoff {
        Ok(()) => {
            pool.entries.remove(thread);
        }
        Err(error) => entry.state = State::Uncertain(error),
    }
}

pub(crate) fn retire_all<T>(pool: &SharedPool<T>) {
    let retired: Vec<_> = {
        let mut pool = lock(pool);
        pool.entries
            .values_mut()
            .filter(|entry| matches!(entry.state, State::Parked { .. }))
            .map(|entry| std::mem::replace(&mut entry.state, State::Retiring))
            .collect()
    };
    drop(retired);
}

pub(crate) fn retire_thread<T>(pool: &SharedPool<T>, thread: &str) {
    let serial = lock(pool).entries.get(thread).map(|entry| entry.serial);
    if let Some(serial) = serial {
        retire_if_parked(pool, thread, serial);
    }
}

/// Force Stop: leaves the thread with no registered process. A parked one is
/// retired and awaited; one whose cutoff was unconfirmed is cut off again.
pub(crate) async fn stop_thread<T>(pool: &SharedPool<T>, thread: &str) -> Result<(), String> {
    retire_thread(pool, thread);
    if !settle(pool, thread, RETIRE_WAIT).await {
        return Err("The previous Claude Code process for this thread is still stopping. Try again in a moment.".into());
    }
    let entry = {
        let pool = lock(pool);
        pool.entries.get(thread).map(|entry| (
            entry.serial, entry.child.clone(), entry.pid, entry.process.tree_cutoff_confirmed.clone(),
            matches!(entry.state, State::Uncertain(_)) || entry.exited.has_changed().is_err(),
        ))
    };
    // Gone, or (only if a later turn parked it meanwhile) idle again.
    let Some((serial, child, pid, receipt, true)) = entry else { return Ok(()) };
    // Its reader has finished, so the child is free to inspect.
    let mut child = child.lock().await;
    let confirmed = match child.try_wait() {
        Ok(None) => {
            let tree = pid.map(crate::kill_process_tree).unwrap_or(Ok(()));
            if pid.is_some() && tree.is_ok() {
                receipt.store(true, Ordering::Release);
            }
            let _ = child.start_kill();
            let reaped = matches!(timeout(Duration::from_secs(2), child.wait()).await, Ok(Ok(_)));
            tree.is_ok() && reaped
        }
        // Exited since: the tree cutoff that already succeeded (the receipt
        // the reader or an earlier Force Stop kept) confirms it, or on Unix
        // its dedicated group being gone does.
        Ok(Some(_)) => crate::reaped_provider_tree_confirmed(pid, &receipt),
        Err(_) => false,
    };
    drop(child);
    if !confirmed {
        return Err("The previous Claude Code process for this thread could not be confirmed stopped.".into());
    }
    finished(pool, thread, serial, Ok(()));
    Ok(())
}

fn exit_signal() -> &'static watch::Sender<bool> {
    static EXIT: OnceLock<watch::Sender<bool>> = OnceLock::new();
    EXIT.get_or_init(|| watch::channel(false).0)
}

/// Resolves once the app has begun to exit. A reader waiting out a closed
/// process's grace stops waiting and cuts its tree off at once.
pub(crate) async fn exiting() {
    let mut receiver = exit_signal().subscribe();
    let _ = receiver.wait_for(|exiting| *exiting).await;
}

/// How long app exit waits for readers to confirm their processes' cutoff.
pub(crate) const EXIT_WAIT: Duration = Duration::from_secs(3);

/// At app exit: stop every registered process tree that is not yet reaped.
/// Entries stay registered until their reader confirms the cutoff. A process
/// whose reader holds it (reaping it within its grace) is cut off by that
/// reader, which the exit signal hurries; the returned receivers close once
/// those readers have finished. Never signals a possibly reaped pid.
pub(crate) fn kill_all<T>(pool: &SharedPool<T>) -> Vec<watch::Receiver<()>> {
    exit_signal().send_replace(true);
    let entries: Vec<_> = lock(pool)
        .entries
        .values()
        .map(|entry| (entry.child.clone(), entry.pid, entry.process.tree_cutoff_confirmed.clone(), entry.exited.clone()))
        .collect();
    let mut readers = Vec::new();
    for (child, pid, receipt, exited) in entries {
        match child.try_lock() {
            Ok(mut child) => {
                if matches!(child.try_wait(), Ok(None)) {
                    if let Some(pid) = pid {
                        if crate::kill_process_tree(pid).is_ok() {
                            receipt.store(true, Ordering::Release);
                        }
                    }
                    let _ = child.start_kill();
                }
            }
            Err(_) => readers.push(exited),
        }
    }
    readers
}

/// The process ids of every registered process (not yet confirmed reaped),
/// for the app exit's fallback kill, which checks each is still our child.
pub(crate) fn pids<T>(pool: &SharedPool<T>) -> Vec<u32> {
    lock(pool).entries.values().filter_map(|entry| entry.pid).collect()
}

/// Waits (bounded) for the readers `kill_all` left to cut their processes off.
pub(crate) async fn await_readers(readers: Vec<watch::Receiver<()>>, limit: Duration) {
    let _ = timeout(limit, async {
        for mut reader in readers {
            while reader.changed().await.is_ok() {}
        }
    })
    .await;
}

/// Output that means an idle process started work by itself. The lifecycle
/// completion of the last prompt, rate-limit notices and similar status can
/// follow a result and are ignored.
pub(crate) fn idle_message_is_activity(message: &Value) -> bool {
    let field = |name: &str| message.get(name).and_then(Value::as_str);
    match field("type") {
        Some("stream_event" | "assistant" | "user" | "result" | "control_request") => true,
        Some("command_lifecycle") => matches!(field("state"), Some("queued" | "started")),
        Some("system") => match field("subtype") {
            Some("init") => true,
            Some("status") => matches!(field("status"), Some("requesting" | "compacting")),
            _ => false,
        },
        _ => false,
    }
}

pub(crate) fn idle_line_is_activity(line: &str) -> bool {
    serde_json::from_str::<Value>(line).is_ok_and(|message| idle_message_is_activity(&message))
}

pub(crate) enum Parked<T> {
    /// A turn is handing its prompt over to a clean idle process.
    Claimed(Claim<T>),
    /// A turn claimed the process after it had already started work by
    /// itself: refuse the claim and kill the process.
    Dirty(Claim<T>),
    /// Retired (idle timeout, eviction, invalidation, Stop); its input should
    /// be closed so it exits by itself.
    Retired,
    /// It started work without a turn; it must be killed.
    Activity,
    /// Its output ended.
    Exited,
}

/// Waits while the process is parked: for a turn to claim it, for it to be
/// retired, or for its idle time to run out. Idle output is drained; any
/// work started meanwhile retires the process, or, if a turn has already
/// claimed it, makes that claim refused.
pub(crate) async fn wait<T, R: AsyncBufRead + Unpin>(
    pool: &SharedPool<T>,
    thread: &str,
    serial: u64,
    mut handoff: oneshot::Receiver<Claim<T>>,
    lines: &mut tokio::io::Lines<R>,
) -> Parked<T> {
    let deadline = Instant::now() + IDLE;
    let mut timing = true;
    let mut dirty: Option<Parked<T>> = None;
    loop {
        tokio::select! {
            // Output already read wins over a claim that is also ready.
            biased;
            line = lines.next_line(), if dirty.is_none() => {
                let reason = match line {
                    Ok(Some(text)) if !idle_line_is_activity(&text) => continue,
                    Ok(Some(_)) => Parked::Activity,
                    _ => Parked::Exited,
                };
                if retire_if_parked(pool, thread, serial) {
                    return reason;
                }
                // A turn has claimed it (or it was retired): the handoff decides.
                dirty = Some(reason);
            }
            claim = &mut handoff => return match (claim, dirty) {
                // Output that is already readable decides before the claim
                // is accepted, so a process that just started work by itself
                // never has a prompt written to it.
                (Ok(claim), None) if activity_pending(lines).await => Parked::Dirty(claim),
                (Ok(claim), None) => Parked::Claimed(claim),
                (Ok(claim), Some(_)) => Parked::Dirty(claim),
                (Err(_), Some(reason)) => reason,
                (Err(_), None) => Parked::Retired,
            },
            _ = sleep_until(deadline), if timing => {
                if retire_if_parked(pool, thread, serial) {
                    return Parked::Retired;
                }
                timing = false;
            }
        }
    }
}

/// Reads whatever output is ready without waiting for more, after giving the
/// runtime a moment to deliver output that has already arrived. True when
/// any of it is work started while idle, or the output ended.
async fn activity_pending<R: AsyncBufRead + Unpin>(lines: &mut tokio::io::Lines<R>) -> bool {
    tokio::task::yield_now().await;
    loop {
        match timeout(Duration::ZERO, lines.next_line()).await {
            // Nothing more is ready.
            Err(_) => return false,
            Ok(Ok(Some(text))) if !idle_line_is_activity(&text) => continue,
            Ok(_) => return true,
        }
    }
}

/// Stdout read results, in order, while a handed-over prompt was written.
pub(crate) type Drained = VecDeque<std::io::Result<Option<String>>>;

/// Writes `line` to `stdin` while reading `lines`, so a CLI whose full stdout
/// pipe stops it reading its input cannot wedge the write. Everything read
/// is returned, unprocessed and in order. Fails at `deadline`.
pub(crate) async fn write_while_draining<W, R>(
    stdin: &mut W,
    line: &[u8],
    lines: &mut tokio::io::Lines<R>,
    deadline: Instant,
) -> (Result<(), String>, Drained)
where
    W: AsyncWrite + Unpin,
    R: AsyncBufRead + Unpin,
{
    let mut drained = Drained::new();
    let mut bytes = 0usize;
    let write = async {
        stdin.write_all(line).await?;
        stdin.flush().await
    };
    tokio::pin!(write);
    loop {
        // EOF and read errors end the drain; the reader reports them in turn.
        let draining = bytes < HANDOFF_OUTPUT_BYTES && drained.back().is_none_or(|last| matches!(last, Ok(Some(_))));
        tokio::select! {
            biased;
            written = &mut write => {
                let written = written.map_err(|error| format!("MYTHRA_DELIVERY_UNCERTAIN: Could not confirm Claude Code input write: {error}"));
                return (written, drained);
            }
            line = lines.next_line(), if draining => {
                if let Ok(Some(text)) = &line {
                    bytes = bytes.saturating_add(text.len());
                }
                drained.push_back(line);
            }
            _ = sleep_until(deadline) => {
                return (Err("MYTHRA_DELIVERY_UNCERTAIN: Claude Code did not accept this message in time.".into()), drained);
            }
        }
    }
}

/// On some Claude Code engine paths a result's `usage` is the process's
/// cumulative total (the sum of its `modelUsage`), so the second prompt on a
/// kept process would count the first again. `model_usage_since_last_result`
/// states exactly the calls since the previous result. When `usage` equals
/// the cumulative sum but not that per-result sum, both `usage` and
/// `modelUsage` are restated from it. Otherwise nothing changes.
pub(crate) fn normalize_result_usage(message: &mut Value) -> bool {
    const FIELDS: [(&str, &str); 4] = [
        ("input_tokens", "inputTokens"),
        ("output_tokens", "outputTokens"),
        ("cache_read_input_tokens", "cacheReadInputTokens"),
        ("cache_creation_input_tokens", "cacheCreationInputTokens"),
    ];
    fn sum(models: &Map<String, Value>, field: &str) -> Option<u64> {
        models.values().map(|model| model.get(field).and_then(Value::as_u64)).sum()
    }
    fn optional_sum(models: &Map<String, Value>, field: &str) -> Option<u64> {
        models.values().map(|model| model.get(field).map_or(Some(0), Value::as_u64)).sum()
    }
    let (Some(since), Some(all), Some(usage)) = (
        message.get("model_usage_since_last_result").and_then(Value::as_object),
        message.get("modelUsage").and_then(Value::as_object),
        message.get("usage").and_then(Value::as_object),
    ) else {
        return false;
    };
    let reported: Option<Vec<u64>> = FIELDS.iter().map(|(field, _)| usage.get(*field).and_then(Value::as_u64)).collect();
    let cumulative: Option<Vec<u64>> = FIELDS.iter().map(|(_, field)| sum(all, field)).collect();
    let per_result: Option<Vec<u64>> = FIELDS.iter().map(|(_, field)| sum(since, field)).collect();
    let (Some(reported), Some(cumulative), Some(per_result)) = (reported, cumulative, per_result) else {
        return false;
    };
    if reported != cumulative || reported == per_result {
        return false;
    }
    let since = since.clone();
    let written = per_result[3];
    let written_1h = optional_sum(&since, "cacheCreationEphemeral1hInputTokens").unwrap_or(0).min(written);
    let written_5m = written - written_1h;
    let thinking = optional_sum(&since, "thinkingTokens").unwrap_or(0);
    let searches = optional_sum(&since, "webSearchRequests").unwrap_or(0);
    let Some(usage) = message.get_mut("usage").and_then(Value::as_object_mut) else { return false };
    for ((field, _), value) in FIELDS.iter().zip(per_result) {
        usage.insert((*field).to_string(), value.into());
    }
    usage.insert("cache_creation".into(), serde_json::json!({
        "ephemeral_5m_input_tokens": written_5m,
        "ephemeral_1h_input_tokens": written_1h,
    }));
    usage.insert("output_tokens_details".into(), serde_json::json!({ "thinking_tokens": thinking }));
    if let Some(tools) = usage.get_mut("server_tool_use").and_then(Value::as_object_mut) {
        tools.insert("web_search_requests".into(), searches.into());
    }
    // Iterations, if any, describe the cumulative figure.
    usage.remove("iterations");
    message["modelUsage"] = Value::Object(since);
    message["openkiwi_usage_restated"] = Value::Bool(true);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

    struct Turn;

    fn spawn_child() -> Child {
        #[cfg(unix)]
        let mut command = tokio::process::Command::new("sleep");
        #[cfg(unix)]
        command.arg("30");
        #[cfg(windows)]
        let mut command = tokio::process::Command::new("cmd");
        #[cfg(windows)]
        command.args(["/C", "ping -n 30 127.0.0.1 > NUL"]);
        command.kill_on_drop(true).spawn().expect("test child")
    }

    fn launch(key: u8) -> LaunchIdentity {
        LaunchIdentity {
            key: [key; 32],
            add_dirs: BTreeSet::new(),
            auth_generation: 1,
            account: Account::subscription(Some("a@example.com"), Some("Org A")),
        }
    }

    fn process(receipt: bool) -> Process {
        Process {
            native_background_enabled: false,
            context_summary_supported: true,
            send_now_supported: true,
            tree_cutoff_confirmed: Arc::new(AtomicBool::new(receipt)),
        }
    }

    fn offer(launch: LaunchIdentity) -> (Offer, watch::Sender<()>) {
        let (exited_sender, exited) = watch::channel(());
        (Offer { launch, child: Arc::new(Mutex::new(spawn_child())), pid: None, process: process(false), exited }, exited_sender)
    }

    fn claim(reply: oneshot::Sender<Result<(), Handoff>>) -> Claim<Turn> {
        Claim { turn: Arc::new(Turn), prompt: json!({}), prompt_id: "p".into(), admit: Box::new(|| Ok(())), reply }
    }

    #[test]
    fn idle_output_after_a_result_is_not_activity() {
        assert!(!idle_line_is_activity(r#"{"type":"command_lifecycle","state":"completed","command_uuid":"a"}"#));
        assert!(!idle_line_is_activity(r#"{"type":"rate_limit_event"}"#));
        assert!(!idle_line_is_activity(r#"{"type":"system","subtype":"status","status":null}"#));
        assert!(!idle_line_is_activity("not json"));
    }

    #[test]
    fn work_started_while_idle_is_activity() {
        assert!(idle_line_is_activity(r#"{"type":"system","subtype":"init"}"#));
        assert!(idle_line_is_activity(r#"{"type":"system","subtype":"status","status":"requesting"}"#));
        assert!(idle_line_is_activity(r#"{"type":"stream_event","event":{"type":"message_start"}}"#));
        assert!(idle_line_is_activity(r#"{"type":"command_lifecycle","state":"started","command_uuid":"b"}"#));
        assert!(idle_line_is_activity(r#"{"type":"control_request","request_id":"x"}"#));
    }

    #[test]
    fn reuse_needs_the_same_launch_folders_and_account() {
        let mut process = launch(1);
        process.add_dirs = BTreeSet::from([PathBuf::from("/a"), PathBuf::from("/b")]);
        assert!(process.reusable_for(&process.clone()));
        // An extra grant from an earlier attachment is not carried over.
        assert!(!process.reusable_for(&LaunchIdentity { add_dirs: BTreeSet::from([PathBuf::from("/b")]), ..process.clone() }));
        assert!(!process.reusable_for(&LaunchIdentity { add_dirs: BTreeSet::new(), ..process.clone() }));
        assert!(!process.reusable_for(&LaunchIdentity { auth_generation: 5, ..process.clone() }));
        assert!(!process.reusable_for(&LaunchIdentity { key: [2; 32], ..process.clone() }));
        // Another account, or one that cannot be established, is never reused.
        assert!(!process.reusable_for(&LaunchIdentity { account: Account::subscription(Some("b@example.com"), Some("Org A")), ..process.clone() }));
        assert!(!process.reusable_for(&LaunchIdentity { account: Account::subscription(Some("a@example.com"), Some("Org B")), ..process.clone() }));
        assert!(!process.reusable_for(&LaunchIdentity { account: Account::Unknown, ..process.clone() }));
        let unknown = LaunchIdentity { account: Account::Unknown, ..process.clone() };
        assert!(!unknown.reusable_for(&unknown));
        let api = LaunchIdentity { account: Account::ApiKey, ..process.clone() };
        assert!(api.reusable_for(&api));
    }

    #[test]
    fn accounts_come_from_reported_email_and_organization() {
        let initialized = json!({"email": "A@Example.com ", "organization": "Org A", "subscriptionType": "Claude Ultra"});
        assert_eq!(Account::from_initialize(false, Some(&initialized)), Account::subscription(Some("a@example.com"), Some("Org A")));
        assert_eq!(Account::from_initialize(false, Some(&json!({"subscriptionType": "max"}))), Account::Unknown);
        // Partial evidence is kept, normalized, so it can still be compared.
        let email_only = Account::from_initialize(false, Some(&json!({"email": " A@example.COM"})));
        assert_eq!(email_only, Account::Subscription { email: Some("a@example.com".into()), organization: None });
        assert_eq!(Account::from_initialize(false, Some(&json!({"email": "  ", "organization": ""}))), Account::Unknown);
        assert_eq!(Account::from_initialize(false, None), Account::Unknown);
        assert_eq!(Account::from_initialize(true, None), Account::ApiKey);
    }

    #[test]
    fn partial_identities_conflict_on_any_reported_part_but_are_never_reused() {
        let full = Account::subscription(Some("a@example.com"), Some("Org A"));
        let email_only = Account::subscription(Some(" A@Example.com "), None);
        let other_email = Account::subscription(Some("b@example.com"), None);
        let other_org = Account::subscription(None, Some("Org B"));
        assert!(!full.conflicts_with(&email_only) && !email_only.conflicts_with(&full));
        assert!(full.conflicts_with(&other_email) && other_email.conflicts_with(&full));
        assert!(full.conflicts_with(&other_org));
        assert!(!email_only.conflicts_with(&other_org));
        assert!(!full.conflicts_with(&Account::Unknown) && !Account::Unknown.conflicts_with(&full));
        assert!(full.reusable() && Account::ApiKey.reusable());
        assert!(!email_only.reusable() && !other_org.reusable() && !Account::Unknown.reusable());
        assert!(!email_only.same_as(&email_only));
    }

    #[test]
    fn launch_key_fields_are_unambiguous() {
        let a = LaunchKey::new().text("model", "ab").text("effort", "c").finish();
        let b = LaunchKey::new().text("model", "a").text("effort", "bc").finish();
        assert_ne!(a, b);
        assert_ne!(LaunchKey::new().optional("x", None).finish(), LaunchKey::new().optional("x", Some("none")).finish());
    }

    #[tokio::test]
    async fn a_stop_during_parking_is_never_missed() {
        let pool: SharedPool<Turn> = SharedPool::default();
        // Stop first: the turn cuts its process off and it is never parked.
        let ownership = StdMutex::new(Ownership::Owned);
        assert!(begin_stop(&ownership, &pool, "t"));
        let (first, _first_exit) = offer(launch(1));
        assert!(park(&ownership, &pool, "t", first).is_none());
        assert!(matches!(take(&pool, "t", Some(&launch(1))), Take::Fresh));
        // Parked first: the stop retires it, and it stays registered.
        let ownership = StdMutex::new(Ownership::Owned);
        let (second, _second_exit) = offer(launch(1));
        let (serial, mut claims) = park(&ownership, &pool, "t", second).expect("parked");
        assert_eq!(*ownership.lock().unwrap(), Ownership::Parked { serial });
        assert!(!begin_stop(&ownership, &pool, "t"));
        assert!(claims.try_recv().is_err_and(|error| error == oneshot::error::TryRecvError::Closed));
        assert!(matches!(take(&pool, "t", Some(&launch(1))), Take::Wait));
    }

    #[tokio::test]
    async fn a_retiring_process_stays_registered_until_reaped() {
        let pool: SharedPool<Turn> = SharedPool::default();
        let ownership = StdMutex::new(Ownership::Owned);
        let (process, exit) = offer(launch(1));
        let (serial, _claims) = park(&ownership, &pool, "t", process).expect("parked");
        // A different launch retires it; a fresh resume must wait.
        assert!(matches!(take(&pool, "t", Some(&launch(2))), Take::Wait));
        assert!(matches!(take(&pool, "t", Some(&launch(1))), Take::Wait));
        assert!(!settle(&pool, "t", Duration::from_millis(60)).await);
        // The reader reaps it, deregisters it, then finishes.
        finished(&pool, "t", serial, Ok(()));
        drop(exit);
        assert!(settle(&pool, "t", Duration::from_millis(60)).await);
        assert!(matches!(take(&pool, "t", Some(&launch(1))), Take::Fresh));
        // An unconfirmed cutoff keeps refusing starts.
        let ownership = StdMutex::new(Ownership::Owned);
        let (process, _exit) = offer(launch(1));
        let (serial, _claims) = park(&ownership, &pool, "t", process).expect("parked");
        assert!(retire_if_parked(&pool, "t", serial));
        finished(&pool, "t", serial, Err("unconfirmed".into()));
        assert!(matches!(take(&pool, "t", None), Take::Uncertain(_)));
    }

    #[tokio::test]
    async fn eviction_retires_but_keeps_the_oldest_registered() {
        let pool: SharedPool<Turn> = SharedPool::default();
        let mut kept = Vec::new();
        for index in 0..=LIMIT {
            let ownership = StdMutex::new(Ownership::Owned);
            let (process, exit) = offer(launch(1));
            let (_, claims) = park(&ownership, &pool, &format!("t{index}"), process).expect("parked");
            kept.push((claims, exit));
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        assert!(kept[0].0.try_recv().is_err_and(|error| error == oneshot::error::TryRecvError::Closed));
        assert!(matches!(take(&pool, "t0", Some(&launch(1))), Take::Wait));
        assert!(matches!(take(&pool, &format!("t{LIMIT}"), Some(&launch(1))), Take::Reuse(_)));
    }

    #[tokio::test]
    async fn idle_work_before_a_claim_refuses_the_handoff() {
        let pool: SharedPool<Turn> = SharedPool::default();
        let ownership = StdMutex::new(Ownership::Owned);
        let (process, _exit) = offer(launch(1));
        let (serial, claims) = park(&ownership, &pool, "t", process).expect("parked");
        // The starter claims it before the reader sees the work it started.
        let Take::Reuse(reuse) = take(&pool, "t", Some(&launch(1))) else { panic!("reusable") };
        let output = b"{\"type\":\"stream_event\",\"event\":{\"type\":\"message_start\"}}\n".as_slice();
        let mut lines = BufReader::new(output).lines();
        let (reply, _replied) = oneshot::channel();
        let waiting = tokio::spawn({
            let pool = pool.clone();
            async move { matches!(wait(&pool, "t", serial, claims, &mut lines).await, Parked::Dirty(_)) }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(reuse.handoff.send(claim(reply)).is_ok());
        assert!(waiting.await.unwrap());
    }

    #[tokio::test]
    async fn a_clean_claim_is_handed_over_and_idle_status_is_dropped() {
        let pool: SharedPool<Turn> = SharedPool::default();
        let ownership = StdMutex::new(Ownership::Owned);
        let (process, _exit) = offer(launch(1));
        let (serial, claims) = park(&ownership, &pool, "t", process).expect("parked");
        // The process stays open and only reports its last prompt complete.
        let (mut cli_out, app_in) = tokio::io::duplex(1024);
        cli_out.write_all(b"{\"type\":\"command_lifecycle\",\"state\":\"completed\",\"command_uuid\":\"old\"}\n").await.unwrap();
        let mut lines = BufReader::new(app_in).lines();
        let Take::Reuse(reuse) = take(&pool, "t", Some(&launch(1))) else { panic!("reusable") };
        let (reply, _replied) = oneshot::channel();
        assert!(reuse.handoff.send(claim(reply)).is_ok());
        assert!(matches!(wait(&pool, "t", serial, claims, &mut lines).await, Parked::Claimed(_)));
        // Claimed, it can no longer be retired by a stop of the finished turn.
        assert!(!retire_if_parked(&pool, "t", serial));
        adopted(&pool, "t", serial);
        assert!(matches!(take(&pool, "t", Some(&launch(1))), Take::Fresh));
        drop(cli_out);
    }

    #[tokio::test]
    async fn a_reader_that_vanished_leaves_its_process_uncertain() {
        let pool: SharedPool<Turn> = SharedPool::default();
        let ownership = StdMutex::new(Ownership::Owned);
        let (process, exit) = offer(launch(1));
        let (_serial, claims) = park(&ownership, &pool, "t", process).expect("parked");
        drop(claims);
        drop(exit);
        assert!(matches!(take(&pool, "t", Some(&launch(1))), Take::Uncertain(_)));
        // Force Stop cuts the still-running child off and deregisters it.
        assert!(stop_thread(&pool, "t").await.is_ok());
        assert!(matches!(take(&pool, "t", Some(&launch(1))), Take::Fresh));
    }

    #[tokio::test]
    async fn a_reused_process_carries_what_it_showed_about_itself() {
        let pool: SharedPool<Turn> = SharedPool::default();
        let ownership = StdMutex::new(Ownership::Owned);
        let (process, _exit) = offer(launch(1));
        process.process.tree_cutoff_confirmed.store(true, Ordering::Release);
        let receipt = process.process.tree_cutoff_confirmed.clone();
        park(&ownership, &pool, "t", process).expect("parked");
        let Take::Reuse(reuse) = take(&pool, "t", Some(&launch(1))) else { panic!("reusable") };
        assert!(reuse.process.context_summary_supported);
        assert!(reuse.process.send_now_supported);
        assert!(Arc::ptr_eq(&reuse.process.tree_cutoff_confirmed, &receipt));
    }

    #[tokio::test]
    async fn output_already_waiting_refuses_a_claim() {
        let ready = |text: &'static str| BufReader::new(text.as_bytes()).lines();
        assert!(activity_pending(&mut ready("{\"type\":\"stream_event\",\"event\":{\"type\":\"message_start\"}}\n")).await);
        // Output that ended is: the process is gone.
        assert!(activity_pending(&mut ready("{\"type\":\"rate_limit_event\"}\n")).await);
        // Idle status, then nothing more yet on an open pipe, is not.
        let (mut cli_out, app_in) = tokio::io::duplex(1024);
        cli_out.write_all(b"{\"type\":\"rate_limit_event\"}\n").await.unwrap();
        assert!(!activity_pending(&mut BufReader::new(app_in).lines()).await);
        // The claim and the output are both ready: the output decides.
        let pool: SharedPool<Turn> = SharedPool::default();
        let ownership = StdMutex::new(Ownership::Owned);
        let (process, _exit) = offer(launch(1));
        let (serial, claims) = park(&ownership, &pool, "t", process).expect("parked");
        let Take::Reuse(reuse) = take(&pool, "t", Some(&launch(1))) else { panic!("reusable") };
        let (reply, _replied) = oneshot::channel();
        assert!(reuse.handoff.send(claim(reply)).is_ok());
        let mut lines = ready("{\"type\":\"rate_limit_event\"}\n{\"type\":\"system\",\"subtype\":\"init\"}\n");
        assert!(matches!(wait(&pool, "t", serial, claims, &mut lines).await, Parked::Dirty(_)));
    }

    #[tokio::test]
    async fn force_stop_keeps_the_original_cutoff_receipt() {
        for receipt in [true, false] {
            let pool: SharedPool<Turn> = SharedPool::default();
            let ownership = StdMutex::new(Ownership::Owned);
            let (mut process, exit) = offer(launch(1));
            process.process = super::tests::process(receipt);
            let child = process.child.clone();
            let (serial, _claims) = park(&ownership, &pool, "t", process).expect("parked");
            assert!(retire_if_parked(&pool, "t", serial));
            // The reader's tree cutoff succeeded but the wait for the child
            // timed out; the child exited later and the reader is gone.
            finished(&pool, "t", serial, Err("did not exit in time".into()));
            drop(exit);
            {
                let mut child = child.lock().await;
                let _ = child.start_kill();
                let _ = child.wait().await;
            }
            assert!(blocks(&pool, "t"));
            // Without a pid nothing else can prove the tree ended, so only the
            // retained receipt lets Force Stop clear the thread.
            assert_eq!(stop_thread(&pool, "t").await.is_ok(), receipt);
            assert_eq!(matches!(take(&pool, "t", None), Take::Fresh), receipt);
        }
    }

    #[tokio::test]
    async fn exit_keeps_a_process_its_reader_holds_until_the_reader_finishes() {
        let pool: SharedPool<Turn> = SharedPool::default();
        let ownership = StdMutex::new(Ownership::Owned);
        let (process, exit) = offer(launch(1));
        let child = process.child.clone();
        let (serial, _claims) = park(&ownership, &pool, "t", process).expect("parked");
        assert!(retire_if_parked(&pool, "t", serial));
        // The reader holds the child while it waits out the grace.
        let held = child.lock().await;
        let readers = kill_all(&pool);
        assert_eq!(readers.len(), 1);
        assert!(matches!(take(&pool, "t", None), Take::Wait));
        // Exit hurries the reader, which cuts the process off and finishes.
        timeout(Duration::from_secs(1), exiting()).await.expect("exit signalled");
        drop(held);
        finished(&pool, "t", serial, Ok(()));
        drop(exit);
        timeout(Duration::from_secs(1), await_readers(readers, Duration::from_secs(1))).await.expect("readers awaited");
        assert!(matches!(take(&pool, "t", None), Take::Fresh));
    }

    #[tokio::test]
    async fn the_handoff_write_keeps_draining_and_has_a_deadline() {
        // The CLI writes more than a pipe holds before it reads its input.
        let (mut cli_out, app_in) = tokio::io::duplex(64);
        let (mut app_out, mut cli_in) = tokio::io::duplex(64);
        let cli = tokio::spawn(async move {
            for index in 0..200 {
                cli_out.write_all(format!("{{\"type\":\"rate_limit_event\",\"n\":{index}}}\n").as_bytes()).await.unwrap();
            }
            let mut received = vec![0; 4096];
            cli_in.read_exact(&mut received).await.unwrap();
            (cli_out, cli_in)
        });
        let mut lines = BufReader::new(app_in).lines();
        let prompt = vec![b'x'; 4096];
        let (written, drained) = write_while_draining(&mut app_out, &prompt, &mut lines, Instant::now() + Duration::from_secs(5)).await;
        assert!(written.is_ok());
        assert_eq!(drained.len(), 200);
        let _keep = cli.await.unwrap();
        // A CLI that never reads its input fails the write at the deadline.
        let (stalled_out, _stalled_in) = tokio::io::duplex(8);
        let (_unused, app_in) = tokio::io::duplex(8);
        let mut stalled_out = stalled_out;
        let mut lines = BufReader::new(app_in).lines();
        let (written, _) = write_while_draining(&mut stalled_out, &prompt, &mut lines, Instant::now() + Duration::from_millis(50)).await;
        assert!(written.is_err());
    }

    #[test]
    fn cumulative_result_usage_is_restated_per_result() {
        let model = |input: u64, output: u64, read: u64, written: u64| json!({
            "inputTokens": input, "outputTokens": output, "cacheReadInputTokens": read,
            "cacheCreationInputTokens": written, "cacheCreationEphemeral1hInputTokens": written,
            "cacheCreationEphemeral5mInputTokens": 0, "thinkingTokens": 0, "webSearchRequests": 0,
        });
        // The cumulative engine path: usage is the sum of modelUsage.
        let mut cumulative = json!({
            "type": "result",
            "usage": {"input_tokens": 4, "output_tokens": 6, "cache_read_input_tokens": 4143, "cache_creation_input_tokens": 3723,
                      "server_tool_use": {"web_search_requests": 0}, "service_tier": "standard"},
            "modelUsage": {"claude-haiku-5-5": model(4, 6, 4143, 3723)},
            "model_usage_since_last_result": {"claude-haiku-5-5": model(2, 3, 3494, 458)},
        });
        assert!(normalize_result_usage(&mut cumulative));
        assert_eq!(cumulative["usage"]["input_tokens"], 2);
        assert_eq!(cumulative["usage"]["output_tokens"], 3);
        assert_eq!(cumulative["usage"]["cache_read_input_tokens"], 3494);
        assert_eq!(cumulative["usage"]["cache_creation_input_tokens"], 458);
        assert_eq!(cumulative["usage"]["cache_creation"]["ephemeral_1h_input_tokens"], 458);
        assert_eq!(cumulative["usage"]["service_tier"], "standard");
        assert_eq!(cumulative["modelUsage"], cumulative["model_usage_since_last_result"]);
        // Observed with Claude Code 2.1.331: usage is already this turn's.
        let mut per_turn = json!({
            "type": "result",
            "usage": {"input_tokens": 2, "output_tokens": 3, "cache_read_input_tokens": 3494, "cache_creation_input_tokens": 458},
            "modelUsage": {"claude-haiku-5-5": model(4, 6, 4143, 3723)},
            "model_usage_since_last_result": {"claude-haiku-5-5": model(2, 3, 3494, 458)},
        });
        let before = per_turn.clone();
        assert!(!normalize_result_usage(&mut per_turn));
        assert_eq!(per_turn, before);
        // A first result, where all three agree, and older CLIs are untouched.
        let mut first = json!({
            "usage": {"input_tokens": 2, "output_tokens": 3, "cache_read_input_tokens": 649, "cache_creation_input_tokens": 3265},
            "modelUsage": {"m": model(2, 3, 649, 3265)},
            "model_usage_since_last_result": {"m": model(2, 3, 649, 3265)},
        });
        assert!(!normalize_result_usage(&mut first));
        let mut older = json!({
            "usage": {"input_tokens": 4, "output_tokens": 6, "cache_read_input_tokens": 1, "cache_creation_input_tokens": 1},
            "modelUsage": {"m": model(4, 6, 1, 1)},
        });
        assert!(!normalize_result_usage(&mut older));
    }
}
