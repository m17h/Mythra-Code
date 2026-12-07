//! Time-to-first-token diagnostics. Each timed turn's native milestones are
//! kept in memory, keyed by the renderer's attempt id, until the renderer
//! finishes the turn's record and asks for it to be written. One JSON line per
//! turn is appended to `<app data>/diagnostics/first-token.jsonl`, rotated at
//! a fixed size.
//!
//! The written line has a fixed, allowlisted shape: no paths, prompts, error
//! text or other free-form values. Mark names, error codes, native details and
//! their values come from fixed lists, and the names native code records are
//! never taken from the renderer. Projects and threads appear only as short
//! salted hashes, so turns can be grouped without saying what they were.
//!
//! Native code that knows its attempt (a Claude turn and its process reader)
//! marks it directly through an `Attempt`. Code that only knows the thread
//! (app-server events) marks through the thread's pointer, which a start
//! installs only once it is being sent (`bind`) and removes again if it is
//! refused, so a refused start never takes a running turn's marks.
//!
//! Every timestamp is wall-clock epoch milliseconds, the same clock the
//! renderer reads with `Date.now()`, so native and renderer marks compare
//! directly. Recording a mark is one short mutex hold and two map lookups.

use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock, PoisonError},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

const FILE_NAME: &str = "first-token.jsonl";
const ROTATED_NAME: &str = "first-token.1.jsonl";
const SALT_NAME: &str = "first-token-salt";
/// The live file is rotated to `.1` once it passes this size; the older
/// rotation is replaced, so the two files together stay under ~4 MiB. When
/// the rotation cannot happen (a reader holding the file open on Windows),
/// records are dropped rather than growing the live file.
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// A record is a few hundred bytes; anything larger is not written.
const MAX_RECORD_BYTES: usize = 16 * 1024;
const MAX_MARKS: usize = 64;
/// Native marks for a turn whose renderer record never arrives (a crashed
/// renderer) are dropped after this long.
const ENTRY_TTL: Duration = Duration::from_secs(30 * 60);
const MAX_ENTRIES: usize = 64;

/// Mark names only native code records. A renderer value under one of these
/// names is dropped, never merged.
const NATIVE_MARKS: &[&str] = &[
    "native_received",
    "language_tools_started",
    "language_tools_done",
    "process_spawned",
    "initialize_sent",
    "initialize_answered",
    "prompt_written",
    "turn_start_acked",
    "first_cli_event",
    "first_text_from_cli",
    "first_thinking_from_cli",
    "first_text_emitted",
];

/// Mark names the renderer may send (including the later first-paint marks).
const RENDERER_MARKS: &[&str] = &[
    "send",
    "turn_runner_entered",
    "thread_ready",
    "thread_started",
    "thread_resumed",
    "thread_hydrated",
    "checkpoint_started",
    "checkpoint_joined",
    "checkpoint_done",
    "transcript_saved",
    "attachments_ready",
    "skills_resolved",
    "skills_refreshed",
    "skill_roots_ready",
    "instructions_loaded",
    "learned_preferences_loaded",
    "language_tools_checked",
    "bridge_ready",
    "parent_run_ready",
    "runtime_state_read",
    "frontend_prepared",
    "native_returned",
    "first_event_received",
    "first_text_received",
    "first_thinking_received",
    "first_text_painted",
    "first_thinking_painted",
    "first_activity_painted",
    "writing_status_painted",
    "turn_completed",
];

/// The renderer's stable failure codes (`TurnTimingErrorCode`).
const ERROR_CODES: &[&str] = &["cancelled", "delivery_uncertain", "not_dispatched", "remote_rejected", "start_failed"];
const OUTCOMES: &[&str] = &["idle", "starting", "running", "completed", "interrupted", "error", "failed", "timeout", "unknown"];
const SEND_SOURCES: &[&str] = &["composer", "programmatic"];
const PROVIDERS: &[&str] = &["openai", "openrouter", "lmstudio", "claude", "cursor"];
const EFFORTS: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
const PERMISSIONS: &[&str] = &["read-only", "ask", "full"];
const SUBAGENTS: &[&str] = &["off", "mythra", "native"];

