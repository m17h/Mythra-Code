//! Time-to-first-token diagnostics. Each timed turn's native milestones are
//! kept in memory, keyed by the renderer's attempt id, until the renderer
//! finishes the turn's record and asks for it to be written. One JSON line per
//! turn is appended to `<app data>/diagnostics/first-token.jsonl`, rotated at
//! a fixed size.
//!
//! The written line has a fixed, allowlisted shape: no paths, prompts, error
//! text or other free-form values. Projects and threads appear only as short
//! salted hashes, so turns can be grouped without saying what they were.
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
    sync::{Mutex, OnceLock, PoisonError},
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

struct Entry {
    began: Instant,
    marks: Map<String, Value>,
    details: Map<String, Value>,
}

#[derive(Default)]
struct Records {
    /// Native marks by the renderer's attempt id.
    attempts: HashMap<String, Entry>,
    /// The attempt each thread is currently timing. Native code that only
    /// knows the thread (process output, app-server events) records here.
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

/// Starts the native record for a timed turn on `thread_id` and records
/// `native_received`. A start without an attempt id (child agents, untimed
/// callers) only stops the thread's earlier attempt from collecting marks.
pub(crate) fn begin(thread_id: &str, attempt: Option<&str>, provider: &str) {
    let at = now_ms();
    let mut guard = records();
    let Records { attempts, current } = &mut *guard;
    attempts.retain(|_, entry| entry.began.elapsed() < ENTRY_TTL);
    current.remove(thread_id);
    let Some(attempt) = attempt.filter(|attempt| valid_attempt(attempt)) else {
        current.retain(|_, attempt| attempts.contains_key(attempt));
        return;
    };
    if attempts.len() >= MAX_ENTRIES {
        if let Some(oldest) = attempts.iter().min_by_key(|(_, entry)| entry.began).map(|(key, _)| key.clone()) {
            attempts.remove(&oldest);
        }
    }
    let mut marks = Map::new();
    marks.insert("native_received".into(), rounded(at));
    let mut details = Map::new();
    details.insert("nativeProvider".into(), json!(provider));
    attempts.insert(attempt.to_owned(), Entry { began: Instant::now(), marks, details });
    current.retain(|_, attempt| attempts.contains_key(attempt));
    current.insert(thread_id.to_owned(), attempt.to_owned());
}

/// Records `name` once for the thread's current attempt. Later calls, and
/// calls for a thread that is not being timed, are ignored.
pub(crate) fn mark(thread_id: &str, name: &str) {
    let at = now_ms();
    if let Some(entry) = records().current_mut(thread_id) {
        entry.marks.entry(name.to_owned()).or_insert_with(|| rounded(at));
    }
}

/// Like `mark`, but only once `after` has been recorded for this attempt.
pub(crate) fn mark_after(thread_id: &str, name: &str, after: &str) {
    let at = now_ms();
    if let Some(entry) = records().current_mut(thread_id) {
        if entry.marks.contains_key(after) {
            entry.marks.entry(name.to_owned()).or_insert_with(|| rounded(at));
        }
    }
}

/// Attaches a native detail (for example whether language tools were cached).
/// Only booleans, numbers and short identifier strings are ever written.
pub(crate) fn detail(thread_id: &str, key: &str, value: Value) {
    if let Some(entry) = records().current_mut(thread_id) {
        entry.details.insert(key.to_owned(), value);
    }
}

/// Removes an attempt's native marks, and the thread's pointer to it.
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

/// An identifier-like value (provider, model, effort, permission). Values that
/// look like paths or prose are replaced with "other".
fn identifier(value: Option<String>) -> Value {
    let Some(value) = value else { return Value::Null };
    let bytes = value.as_bytes();
    let plain = (1..=96).contains(&bytes.len())
        && !matches!(bytes[0], b'/' | b'~' | b'.')
        && bytes.get(1) != Some(&b':')
        && bytes.iter().all(|byte| byte.is_ascii_alphanumeric() || b"-_.:@+/[]".contains(byte));
    json!(if plain { value } else { "other".to_owned() })
}

fn one_of(value: Option<String>, allowed: &[&str]) -> Value {
    match value {
        Some(value) if allowed.contains(&value.as_str()) => json!(value),
        Some(_) => json!("other"),
        None => Value::Null,
    }
}

/// Mark names and error codes are lower snake case.
fn snake(name: &str) -> bool {
    (1..=48).contains(&name.len())
        && name.as_bytes()[0].is_ascii_lowercase()
        && name.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

fn native_detail(value: Value) -> Option<Value> {
    match value {
        Value::Bool(_) | Value::Number(_) => Some(value),
        Value::String(text) => Some(identifier(Some(text))),
        _ => None,
    }
}

struct Context<'a> {
    salt: Option<&'a [u8; 32]>,
    project_path: Option<&'a str>,
    build: String,
    app_version: String,
    app_identifier: String,
    written_at: f64,
}

/// Builds the line to append: a fixed set of fields, native marks merged in
/// (a renderer mark of the same name wins), and a `sinceSendMs` summary.
fn record_line(record: TurnRecord, native: Option<Entry>, context: Context<'_>) -> Option<String> {
    let (native_marks, native_details) = native.map(|entry| (entry.marks, entry.details)).unwrap_or_default();
    let mut marks = Map::new();
    let renderer_marks = record.marks.into_iter().map(|(name, at)| (name, json!(at)));
    for (name, at) in renderer_marks.chain(native_marks) {
        let valid = snake(&name) && at.as_f64().is_some_and(|at| at.is_finite() && at > 0.0);
        if valid && marks.len() < MAX_MARKS && !marks.contains_key(&name) {
            marks.insert(name, at);
        }
    }
    let mut object = Map::new();
    object.insert("id".into(), json!(valid_attempt(&record.id).then_some(record.id)));
    if let Some(salt) = context.salt {
        let key = |kind: &str, value: Option<&str>| value.filter(|value| !value.is_empty()).map(|value| salted_key(salt, kind, value));
        object.insert("threadKey".into(), json!(key("thread", record.thread_id.as_deref())));
        let project = context.project_path.map(|path| path.trim_end_matches(['/', '\\']));
        object.insert("projectKey".into(), json!(key("project", project)));
    }
    object.insert("provider".into(), identifier(record.provider));
    object.insert("model".into(), identifier(record.model));
    object.insert("effort".into(), identifier(record.effort));
    object.insert("permission".into(), identifier(record.permission));
    object.insert("newThread".into(), json!(record.new_thread));
    object.insert("turnIndex".into(), json!(record.turn_index));
    object.insert("sendSource".into(), one_of(record.send_source, &["composer", "programmatic"]));
    object.insert(
        "outcome".into(),
        one_of(record.outcome, &["idle", "starting", "running", "completed", "interrupted", "error", "failed", "timeout", "unknown"]),
    );
    if let Some(code) = record.error_code {
        object.insert("errorCode".into(), json!(if snake(&code) { code } else { "other".to_owned() }));
    }
    let mut details = Map::new();
    if let Some(subagents) = record.details.subagents {
        details.insert("subagents".into(), identifier(Some(subagents)));
    }
    if let Some(automatic) = record.details.automatic {
        details.insert("automatic".into(), json!(automatic));
    }
    object.insert("details".into(), Value::Object(details));
    // Native details sit at the top level, under names the fixed fields above
    // do not use.
    for (key, value) in native_details {
        if key.len() <= 48 && key.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_') && !object.contains_key(&key) {
            if let Some(value) = native_detail(value) {
                object.insert(key, value);
            }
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
