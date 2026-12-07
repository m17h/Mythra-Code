//! Warm Claude Code processes. A stream-json Claude Code process accepts any
//! number of user messages, so after a turn ends cleanly its process is kept
//! open, idle, and the thread's next turn writes its prompt to it instead of
//! spawning, initializing and confirming billing again.
//!
//! A process is only reused by a turn with exactly the same launch: binary,
//! home, folder, model, effort, permission, prompt, plugins, MCP servers,
//! sub-agent settings and billing (key, selection and Claude auth
//! generation). Anything else retires it and the turn spawns fresh, as
//! before. Billing is confirmed once, when the process is opened; an in-app
//! sign-in, key or billing change retires every warm process
//! (`invalidate_claude_auth`). A credential change made outside the app
//! while a process is open cannot be detected, the same limit a long turn
//! already has.
//!
//! Idle processes are bounded in time (`IDLE`) and number (`LIMIT`), and are
//! retired when their conversation is deleted and killed at app exit. An
//! idle process that starts work on its own (for example a background task
//! notification) is killed: nothing may be billed without a turn.

use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex as StdMutex, PoisonError},
    time::Duration,
};
use tokio::{
    io::AsyncBufRead,
    process::{Child, ChildStdin},
    sync::{oneshot, watch, Mutex},
    time::{timeout, Instant},
};

/// How long an idle process is kept for its thread's next turn.
pub(crate) const IDLE: Duration = Duration::from_secs(10 * 60);
/// The most idle processes kept at once; the longest-idle one is retired.
pub(crate) const LIMIT: usize = 3;
/// A retired process normally exits within a second of its input closing.
const RETIRE_WAIT: Duration = Duration::from_secs(12);

/// What a process was launched with. Only a turn with the same key, the same
/// Claude auth generation and no attachment folder outside the process's
/// `--add-dir` list may reuse it.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct LaunchIdentity {
    pub(crate) key: [u8; 32],
    pub(crate) add_dirs: Vec<PathBuf>,
    pub(crate) auth_generation: u64,
}