/// What a native detail may hold.
enum DetailKind {
    Flag,
    OneOf(&'static [&'static str]),
}

/// The native details that are written, and their allowed values.
const NATIVE_DETAILS: &[(&str, DetailKind)] = &[
    ("nativeProvider", DetailKind::OneOf(&["claude", "codex"])),
    ("claudeResume", DetailKind::Flag),
    ("languageToolsCached", DetailKind::Flag),
    ("process_reused", DetailKind::Flag),
];

struct Entry {
    began: Instant,
    marks: Map<String, Value>,
    details: Map<String, Value>,
}

#[derive(Default)]
struct Records {
    /// Native marks by the renderer's attempt id.
    attempts: HashMap<String, Entry>,
    /// The attempt each thread is currently timing, for native code that only
    /// knows the thread. Installed by `bind`.
    current: HashMap<String, String>,
}

impl Records {
    fn current_mut(&mut self, thread_id: &str) -> Option<&mut Entry> {
        let attempt = self.current.get(thread_id)?;
        self.attempts.get_mut(attempt)
    }
}

fn records() -> std::sync::MutexGuard<'static, Records> {
    static RECORDS: OnceLock<Mutex<Records>> = OnceLock::new();
    RECORDS
        .get_or_init(|| Mutex::new(Records::default()))
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

fn write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// Wall-clock epoch milliseconds with sub-millisecond precision.
pub(crate) fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn rounded(ms: f64) -> Value {
    json!((ms * 10.0).round() / 10.0)
}

