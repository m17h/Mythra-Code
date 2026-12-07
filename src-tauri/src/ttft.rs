//! Time-to-first-token diagnostics. Each turn's native milestones are kept in
//! memory, keyed by thread, until the renderer finishes the turn's record and
//! asks for it to be written. One JSON line per turn is appended to
//! `<app data>/diagnostics/first-token.jsonl`, rotated at a fixed size.
//!
//! Every timestamp is wall-clock epoch milliseconds, the same clock the
//! renderer reads with `Date.now()`, so native and renderer marks compare
//! directly. Recording a mark is one short mutex hold and a map insert.

use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::{Mutex, OnceLock, PoisonError},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

const FILE_NAME: &str = "first-token.jsonl";
const ROTATED_NAME: &str = "first-token.1.jsonl";
/// The live file is rotated to `.1` once it passes this size; the older
/// rotation is replaced, so the two files together stay under ~4 MiB.
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// Native marks for a turn whose renderer record never arrives (a child
/// thread, a crashed renderer) are dropped after this long.
const ENTRY_TTL: Duration = Duration::from_secs(30 * 60);
const MAX_ENTRIES: usize = 64;

struct Entry {
    began: Instant,
    marks: Map<String, Value>,
    details: Map<String, Value>,
}

fn entries() -> &'static Mutex<HashMap<String, Entry>> {
    static ENTRIES: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    ENTRIES.get_or_init(|| Mutex::new(HashMap::new()))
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

/// Starts a fresh native record for `thread_id`, replacing any earlier one,
/// and records `native_received`.
pub(crate) fn begin(thread_id: &str, provider: &str) {
    let at = now_ms();
    let mut entries = entries().lock().unwrap_or_else(PoisonError::into_inner);
    entries.retain(|_, entry| entry.began.elapsed() < ENTRY_TTL);
    if entries.len() >= MAX_ENTRIES {
        if let Some(oldest) = entries.iter().min_by_key(|(_, entry)| entry.began).map(|(key, _)| key.clone()) {
            entries.remove(&oldest);
        }
    }
    let mut marks = Map::new();
    marks.insert("native_received".into(), rounded(at));
    let mut details = Map::new();
    details.insert("nativeProvider".into(), json!(provider));
    entries.insert(thread_id.to_owned(), Entry { began: Instant::now(), marks, details });
}

/// Records `name` once for the thread's current record. Later calls, and
/// calls for a thread without a record, are ignored.
pub(crate) fn mark(thread_id: &str, name: &str) {
    let at = now_ms();
    let mut entries = entries().lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(entry) = entries.get_mut(thread_id) {
        entry.marks.entry(name.to_owned()).or_insert_with(|| rounded(at));
    }
}

/// Like `mark`, but only once `after` has been recorded for this record.
pub(crate) fn mark_after(thread_id: &str, name: &str, after: &str) {
    let at = now_ms();
    let mut entries = entries().lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(entry) = entries.get_mut(thread_id) {
        if entry.marks.contains_key(after) {
            entry.marks.entry(name.to_owned()).or_insert_with(|| rounded(at));
        }
    }
}

/// Attaches a native detail (for example whether language tools were cached).
pub(crate) fn detail(thread_id: &str, key: &str, value: Value) {
    let mut entries = entries().lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(entry) = entries.get_mut(thread_id) {
        entry.details.insert(key.to_owned(), value);
    }
}

fn diagnostics_dir(app: &AppHandle) -> Option<PathBuf> {
    crate::release_qa::app_data_dir(app)
        .or_else(|_| app.path().app_data_dir())
        .ok()
        .map(|data| data.join("diagnostics"))
}


fn append_line(app: &AppHandle, line: &str) -> Result<(), String> {
    let directory = diagnostics_dir(app).ok_or("The app data folder is unavailable.")?;
    let _write = write_lock().lock().unwrap_or_else(PoisonError::into_inner);
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let path = directory.join(FILE_NAME);
    if fs::metadata(&path).map(|meta| meta.len() >= MAX_FILE_BYTES).unwrap_or(false) {
        let _ = fs::rename(&path, directory.join(ROTATED_NAME));
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| error.to_string())?;
    file.write_all(format!("{line}\n").as_bytes())
        .map_err(|error| error.to_string())
}

fn build_label() -> String {
    let sha = option_env!("MYTHRA_GIT_SHA").unwrap_or("unknown");
    match option_env!("MYTHRA_BUILD_LABEL").filter(|label| !label.is_empty()) {
        Some(label) => format!("{label}@{sha}"),
        None => sha.to_owned(),
    }
}

/// Completes a renderer turn record with the thread's native marks and
/// appends it as one JSON line. The renderer owns the record's shape; native
/// marks never replace a renderer mark of the same name.
#[tauri::command]
pub(crate) async fn ttft_record(app: AppHandle, thread_id: Option<String>, mut record: Value) -> Result<(), String> {
    let native = thread_id
        .as_deref()
        .and_then(|thread| entries().lock().unwrap_or_else(PoisonError::into_inner).remove(thread));
    let Some(object) = record.as_object_mut() else {
        return Err("A first-token record must be an object.".into());
    };
    if let Some(native) = native {
        let marks = object.entry("marks").or_insert_with(|| json!({}));
        if let Some(marks) = marks.as_object_mut() {
            for (name, at) in native.marks {
                marks.entry(name).or_insert(at);
            }
        }
        for (key, value) in native.details {
            object.entry(key).or_insert(value);
        }
    }
    // For reading by eye: [mark, ms after `send`] pairs in time order.
    if let Some(marks) = object.get("marks").and_then(Value::as_object) {
        if let Some(send) = marks.get("send").and_then(Value::as_f64) {
            let mut ordered: Vec<(&String, f64)> = marks
                .iter()
                .filter_map(|(name, at)| at.as_f64().map(|at| (name, at)))
                .collect();
            ordered.sort_by(|a, b| a.1.total_cmp(&b.1));
            let since: Vec<Value> = ordered
                .into_iter()
                .map(|(name, at)| json!([name, (at - send).round() as i64]))
                .collect();
            object.insert("sinceSendMs".into(), Value::Array(since));
        }
    }
    object.insert("build".into(), json!(build_label()));
    object.insert("appVersion".into(), json!(app.package_info().version.to_string()));
    object.insert("appIdentifier".into(), json!(app.config().identifier));
    object.insert("writtenAt".into(), rounded(now_ms()));
    let line = serde_json::to_string(&record).map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || append_line(&app, &line))
        .await
        .map_err(|error| error.to_string())?
}