impl LaunchIdentity {
    pub(crate) fn reusable_for(&self, wanted: &LaunchIdentity) -> bool {
        self.key == wanted.key
            && self.auth_generation == wanted.auth_generation
            && wanted.add_dirs.iter().all(|dir| self.add_dirs.contains(dir))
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

/// A turn adopting a warm process first claims its reader, which then stops
/// reading until `turn` resolves: with the adopting turn once its prompt is
/// written, or with an error (the start failed) to retire the process.
pub(crate) struct Claim {
    pub(crate) turn: oneshot::Receiver<Adoption>,
}

pub(crate) struct Adoption {
    pub(crate) runtime: Arc<crate::ClaudeTurn>,
    pub(crate) prompt_id: String,
}

/// An idle process waiting for its thread's next turn. Dropping it closes the
/// process's input, which ends it; its reader then reaps it.
pub(crate) struct WarmProcess {
    serial: u64,
    pub(crate) launch: LaunchIdentity,
    pub(crate) stdin: ChildStdin,
    pub(crate) child: Arc<Mutex<Child>>,
    pub(crate) pid: Option<u32>,
    pub(crate) native_background_enabled: bool,
    pub(crate) handoff: oneshot::Sender<Claim>,
    /// Closed when the process's reader has finished, after it was reaped.
    pub(crate) exited: watch::Receiver<()>,
    parked_at: Instant,
}

impl WarmProcess {
    pub(crate) fn new(
        launch: LaunchIdentity,
        stdin: ChildStdin,
        child: Arc<Mutex<Child>>,
        pid: Option<u32>,
        native_background_enabled: bool,
        handoff: oneshot::Sender<Claim>,
        exited: watch::Receiver<()>,
    ) -> Self {
        Self { serial: 0, launch, stdin, child, pid, native_background_enabled, handoff, exited, parked_at: Instant::now() }
    }
}

#[derive(Default)]
pub(crate) struct Pool {
    processes: HashMap<String, WarmProcess>,
    serial: u64,
}

pub(crate) type SharedPool = Arc<StdMutex<Pool>>;

fn lock(pool: &SharedPool) -> std::sync::MutexGuard<'_, Pool> {
    pool.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Keeps `process` for `thread`'s next turn and returns its serial. A process
/// already kept for the thread, and the longest-idle ones past `LIMIT`, are
/// retired.
pub(crate) fn park(pool: &SharedPool, thread: &str, mut process: WarmProcess) -> u64 {
    let mut retired = Vec::new();
    let serial = {
        let mut pool = lock(pool);
        pool.serial += 1;
        process.serial = pool.serial;
        process.parked_at = Instant::now();
        retired.extend(pool.processes.remove(thread));
        while pool.processes.len() >= LIMIT {
            let Some(oldest) = pool.processes.iter().min_by_key(|(_, process)| process.parked_at).map(|(thread, _)| thread.clone()) else { break };
            retired.extend(pool.processes.remove(&oldest));
        }
        pool.processes.insert(thread.to_string(), process);
        pool.serial
    };
    drop(retired);
    serial
}

/// Takes the thread's idle process, if any. The caller adopts or retires it.
pub(crate) fn take(pool: &SharedPool, thread: &str) -> Option<WarmProcess> {
    lock(pool).processes.remove(thread)
}

fn remove_if_current(pool: &SharedPool, thread: &str, serial: u64) -> Option<WarmProcess> {
    let mut pool = lock(pool);
    if pool.processes.get(thread).is_some_and(|process| process.serial == serial) {
        pool.processes.remove(thread)
    } else {
        None
    }
}

pub(crate) fn retire_thread(pool: &SharedPool, thread: &str) {
    let retired = take(pool, thread);
    drop(retired);
}

pub(crate) fn retire_all(pool: &SharedPool) {
    let retired: Vec<_> = lock(pool).processes.drain().map(|(_, process)| process).collect();
    drop(retired);
}

/// Retires `process` and waits (bounded) until its reader has reaped it, so a
/// fresh `--resume` of the same session cannot race its final save.
pub(crate) async fn retire_and_wait(process: WarmProcess) {
    let mut exited = process.exited.clone();
    drop(process);
    let _ = timeout(RETIRE_WAIT, async { while exited.changed().await.is_ok() {} }).await;
}

/// At app exit: stop every idle process tree at once.
pub(crate) fn kill_all(pool: &SharedPool) {
    let retired: Vec<_> = lock(pool).processes.drain().map(|(_, process)| process).collect();
    for process in retired {
        if let Some(pid) = process.pid {
            let _ = crate::kill_process_tree(pid);
        }
        if let Ok(mut child) = process.child.try_lock() {
            let _ = child.start_kill();
        }
    }
}

/// Output that means an idle process started work by itself. The lifecycle
/// completion of the last prompt, rate-limit notices and similar status can
/// follow a result and are ignored.
pub(crate) fn idle_line_is_activity(line: &str) -> bool {
    let Ok(message) = serde_json::from_str::<Value>(line) else { return false };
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

pub(crate) enum Parked {
    /// A turn adopted the process; its prompt has been written.
    Adopted(Adoption),
    /// Retired (idle timeout, eviction, invalidation) or the adopting start
    /// failed; its input is closed and it should exit by itself.
    Retired,
    /// It started work without a turn; it must be killed.
    Activity,
    /// Its output ended.
    Exited,
}

/// Waits while the process is parked: for a turn to adopt it, for it to be
/// retired, or for its idle time to run out. Idle output is drained.
pub(crate) async fn wait<R: AsyncBufRead + Unpin>(
    pool: &SharedPool,
    thread: &str,
    serial: u64,
    mut handoff: oneshot::Receiver<Claim>,
    lines: &mut tokio::io::Lines<R>,
) -> Parked {
    let deadline = Instant::now() + IDLE;
    let claim = loop {
        tokio::select! {
            claim = &mut handoff => break claim.ok(),
            line = lines.next_line() => {
                let reason = match line {
                    Ok(Some(text)) if !idle_line_is_activity(&text) => continue,
                    Ok(Some(_)) => Parked::Activity,
                    _ => Parked::Exited,
                };
                if remove_if_current(pool, thread, serial).is_some() {
                    return reason;
                }
                // A turn (or a retirement) already took it from the pool.
                break (&mut handoff).await.ok();
            }
            _ = tokio::time::sleep_until(deadline) => {
                if remove_if_current(pool, thread, serial).is_some() {
                    return Parked::Retired;
                }
                break (&mut handoff).await.ok();
            }
        }
    };
    let Some(claim) = claim else { return Parked::Retired };
    match claim.turn.await {
        Ok(adoption) => Parked::Adopted(adoption),
        Err(_) => Parked::Retired,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn reuse_needs_the_same_launch_and_known_folders() {
        let process = LaunchIdentity { key: [1; 32], add_dirs: vec![PathBuf::from("/a"), PathBuf::from("/b")], auth_generation: 4 };
        let same = LaunchIdentity { add_dirs: vec![PathBuf::from("/b")], ..process.clone() };
        assert!(process.reusable_for(&same));
        assert!(!process.reusable_for(&LaunchIdentity { add_dirs: vec![PathBuf::from("/c")], ..process.clone() }));
        assert!(!process.reusable_for(&LaunchIdentity { auth_generation: 5, ..process.clone() }));
        assert!(!process.reusable_for(&LaunchIdentity { key: [2; 32], ..process.clone() }));
    }

    #[test]
    fn launch_key_fields_are_unambiguous() {
        let a = LaunchKey::new().text("model", "ab").text("effort", "c").finish();
        let b = LaunchKey::new().text("model", "a").text("effort", "bc").finish();
        assert_ne!(a, b);
        assert_ne!(LaunchKey::new().optional("x", None).finish(), LaunchKey::new().optional("x", Some("none")).finish());
    }
}