/// Renderer attempt ids are UUIDs; anything else is not timed.
fn valid_attempt(attempt: &str) -> bool {
    (1..=64).contains(&attempt.len()) && attempt.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

/// The written attempt id must be a UUID: random, so it says nothing about
/// the user. Other attempt keys may still time a turn but are not written.
fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

fn record_mark(entry: &mut Entry, name: &'static str, at: f64) {
    if NATIVE_MARKS.contains(&name) {
        entry.marks.entry(name.to_owned()).or_insert_with(|| rounded(at));
    }
}

/// One timed attempt's native record, for code that knows which attempt it
/// serves. An untimed attempt (child agents, callers without an attempt id)
/// records nothing.
#[derive(Clone, Debug, Default)]
pub(crate) struct Attempt(Option<Arc<str>>);

impl Attempt {
    fn with_entry(&self, work: impl FnOnce(&mut Entry)) {
        let Some(attempt) = self.0.as_deref() else { return };
        if let Some(entry) = records().attempts.get_mut(attempt) {
            work(entry);
        }
    }

    /// Records the native mark `name` once for this attempt.
    pub(crate) fn mark(&self, name: &'static str) {
        let at = now_ms();
        self.with_entry(|entry| record_mark(entry, name, at));
    }

    /// Like `mark`, but only once `after` has been recorded for this attempt.
    pub(crate) fn mark_after(&self, name: &'static str, after: &'static str) {
        let at = now_ms();
        self.with_entry(|entry| {
            if entry.marks.contains_key(after) {
                record_mark(entry, name, at);
            }
        });
    }

    /// Attaches a native detail. Only allowlisted keys and values are written.
    pub(crate) fn detail(&self, key: &'static str, value: Value) {
        self.with_entry(|entry| {
            entry.details.insert(key.to_owned(), value);
        });
    }
}

/// Starts the native record for a timed attempt and records
/// `native_received`. Nothing is recorded by thread until `bind`.
pub(crate) fn begin(attempt: Option<&str>, provider: &'static str) -> Attempt {
    let at = now_ms();
    let mut guard = records();
    let Records { attempts, current } = &mut *guard;
    attempts.retain(|_, entry| entry.began.elapsed() < ENTRY_TTL);
    let Some(attempt) = attempt.filter(|attempt| valid_attempt(attempt)) else {
        current.retain(|_, attempt| attempts.contains_key(attempt));
        return Attempt::default();
    };
    if attempts.len() >= MAX_ENTRIES {
        if let Some(oldest) = attempts.iter().min_by_key(|(_, entry)| entry.began).map(|(key, _)| key.clone()) {
            attempts.remove(&oldest);
        }
    }
    current.retain(|_, attempt| attempts.contains_key(attempt));
    let mut marks = Map::new();
    marks.insert("native_received".into(), rounded(at));
    let mut details = Map::new();
    details.insert("nativeProvider".into(), json!(provider));
    attempts.insert(attempt.to_owned(), Entry { began: Instant::now(), marks, details });
    Attempt(Some(Arc::from(attempt)))
}

/// A thread's pointer to the attempt it times, installed by `bind`.
pub(crate) struct Binding {
    thread_id: String,
    attempt: Option<Arc<str>>,
    previous: Option<String>,
}

impl Binding {
    /// The start was refused: the thread goes back to timing its earlier
    /// attempt, unless it has been rebound since.
    pub(crate) fn rollback(self) {
        let mut guard = records();
        let Records { attempts, current } = &mut *guard;
        if current.get(&self.thread_id).map(String::as_str) != self.attempt.as_deref() {
            return;
        }
        match self.previous.filter(|previous| attempts.contains_key(previous)) {
            Some(previous) => current.insert(self.thread_id, previous),
            None => current.remove(&self.thread_id),
        };
    }
}

/// Points `thread_id`'s thread-keyed marks at `attempt` (an untimed attempt
/// clears the pointer). Bind a start only as it is sent, and `rollback` the
/// binding if the start is refused.
pub(crate) fn bind(thread_id: &str, attempt: &Attempt) -> Binding {
    let mut guard = records();
    let previous = match attempt.0.as_deref() {
        Some(attempt) => guard.current.insert(thread_id.to_owned(), attempt.to_owned()),
        None => guard.current.remove(thread_id),
    };
    Binding { thread_id: thread_id.to_owned(), attempt: attempt.0.clone(), previous }
}

/// Records the native mark `name` once for the thread's bound attempt, only
/// once `after` has been recorded for it. Calls for a thread that is not
/// being timed are ignored.
pub(crate) fn mark_after(thread_id: &str, name: &'static str, after: &'static str) {
    let at = now_ms();
    if let Some(entry) = records().current_mut(thread_id) {
        if entry.marks.contains_key(after) {
            record_mark(entry, name, at);
        }
    }
}

/// Removes an attempt's native marks, and any thread's pointer to it.
fn take(attempt: &str) -> Option<Entry> {
    let mut guard = records();
    let Records { attempts, current } = &mut *guard;
    let entry = attempts.remove(attempt);
    current.retain(|_, current| current != attempt);
    entry
}

fn diagnostics_dir(app: &AppHandle) -> Option<PathBuf> {
    app_data_dir(app).map(|data| data.join("diagnostics"))
}

fn app_data_dir(app: &AppHandle) -> Option<PathBuf> {
    crate::release_qa::app_data_dir(app).or_else(|_| app.path().app_data_dir()).ok()
}

/// A per-install random salt for project and thread keys, kept beside (not
/// inside) the diagnostics folder. Without one, keys are left out.
fn salt(app: &AppHandle) -> Option<[u8; 32]> {
    static SALT: OnceLock<Option<[u8; 32]>> = OnceLock::new();
    *SALT.get_or_init(|| {
        let path = app_data_dir(app)?.join(SALT_NAME);
        let decode = |text: &str| -> Option<[u8; 32]> {
            let text = text.trim();
            if text.len() != 64 {
                return None;
            }
            let mut salt = [0u8; 32];
            for (index, byte) in salt.iter_mut().enumerate() {
                *byte = u8::from_str_radix(text.get(index * 2..index * 2 + 2)?, 16).ok()?;
            }
            Some(salt)
        };
        if let Some(salt) = fs::read_to_string(&path).ok().as_deref().and_then(decode) {
            return Some(salt);
        }
        let mut salt = [0u8; 32];
        getrandom::fill(&mut salt).ok()?;
        let hex: String = salt.iter().map(|byte| format!("{byte:02x}")).collect();
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(&path, hex).ok()?;
        Some(salt)
    })
}

/// A short, non-reversible key for grouping records.
fn salted_key(salt: &[u8; 32], kind: &str, value: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(salt);
    hash.update(kind.as_bytes());
    hash.update([0]);
    hash.update(value.as_bytes());
    hash.finalize()[..6].iter().map(|byte| format!("{byte:02x}")).collect()
}

fn build_label() -> String {
    let sha = option_env!("MYTHRA_GIT_SHA").unwrap_or("unknown");
    match option_env!("MYTHRA_BUILD_LABEL").filter(|label| !label.is_empty()) {
        Some(label) => format!("{label}@{sha}"),
        None => sha.to_owned(),
    }
}

/// The renderer's half of a record. Only these fields are read; anything else
/// the renderer sends is ignored, and every value is checked before writing.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnRecord {
    id: String,
    thread_id: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    permission: Option<String>,
    new_thread: Option<bool>,
    turn_index: Option<u32>,
    send_source: Option<String>,
    outcome: Option<String>,
    error_code: Option<String>,
    #[serde(default)]
    marks: HashMap<String, f64>,
    #[serde(default)]
    details: TurnDetails,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TurnDetails {
    subagents: Option<String>,
    automatic: Option<bool>,
}

/// Vendor prefixes a public model id may carry (OpenRouter style).
const MODEL_VENDORS: &[&str] = &[
    "anthropic", "openai", "google", "x-ai", "meta-llama", "mistralai", "deepseek", "qwen", "moonshotai", "z-ai", "cohere",
    "microsoft", "amazon", "nvidia",
];
/// Public model families. A model id is written as is only when, after an
/// optional vendor prefix, it is one of these or starts with one followed by
/// a version-like separator.
const MODEL_FAMILIES: &[&str] = &[
    "claude", "opus", "sonnet", "haiku", "fable", "default", "gpt", "chatgpt", "codex", "o1", "o3", "o4", "gemini", "gemma",
    "grok", "composer", "auto", "cursor", "llama", "mistral", "mixtral", "codestral", "devstral", "deepseek", "qwen", "kimi",
    "glm", "command", "phi",
];

/// Whether `value` is a known public model id (for example `claude-opus-4-1`,
/// `gpt-5.5`, `opus[1m]` or `openai/gpt-oss-20b:free`). Paths, file names and
/// anything outside the known families are not.
fn public_model(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    if lower.is_empty() || lower.len() > 64 || [".gguf", ".bin", ".safetensors"].iter().any(|suffix| lower.ends_with(suffix)) {
        return false;
    }
    let base = match lower.split_once('/') {
        Some((vendor, rest)) if MODEL_VENDORS.contains(&vendor) => rest,
        Some(_) => return false,
        None => lower.as_str(),
    };
    if base.is_empty() || base.contains("..") || !base.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.:[]".contains(&byte)) {
        return false;
    }
    MODEL_FAMILIES.iter().any(|family| {
        base.strip_prefix(family)
            .is_some_and(|rest| rest.is_empty() || matches!(rest.as_bytes()[0], b'-' | b'.' | b':' | b'[' | b'0'..=b'9'))
    })
}

/// A model id, the one open-ended value. Known public ids are written as is;
/// anything else (a local model's path or name, a private deployment) is
/// written only as a salted key, or as "other" without a salt.
fn identifier(value: Option<String>, salt: Option<&[u8; 32]>) -> Value {
    let Some(value) = value else { return Value::Null };
    if public_model(&value) {
        return json!(value);
    }
    match salt {
        Some(salt) if !value.is_empty() => json!(format!("hash:{}", salted_key(salt, "model", &value))),
        _ => json!("other"),
    }
}

fn one_of(value: Option<String>, allowed: &[&str]) -> Value {
    match value {
        Some(value) if allowed.contains(&value.as_str()) => json!(value),
        Some(_) => json!("other"),
        None => Value::Null,
    }
}

/// An allowlisted native detail with an allowed value, as written.
fn native_detail(key: &str, value: Value) -> Option<Value> {
    let (_, kind) = NATIVE_DETAILS.iter().find(|(name, _)| *name == key)?;
    match (kind, value) {
        (DetailKind::Flag, value @ Value::Bool(_)) => Some(value),
        (DetailKind::OneOf(allowed), Value::String(text)) if allowed.contains(&text.as_str()) => Some(Value::String(text)),
        _ => None,
    }
}

fn valid_time(at: &Value) -> bool {
    at.as_f64().is_some_and(|at| at.is_finite() && at > 0.0)
}

struct Context<'a> {
    salt: Option<&'a [u8; 32]>,
    project_path: Option<&'a str>,
    build: String,
    app_version: String,
    app_identifier: String,
    written_at: f64,
}

/// Builds the line to append: a fixed set of fields, the renderer's
/// allowlisted marks, the native marks (names only native code records), and
/// a `sinceSendMs` summary.
fn record_line(record: TurnRecord, native: Option<Entry>, context: Context<'_>) -> Option<String> {
    let (native_marks, native_details) = native.map(|entry| (entry.marks, entry.details)).unwrap_or_default();
    let mut marks = Map::new();
    let renderer_marks = record
        .marks
        .into_iter()
        .filter(|(name, _)| RENDERER_MARKS.contains(&name.as_str()))
        .map(|(name, at)| (name, json!(at)));
    let native_marks = native_marks.into_iter().filter(|(name, _)| NATIVE_MARKS.contains(&name.as_str()));
    for (name, at) in renderer_marks.chain(native_marks) {
        if valid_time(&at) && marks.len() < MAX_MARKS && !marks.contains_key(&name) {
            marks.insert(name, at);
        }
    }
    let mut object = Map::new();
    object.insert("id".into(), json!(is_uuid(&record.id).then_some(record.id)));
    if let Some(salt) = context.salt {
        let key = |kind: &str, value: Option<&str>| value.filter(|value| !value.is_empty()).map(|value| salted_key(salt, kind, value));
        object.insert("threadKey".into(), json!(key("thread", record.thread_id.as_deref())));
        let project = context.project_path.map(|path| path.trim_end_matches(['/', '\\']));
        object.insert("projectKey".into(), json!(key("project", project)));
    }
    object.insert("provider".into(), one_of(record.provider, PROVIDERS));
    object.insert("model".into(), identifier(record.model, context.salt));
    object.insert("effort".into(), one_of(record.effort, EFFORTS));
    object.insert("permission".into(), one_of(record.permission, PERMISSIONS));
    object.insert("newThread".into(), json!(record.new_thread));
    object.insert("turnIndex".into(), json!(record.turn_index));
    object.insert("sendSource".into(), one_of(record.send_source, SEND_SOURCES));
    object.insert("outcome".into(), one_of(record.outcome, OUTCOMES));
    if record.error_code.is_some() {
        object.insert("errorCode".into(), one_of(record.error_code, ERROR_CODES));
    }
    let mut details = Map::new();
    if let Some(subagents) = record.details.subagents {
        details.insert("subagents".into(), one_of(Some(subagents), SUBAGENTS));
    }
    if let Some(automatic) = record.details.automatic {
        details.insert("automatic".into(), json!(automatic));
    }
    object.insert("details".into(), Value::Object(details));
    // Native details sit at the top level, under allowlisted names the fixed
    // fields above do not use.
    for (key, value) in native_details {
        if object.contains_key(&key) {
            continue;
        }
        if let Some(value) = native_detail(&key, value) {
            object.insert(key, value);
        }
    }
    // For reading by eye: [mark, ms after `send`] pairs in time order.
    if let Some(send) = marks.get("send").and_then(Value::as_f64) {
        let mut ordered: Vec<(&String, f64)> = marks.iter().filter_map(|(name, at)| at.as_f64().map(|at| (name, at))).collect();
        ordered.sort_by(|a, b| a.1.total_cmp(&b.1));
        let since: Vec<Value> = ordered.into_iter().map(|(name, at)| json!([name, (at - send).round() as i64])).collect();
        object.insert("sinceSendMs".into(), Value::Array(since));
    }
    object.insert("marks".into(), Value::Object(marks));
    object.insert("build".into(), json!(context.build));
    object.insert("appVersion".into(), json!(context.app_version));
    object.insert("appIdentifier".into(), json!(context.app_identifier));
    object.insert("writtenAt".into(), rounded(context.written_at));
    let line = serde_json::to_string(&Value::Object(object)).ok()?;
    (line.len() <= MAX_RECORD_BYTES).then_some(line)
}

/// Appends one line, rotating first when the live file is full. A rotation
/// that fails drops the line, so the live file never grows past its cap by
/// more than one record.
fn append_line(directory: &Path, line: &str) -> Result<(), String> {
    let _write = write_lock().lock().unwrap_or_else(PoisonError::into_inner);
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let path = directory.join(FILE_NAME);
    let size = match fs::metadata(&path) {
        Ok(meta) => meta.len(),
        Err(error) if error.kind() == ErrorKind::NotFound => 0,
        Err(error) => return Err(error.to_string()),
    };
    if size >= MAX_FILE_BYTES {
        fs::rename(&path, directory.join(ROTATED_NAME))
            .map_err(|error| format!("The first-token log could not be rotated, so this record was dropped: {error}"))?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| error.to_string())?;
    file.write_all(format!("{line}\n").as_bytes())
        .map_err(|error| error.to_string())
}

/// Completes a renderer turn record with its attempt's native marks and
/// appends it as one JSON line. `project_path` is only hashed into the
/// record's `projectKey`; it is never written.
#[tauri::command]
pub(crate) async fn ttft_record(app: AppHandle, record: TurnRecord, project_path: Option<String>) -> Result<(), String> {
    let native = take(&record.id);
    let build = build_label();
    let app_version = app.package_info().version.to_string();
    let app_identifier = app.config().identifier.clone();
    let written_at = now_ms();
    tauri::async_runtime::spawn_blocking(move || {
        let directory = diagnostics_dir(&app).ok_or("The app data folder is unavailable.")?;
        let salt = salt(&app);
        let context = Context { salt: salt.as_ref(), project_path: project_path.as_deref(), build, app_version, app_identifier, written_at };
        let line = record_line(record, native, context).ok_or("The first-token record was too large to write.")?;
        append_line(&directory, &line)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context() -> Context<'static> {
        Context { salt: None, project_path: None, build: "b".into(), app_version: "v".into(), app_identifier: "i".into(), written_at: 1.0 }
    }

    fn record(value: Value) -> TurnRecord {
        serde_json::from_value(value).expect("record")
    }

    fn line(record: TurnRecord, native: Option<Entry>) -> Value {
        serde_json::from_str(&record_line(record, native, context()).expect("line")).expect("json")
    }

    fn entry(marks: &[(&str, f64)], details: &[(&str, Value)]) -> Entry {
        Entry {
            began: Instant::now(),
            marks: marks.iter().map(|(name, at)| ((*name).to_owned(), json!(at))).collect(),
            details: details.iter().map(|(key, value)| ((*key).to_owned(), value.clone())).collect(),
        }
    }

    #[test]
    fn only_allowlisted_names_and_values_are_written() {
        let written = line(
            record(json!({
                "id": "a-1",
                "provider": "claude",
                "effort": "my secret effort",
                "permission": "full",
                "sendSource": "composer",
                "outcome": "completed",
                "errorCode": "some_new_code",
                "marks": {"send": 10.0, "first_text_painted": 30.0, "made_up_mark": 20.0, "prompt_written": 1.0},
                "details": {"subagents": "/Users/me/project"},
            })),
            Some(entry(
                &[("prompt_written", 15.0), ("invented_native", 16.0)],
                &[("process_reused", json!(true)), ("nativeProvider", json!("/tmp/x")), ("someKey", json!(1)), ("claudeResume", json!("yes"))],
            )),
        );
        let marks = written["marks"].as_object().unwrap();
        assert_eq!(marks.len(), 3, "{marks:?}");
        assert_eq!(marks["send"], json!(10.0));
        assert_eq!(marks["first_text_painted"], json!(30.0));
        // The renderer cannot supply a native milestone; the native one stands.
        assert_eq!(marks["prompt_written"], json!(15.0));
        assert_eq!(written["effort"], "other");
        assert_eq!(written["errorCode"], "other");
        assert_eq!(written["details"]["subagents"], "other");
        assert_eq!(written["process_reused"], true);
        assert!(written.get("nativeProvider").is_none());
        assert!(written.get("someKey").is_none());
        assert!(written.get("claudeResume").is_none());
    }

    #[test]
    fn only_public_model_ids_and_uuid_attempts_are_written_as_is() {
        for model in ["claude-opus-4-1", "claude-fable-5", "opus[1m]", "gpt-5.5", "o3", "o4-mini", "auto", "openai/gpt-oss-20b:free", "Qwen2.5-7B-Instruct"] {
            assert_eq!(identifier(Some(model.into()), None), json!(model), "{model}");
        }
        let salt = [7u8; 32];
        for model in ["team/private/model.gguf", "my-finetune", "/Users/me/models/x", "llama-3-8b.gguf", "qwen/../../x", "acme/gpt-5"] {
            assert_eq!(identifier(Some(model.into()), None), json!("other"), "{model}");
            let hashed = identifier(Some(model.into()), Some(&salt));
            let hashed = hashed.as_str().unwrap();
            assert!(hashed.starts_with("hash:") && !hashed.contains(model), "{model} -> {hashed}");
        }
        let uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
        assert_eq!(line(record(json!({"id": uuid})), None)["id"], json!(uuid));
        for id in ["a-1", "someUserText", "0f8fad5b-d9cb-469f-a165-70867728950", "0f8fad5bxd9cb-469f-a165-70867728950e"] {
            assert_eq!(line(record(json!({"id": id})), None)["id"], Value::Null, "{id}");
        }
    }

    #[test]
    fn a_renderer_native_mark_without_a_native_value_is_dropped() {
        let written = line(record(json!({"id": "a-2", "marks": {"send": 10.0, "first_text_from_cli": 12.0}})), None);
        assert!(written["marks"].get("first_text_from_cli").is_none());
        assert_eq!(written["errorCode"], Value::Null);
    }

    #[test]
    fn a_refused_start_never_takes_a_running_turns_marks() {
        let thread = "ttft-test-thread";
        let running = begin(Some("ttft-running"), "codex");
        let binding = bind(thread, &running);
        drop(binding);
        running.mark("prompt_written");
        // A second start is bound as it is sent, then refused.
        let refused = begin(Some("ttft-refused"), "codex");
        refused.mark("prompt_written");
        bind(thread, &refused).rollback();
        mark_after(thread, "first_cli_event", "prompt_written");
        // Attempts that know themselves never go through the thread.
        running.mark("first_text_from_cli");
        refused.mark("made_up");
        let running = take("ttft-running").expect("running");
        let refused = take("ttft-refused").expect("refused");
        assert!(running.marks.contains_key("first_cli_event"));
        assert!(running.marks.contains_key("first_text_from_cli"));
        assert!(!refused.marks.contains_key("first_cli_event"));
        assert!(!refused.marks.contains_key("made_up"));
        // An untimed start records nothing and leaves no pointer behind.
        let untimed = begin(None, "claude");
        untimed.mark("prompt_written");
        bind(thread, &untimed);
        assert!(records().current.get(thread).is_none());
    }
}
