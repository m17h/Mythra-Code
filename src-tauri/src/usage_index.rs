//! All-time token usage index built from the transcripts other coding tools
//! leave on this device: Claude Code (`~/.claude/projects/**/*.jsonl`), Codex
//! (`~/.codex/{sessions,archived_sessions}/**/rollout-*`) and the private
//! Codex home Mythra Code runs its own Codex turns in.
//!
//! One row per deduplicated API response lives in `usage-index.sqlite3` in
//! the app data directory, together with a per-file cursor so rescans only
//! read what changed. Rows are keyed by content, never by file, so a file
//! that is moved, compressed, copied into a resumed transcript or rewritten
//! cannot be counted twice, and rows stay after their transcript is deleted.
//! Nothing is deleted unless a successful re-read of the same, intact file
//! shows it can be re-derived (see `run_scan`).
//!
//! Dedupe rules:
//! - Claude: one response is streamed as several lines that share
//!   `message.id` + `requestId` with partial usage. Key = both ids; each
//!   token channel keeps its maximum and the earliest timestamp wins. The
//!   cache-write total and its explicit 5m/1h split are merged separately and
//!   only the unresolved remainder counts as 5m, once. The same key in another
//!   transcript (resume, fork) merges into the same row.
//! - Codex: one row per `token_count` event using `last_token_usage`. Key =
//!   originating session + counter epoch + cumulative `total_token_usage` +
//!   `last_token_usage`. Repeated identical events (rate-limit refreshes) and
//!   copies of the same rollout in another file collapse to one row; a counter
//!   reset (resume) starts a new epoch so a repeated tuple is still counted.
//!   A forked rollout (`session_meta.forked_from_id`) replays its parent's
//!   history before its own first turn: those events keep the parent's
//!   identity (whichever file is read first, and even if the parent is gone)
//!   and the parent's own copy wins the timestamp. Model and tier carry
//!   forward from the latest `turn_context` / `thread_settings_applied`.

use std::borrow::Cow;
use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::env;
use std::ffi::OsString;
use std::fmt;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use memchr::memmem;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::de::{self, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

/// 1: first layout. 2: counter epochs and fork identities in Codex keys,
/// raw Claude cache-write totals, file identity and tail fingerprints,
/// non-destructive rebuild passes. v1 files are migrated in place.
const SCHEMA_VERSION: i64 = 2;
/// `PRAGMA application_id` marking the file as a Mythra usage index ("MYIX").
const APPLICATION_ID: i64 = 0x4D59_4958;
/// `records.pass` of rows carried over from a v1 index (old Codex keys).
const LEGACY_PASS: i64 = -1;
const DB_FILE: &str = "usage-index.sqlite3";
const PROGRESS_EVENT: &str = "usage-index-progress";
const BUCKET_15_MIN_MS: i64 = 900_000;
const BUCKET_HOUR_MS: i64 = 3_600_000;
/// Bytes at the start of a plain transcript fingerprinted to notice rewrites.
const HEAD_BYTES: u64 = 4096;
/// Bytes just before the cursor fingerprinted to notice same-size rewrites.
const TAIL_BYTES: u64 = 4096;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(200);
const COMMIT_INTERVAL: Duration = Duration::from_millis(750);
const COMMIT_RECORDS: usize = 20_000;

// ---------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageIndexSource {
    id: &'static str,
    path: String,
    files: u64,
    present: bool,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageIndexStatus {
    state: &'static str,
    files_done: u64,
    files_total: u64,
    last_scan_at: Option<i64>,
    earliest_at: Option<i64>,
    latest_at: Option<i64>,
    records: u64,
    skipped_files: u64,
    sources: Vec<UsageIndexSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UsageIndexProgress {
    state: &'static str,
    files_done: u64,
    files_total: u64,
    records_added: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageIndexRow {
    hour: i64,
    provider: String,
    model: String,
    client: String,
    tier: String,
    uncached_input: i64,
    cache_read: i64,
    cache_write5m: i64,
    cache_write1h: i64,
    output: i64,
    reasoning_output: i64,
    requests: i64,
    sessions: i64,
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum SourceKind {
    Claude,
    Codex,
    MythraCodex,
}

impl SourceKind {
    fn id(self) -> &'static str {
        match self {
            SourceKind::Claude => "claude",
            SourceKind::Codex => "codex",
            SourceKind::MythraCodex => "mythra-codex",
        }
    }
}

#[derive(Clone, Debug)]
struct SourceSpec {
    kind: SourceKind,
    /// Shown in the status (`~/.claude/projects`, `~/.codex`, `<app data>/codex-home`).
    display: PathBuf,
    roots: Vec<PathBuf>,
}

fn env_directory(value: Option<OsString>, fallback: Option<PathBuf>) -> Option<PathBuf> {
    match value.filter(|value| !value.is_empty()) {
        Some(value) => {
            let path = PathBuf::from(value);
            if path.is_absolute() {
                Some(path)
            } else {
                env::current_dir().ok().map(|dir| dir.join(path))
            }
        }
        None => fallback,
    }
}

fn source_specs(
    home: Option<&Path>,
    app_data: Option<&Path>,
    claude_config_dir: Option<OsString>,
    codex_home: Option<OsString>,
) -> Vec<SourceSpec> {
    let mut sources = Vec::new();
    if let Some(claude) = env_directory(claude_config_dir, home.map(|home| home.join(".claude"))) {
        let projects = claude.join("projects");
        sources.push(SourceSpec {
            kind: SourceKind::Claude,
            display: projects.clone(),
            roots: vec![projects],
        });
    }
    // Mythra's own Codex home is listed before the user's so a path that is
    // both (CODEX_HOME pointed at it) is attributed to Mythra.
    if let Some(app_data) = app_data {
        let home = app_data.join("codex-home");
        sources.push(SourceSpec {
            kind: SourceKind::MythraCodex,
            display: home.clone(),
            roots: vec![home.join("sessions"), home.join("archived_sessions")],
        });
    }
    if let Some(codex) = env_directory(codex_home, home.map(|home| home.join(".codex"))) {
        sources.push(SourceSpec {
            kind: SourceKind::Codex,
            display: codex.clone(),
            roots: vec![codex.join("sessions"), codex.join("archived_sessions")],
        });
    }
    sources
}

fn resolve_sources(app: &AppHandle) -> Vec<SourceSpec> {
    let home = crate::release_qa::home_dir(app).ok();
    let app_data = crate::release_qa::app_data_dir(app).ok();
    source_specs(
        home.as_deref(),
        app_data.as_deref(),
        env::var_os("CLAUDE_CONFIG_DIR"),
        env::var_os("CODEX_HOME"),
    )
}

fn db_path(app: &AppHandle) -> Result<PathBuf, String> {
    crate::release_qa::app_data_dir(app)
        .map(|dir| dir.join(DB_FILE))
        .map_err(|error| format!("Could not resolve the app data directory: {error}"))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Encoding {
    Plain,
    Zstd,
    /// A rollout in a compression format this build cannot read.
    Unsupported,
}

#[derive(Debug)]
struct Discovered {
    path: PathBuf,
    kind: SourceKind,
    encoding: Encoding,
    size: u64,
    mtime: i64,
    /// File identity from the directory walk; 0 where it needs an open handle.
    ident: i64,
}

fn classify(kind: SourceKind, name: &str) -> Option<Encoding> {
    match kind {
        SourceKind::Claude => name.ends_with(".jsonl").then_some(Encoding::Plain),
        SourceKind::Codex | SourceKind::MythraCodex => {
            if !name.starts_with("rollout-") {
                None
            } else if name.ends_with(".jsonl") {
                Some(Encoding::Plain)
            } else if name.ends_with(".jsonl.zst") {
                Some(Encoding::Zstd)
            } else if name.contains(".jsonl.") {
                Some(Encoding::Unsupported)
            } else {
                None
            }
        }
    }
}

/// Modification time at the filesystem's full resolution, in nanoseconds.
fn mtime_ns(metadata: &fs::Metadata) -> i64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

fn mix_identity(volume: u64, index: u64) -> i64 {
    let key = record_key(&[&volume.to_le_bytes(), &index.to_le_bytes()]);
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&key[..8]);
    match i64::from_le_bytes(bytes) {
        0 => 1,
        value => value,
    }
}

/// Device + inode where metadata carries them (Unix); 0 = unknown.
#[cfg(unix)]
fn metadata_identity(metadata: &fs::Metadata) -> i64 {
    use std::os::unix::fs::MetadataExt;
    mix_identity(metadata.dev(), metadata.ino())
}

#[cfg(not(unix))]
fn metadata_identity(_metadata: &fs::Metadata) -> i64 {
    0
}

/// Volume serial + file index of an open file (Windows).
#[cfg(windows)]
fn handle_identity(file: &File, _metadata: &fs::Metadata) -> i64 {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    // SAFETY: the handle is valid for the lifetime of `file` and `info` is a
    // plain-data out parameter.
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) };
    if ok == 0 {
        return 0;
    }
    mix_identity(
        u64::from(info.dwVolumeSerialNumber),
        (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
    )
}

#[cfg(not(windows))]
fn handle_identity(_file: &File, metadata: &fs::Metadata) -> i64 {
    metadata_identity(metadata)
}

fn same_identity(a: i64, b: i64) -> bool {
    a == 0 || b == 0 || a == b
}

fn discover(sources: &[SourceSpec], cancel: &AtomicBool) -> Vec<Discovered> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    for source in sources {
        for root in &source.roots {
            let mut stack = vec![root.clone()];
            while let Some(dir) = stack.pop() {
                if cancel.load(Ordering::Relaxed) {
                    return found;
                }
                let Ok(entries) = fs::read_dir(&dir) else {
                    continue;
                };
                for entry in entries.flatten() {
                    // DirEntry::file_type does not follow symlinks, so a
                    // linked directory cannot loop the walk.
                    let Ok(file_type) = entry.file_type() else {
                        continue;
                    };
                    let path = entry.path();
                    if file_type.is_dir() {
                        stack.push(path);
                        continue;
                    }
                    if !file_type.is_file() {
                        continue;
                    }
                    let name = entry.file_name();
                    let Some(encoding) = name.to_str().and_then(|name| classify(source.kind, name))
                    else {
                        continue;
                    };
                    let Ok(metadata) = entry.metadata() else {
                        continue;
                    };
                    if !seen.insert(path.clone()) {
                        continue;
                    }
                    found.push(Discovered {
                        path,
                        kind: source.kind,
                        encoding,
                        size: metadata.len(),
                        mtime: mtime_ns(&metadata),
                        ident: metadata_identity(&metadata),
                    });
                }
            }
        }
    }
    found
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
struct Record {
    key: [u8; 16],
    ts: i64,
    provider: String,
    model: String,
    client: String,
    tier: String,
    session: String,
    uncached: i64,
    cache_read: i64,
    /// Explicit 5m / 1h cache-write split as reported (0 when absent).
    cache_write_5m: i64,
    cache_write_1h: i64,
    /// Raw cache-write total. Whatever the explicit split does not account
    /// for counts as 5m writes (see `query_rows`).
    cache_write_total: i64,
    output: i64,
    reasoning: i64,
    /// Claude rows merge per-channel maxima on conflict; Codex rows are exact.
    merge: bool,
    /// A Codex event replayed from the parent at the start of a fork.
    inherited: bool,
    /// Keys the same event had in a v1 index, removed while migrating.
    legacy: Vec<[u8; 16]>,
}

fn record_key(parts: &[&[u8]]) -> [u8; 16] {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update((part.len() as u64).to_le_bytes());
        hasher.update(part);
    }
    let digest = hasher.finalize();
    let mut key = [0u8; 16];
    key.copy_from_slice(&digest[..16]);
    key
}

/// Parses RFC 3339 timestamps such as `2026-12-06T21:12:36.888Z` to epoch ms.
fn parse_timestamp_ms(value: &str) -> Option<i64> {
    let bytes = value.as_bytes();
    let digits = |range: std::ops::Range<usize>| -> Option<i64> {
        let slice = bytes.get(range)?;
        let mut out = 0i64;
        for byte in slice {
            if !byte.is_ascii_digit() {
                return None;
            }
            out = out * 10 + i64::from(byte - b'0');
        }
        Some(out)
    };
    if bytes.len() < 19
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }
    if bytes[10] != b'T' && bytes[10] != b't' && bytes[10] != b' ' {
        return None;
    }
    let (year, month, day) = (digits(0..4)?, digits(5..7)?, digits(8..10)?);
    let (hour, minute, second) = (digits(11..13)?, digits(14..16)?, digits(17..19)?);
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    let mut index = 19;
    let mut millis = 0i64;
    if bytes.get(index) == Some(&b'.') {
        index += 1;
        let start = index;
        while index < bytes.len() && bytes[index].is_ascii_digit() {
            if index - start < 3 {
                millis = millis * 10 + i64::from(bytes[index] - b'0');
            }
            index += 1;
        }
        let taken = (index - start).min(3);
        if taken == 0 {
            return None;
        }
        for _ in taken..3 {
            millis *= 10;
        }
    }
    let offset_minutes = match bytes.get(index) {
        None | Some(b'Z') | Some(b'z') => 0,
        Some(sign @ (b'+' | b'-')) => {
            let hours = digits(index + 1..index + 3)?;
            let minutes = match bytes.get(index + 3) {
                Some(b':') => digits(index + 4..index + 6)?,
                _ => digits(index + 3..index + 5).unwrap_or(0),
            };
            let total = hours * 60 + minutes;
            if *sign == b'-' {
                -total
            } else {
                total
            }
        }
        _ => return None,
    };
    // Days from civil (Howard Hinnant), proleptic Gregorian.
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let seconds = days * 86_400 + hour * 3600 + minute * 60 + second - offset_minutes * 60;
    Some(seconds * 1000 + millis)
}

/// A string field that tolerates any JSON type (non-strings read as `None`),
/// so an unexpected shape in one field never drops a whole usage line.
#[derive(Debug, Default)]
struct LenientStr<'a>(Option<Cow<'a, str>>);

impl<'de: 'a, 'a> Deserialize<'de> for LenientStr<'a> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V<'a>(std::marker::PhantomData<&'a ()>);
        impl<'de: 'a, 'a> Visitor<'de> for V<'a> {
            type Value = LenientStr<'a>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_borrowed_str<E: de::Error>(self, value: &'de str) -> Result<Self::Value, E> {
                Ok(LenientStr(Some(Cow::Borrowed(value))))
            }
            fn visit_str<E: de::Error>(self, value: &str) -> Result<Self::Value, E> {
                Ok(LenientStr(Some(Cow::Owned(value.to_owned()))))
            }
            fn visit_string<E: de::Error>(self, value: String) -> Result<Self::Value, E> {
                Ok(LenientStr(Some(Cow::Owned(value))))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(LenientStr(None))
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(LenientStr(None))
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(LenientStr(None))
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(LenientStr(None))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LenientStr(None))
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LenientStr(None))
            }
            fn visit_some<D: Deserializer<'de>>(
                self,
                deserializer: D,
            ) -> Result<Self::Value, D::Error> {
                LenientStr::deserialize(deserializer)
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(LenientStr(None))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(LenientStr(None))
            }
        }
        deserializer.deserialize_any(V(std::marker::PhantomData))
    }
}

impl LenientStr<'_> {
    fn get(&self) -> Option<&str> {
        self.0.as_deref().filter(|value| !value.is_empty())
    }
}

/// A token count that tolerates floats, strings of digits, null and garbage.
#[derive(Debug, Default, Clone, Copy)]
struct Count(i64);

impl<'de> Deserialize<'de> for Count {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = LenientNumber::deserialize(deserializer)?;
        Ok(Count(value.0.max(0)))
    }
}

struct LenientNumber(i64);

impl<'de> Deserialize<'de> for LenientNumber {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = LenientNumber;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a number")
            }
            fn visit_u64<E: de::Error>(self, value: u64) -> Result<Self::Value, E> {
                Ok(LenientNumber(value.min(i64::MAX as u64) as i64))
            }
            fn visit_i64<E: de::Error>(self, value: i64) -> Result<Self::Value, E> {
                Ok(LenientNumber(value))
            }
            fn visit_f64<E: de::Error>(self, value: f64) -> Result<Self::Value, E> {
                Ok(LenientNumber(if value.is_finite() {
                    value as i64
                } else {
                    0
                }))
            }
            fn visit_str<E: de::Error>(self, value: &str) -> Result<Self::Value, E> {
                Ok(LenientNumber(value.trim().parse().unwrap_or(0)))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(LenientNumber(0))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LenientNumber(0))
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LenientNumber(0))
            }
            fn visit_some<D: Deserializer<'de>>(
                self,
                deserializer: D,
            ) -> Result<Self::Value, D::Error> {
                LenientNumber::deserialize(deserializer)
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(LenientNumber(0))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(LenientNumber(0))
            }
        }
        deserializer.deserialize_any(V)
    }
}

// --- Claude ---------------------------------------------------------------

#[derive(Deserialize)]
struct ClaudeLine<'a> {
    #[serde(rename = "type", borrow, default)]
    kind: LenientStr<'a>,
    #[serde(borrow, default)]
    timestamp: LenientStr<'a>,
    #[serde(rename = "requestId", borrow, default)]
    request_id: LenientStr<'a>,
    #[serde(rename = "sessionId", borrow, default)]
    session_id: LenientStr<'a>,
    #[serde(borrow, default)]
    entrypoint: LenientStr<'a>,
    #[serde(borrow, default)]
    message: Option<ClaudeMessage<'a>>,
}

#[derive(Deserialize)]
struct ClaudeMessage<'a> {
    #[serde(borrow, default)]
    id: LenientStr<'a>,
    #[serde(borrow, default)]
    model: LenientStr<'a>,
    #[serde(borrow, default)]
    usage: Option<ClaudeUsage<'a>>,
}

#[derive(Deserialize)]
struct ClaudeUsage<'a> {
    #[serde(default)]
    input_tokens: Count,
    #[serde(default)]
    cache_creation_input_tokens: Count,
    #[serde(default)]
    cache_read_input_tokens: Count,
    #[serde(default)]
    output_tokens: Count,
    #[serde(default)]
    cache_creation: Option<ClaudeCacheCreation>,
    #[serde(borrow, default)]
    service_tier: LenientStr<'a>,
    #[serde(borrow, default)]
    speed: LenientStr<'a>,
}

#[derive(Deserialize)]
struct ClaudeCacheCreation {
    #[serde(default)]
    ephemeral_5m_input_tokens: Option<Count>,
    #[serde(default)]
    ephemeral_1h_input_tokens: Option<Count>,
}

/// Turns one Claude transcript line into a usage record, or `None`.
fn claude_record(line: &[u8], session_fallback: &str) -> Option<Record> {
    let parsed: ClaudeLine = serde_json::from_slice(line).ok()?;
    if parsed.kind.get() != Some("assistant") {
        return None;
    }
    let message = parsed.message?;
    let usage = message.usage?;
    let model = message.model.get().unwrap_or("");
    if model == "<synthetic>" {
        return None;
    }
    let message_id = message.id.get()?;
    let request_id = parsed.request_id.get().unwrap_or("");
    let ts = parsed.timestamp.get().and_then(parse_timestamp_ms)?;
    // Keep the raw total and the explicit split apart: streamed copies of one
    // response may carry only the total or only the split, and merging the
    // derived 5m figure per channel would count the same writes twice.
    let (write_5m, write_1h) = usage
        .cache_creation
        .as_ref()
        .map(|split| {
            (
                split.ephemeral_5m_input_tokens.unwrap_or_default().0,
                split.ephemeral_1h_input_tokens.unwrap_or_default().0,
            )
        })
        .unwrap_or((0, 0));
    let tier = if usage.speed.get() == Some("fast") {
        "fast"
    } else {
        usage.service_tier.get().or(usage.speed.get()).unwrap_or("")
    };
    Some(Record {
        key: record_key(&[b"claude", message_id.as_bytes(), request_id.as_bytes()]),
        ts,
        provider: "claude".into(),
        model: model.to_owned(),
        client: parsed.entrypoint.get().unwrap_or("").to_owned(),
        tier: tier.to_ascii_lowercase(),
        session: parsed
            .session_id
            .get()
            .unwrap_or(session_fallback)
            .to_owned(),
        uncached: usage.input_tokens.0,
        cache_read: usage.cache_read_input_tokens.0,
        cache_write_5m: write_5m,
        cache_write_1h: write_1h,
        cache_write_total: usage.cache_creation_input_tokens.0,
        output: usage.output_tokens.0,
        reasoning: 0,
        merge: true,
        inherited: false,
        legacy: Vec::new(),
    })
}

/// Cache writes billed at the 5-minute rate: the explicit 5m figure plus
/// whatever part of the total the explicit split leaves unresolved.
#[cfg(test)]
fn resolved_write_5m(record: &Record) -> i64 {
    record.cache_write_5m
        + (record.cache_write_total - record.cache_write_5m - record.cache_write_1h).max(0)
}

// --- Codex ----------------------------------------------------------------

#[derive(Deserialize)]
struct CodexLine<'a> {
    #[serde(rename = "type", borrow, default)]
    kind: LenientStr<'a>,
    #[serde(borrow, default)]
    timestamp: LenientStr<'a>,
    #[serde(borrow, default)]
    payload: Option<CodexPayload<'a>>,
}

#[derive(Deserialize)]
struct CodexPayload<'a> {
    #[serde(rename = "type", borrow, default)]
    kind: LenientStr<'a>,
    // session_meta
    #[serde(borrow, default)]
    id: LenientStr<'a>,
    #[serde(borrow, default)]
    originator: LenientStr<'a>,
    #[serde(borrow, default)]
    model_provider: LenientStr<'a>,
    #[serde(borrow, default)]
    forked_from_id: LenientStr<'a>,
    // turn_context / task_started
    #[serde(borrow, default)]
    turn_id: LenientStr<'a>,
    #[serde(borrow, default)]
    model: LenientStr<'a>,
    #[serde(borrow, default)]
    service_tier: LenientStr<'a>,
    // event_msg / thread_settings_applied
    #[serde(borrow, default)]
    thread_settings: Option<CodexThreadSettings<'a>>,
    // event_msg / token_count
    #[serde(default)]
    info: Option<CodexTokenInfo>,
}

#[derive(Deserialize)]
struct CodexThreadSettings<'a> {
    #[serde(borrow, default)]
    model: LenientStr<'a>,
    #[serde(borrow, default)]
    model_provider_id: LenientStr<'a>,
    #[serde(borrow, default)]
    service_tier: LenientStr<'a>,
}

#[derive(Deserialize)]
struct CodexTokenInfo {
    #[serde(default)]
    total_token_usage: Option<CodexUsage>,
    #[serde(default)]
    last_token_usage: Option<CodexUsage>,
}

fn lenient_count<'de, D: Deserializer<'de>>(deserializer: D) -> Result<i64, D::Error> {
    Ok(LenientNumber::deserialize(deserializer)?.0.max(0))
}

#[derive(Deserialize, Clone, Copy, Default, Debug, PartialEq, Eq, Serialize)]
struct CodexUsage {
    #[serde(default, deserialize_with = "lenient_count")]
    input_tokens: i64,
    #[serde(default, deserialize_with = "lenient_count")]
    cached_input_tokens: i64,
    #[serde(default, deserialize_with = "lenient_count")]
    cache_write_input_tokens: i64,
    #[serde(default, deserialize_with = "lenient_count")]
    output_tokens: i64,
    #[serde(default, deserialize_with = "lenient_count")]
    reasoning_output_tokens: i64,
    #[serde(default, deserialize_with = "lenient_count")]
    total_tokens: i64,
}

impl CodexUsage {
    fn fields(&self) -> [i64; 6] {
        [
            self.input_tokens,
            self.cached_input_tokens,
            self.cache_write_input_tokens,
            self.output_tokens,
            self.reasoning_output_tokens,
            self.total_tokens,
        ]
    }

    fn minus(&self, other: &CodexUsage) -> CodexUsage {
        CodexUsage {
            input_tokens: (self.input_tokens - other.input_tokens).max(0),
            cached_input_tokens: (self.cached_input_tokens - other.cached_input_tokens).max(0),
            cache_write_input_tokens: (self.cache_write_input_tokens
                - other.cache_write_input_tokens)
                .max(0),
            output_tokens: (self.output_tokens - other.output_tokens).max(0),
            reasoning_output_tokens: (self.reasoning_output_tokens - other.reasoning_output_tokens)
                .max(0),
            total_tokens: (self.total_tokens - other.total_tokens).max(0),
        }
    }

    fn is_empty(&self) -> bool {
        self.fields().iter().all(|value| *value == 0)
    }
}

/// Carried across lines and, for appended plain rollouts, across scans.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CodexState {
    #[serde(default)]
    session: String,
    #[serde(default)]
    provider: String,
    #[serde(default)]
    client: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    tier: String,
    #[serde(default)]
    meta_seen: bool,
    #[serde(default)]
    last_total: Option<CodexUsage>,
    /// Counter epoch: bumped whenever the cumulative total goes down (a
    /// resumed session restarts its counters).
    #[serde(default)]
    epoch: u32,
    /// `forked_from_id` of this rollout's own `session_meta`.
    #[serde(default)]
    forked_from: String,
    /// Still inside the history a fork replays from its parent.
    #[serde(default)]
    replaying: bool,
    /// Session that produced the events currently being replayed.
    #[serde(default)]
    origin: String,
    /// Ancestor sessions seen in replayed metas, with their UUIDv7 time.
    #[serde(default)]
    lineage: Vec<(i64, String)>,
}

/// Creation time (Unix ms) of a UUIDv7 such as a Codex session or turn id.
fn uuid_v7_ms(id: &str) -> Option<i64> {
    let bytes = id.as_bytes();
    if bytes.len() != 36 || bytes[8] != b'-' || bytes[13] != b'-' || bytes[14] != b'7' {
        return None;
    }
    let hex = format!("{}{}", id.get(..8)?, id.get(9..13)?);
    i64::from_str_radix(&hex, 16).ok()
}

impl CodexState {
    fn note_ancestor(&mut self, id: &str) {
        if id.is_empty() || id == self.session || self.lineage.len() >= 32 {
            return;
        }
        if let Some(ms) = uuid_v7_ms(id) {
            if !self.lineage.iter().any(|(_, known)| known == id) {
                self.lineage.push((ms, id.to_owned()));
            }
        }
    }

    /// A turn starts (`task_started` / `turn_context`). Turn ids are UUIDv7:
    /// the first turn created after this rollout's own id is its own work;
    /// every turn before it was replayed from an ancestor.
    fn enter_turn(&mut self, turn: &str) {
        if !self.replaying {
            return;
        }
        let Some(turn_ms) = uuid_v7_ms(turn) else {
            // Synthetic ids inside a replay do not end it.
            return;
        };
        match uuid_v7_ms(&self.session) {
            Some(own) if turn_ms >= own => {
                self.replaying = false;
                self.origin.clear();
            }
            _ => {
                // The newest ancestor that already existed when the turn began.
                if let Some((_, id)) = self
                    .lineage
                    .iter()
                    .filter(|(ms, _)| *ms <= turn_ms)
                    .max_by_key(|(ms, _)| *ms)
                {
                    self.origin = id.clone();
                }
            }
        }
    }

    /// Session whose request this event is.
    fn identity(&self) -> &str {
        if self.replaying && !self.origin.is_empty() {
            &self.origin
        } else {
            &self.session
        }
    }
}

fn codex_tier(value: &str) -> String {
    match value.to_ascii_lowercase().as_str() {
        // Codex writes "default" for the normal tier.
        "default" | "auto" => "standard".into(),
        other => other.into(),
    }
}

/// The rollout id from `rollout-<timestamp>-<uuid>.jsonl[.zst]`.
fn rollout_id_from_name(path: &Path) -> String {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    let stem = name.split(".jsonl").next().unwrap_or(name);
    if stem.len() >= 36 && stem.is_char_boundary(stem.len() - 36) {
        stem[stem.len() - 36..].to_owned()
    } else {
        stem.to_owned()
    }
}

fn codex_key(tag: &[u8], session: &str, epoch: Option<u32>, total: &str, last: &str) -> [u8; 16] {
    match epoch {
        Some(epoch) => record_key(&[
            tag,
            session.as_bytes(),
            &epoch.to_le_bytes(),
            total.as_bytes(),
            last.as_bytes(),
        ]),
        None => record_key(&[tag, session.as_bytes(), total.as_bytes(), last.as_bytes()]),
    }
}

fn codex_line(line: &[u8], state: &mut CodexState, mythra: bool, legacy: bool) -> Option<Record> {
    let parsed: CodexLine = serde_json::from_slice(line).ok()?;
    let payload = parsed.payload?;
    match parsed.kind.get()? {
        "session_meta" => {
            // Forked sub-agent rollouts may repeat the parent's meta after
            // their own; only the first one names this rollout.
            if !state.meta_seen {
                state.meta_seen = true;
                if let Some(id) = payload.id.get() {
                    state.session = id.to_owned();
                }
                if let Some(parent) = payload.forked_from_id.get() {
                    state.forked_from = parent.to_owned();
                    state.note_ancestor(parent);
                    // Without a UUIDv7 id the end of the replay cannot be
                    // found; such rollouts keep their own identity throughout.
                    if uuid_v7_ms(&state.session).is_some() {
                        state.replaying = true;
                        state.origin = parent.to_owned();
                    }
                }
                if let Some(provider) = payload.model_provider.get() {
                    state.provider = provider.to_owned();
                }
                if !mythra {
                    if let Some(originator) = payload.originator.get() {
                        state.client = originator.to_owned();
                    }
                }
            } else {
                if let Some(id) = payload.id.get() {
                    state.note_ancestor(id);
                }
                if let Some(parent) = payload.forked_from_id.get() {
                    state.note_ancestor(parent);
                }
            }
            None
        }
        "turn_context" => {
            if let Some(turn) = payload.turn_id.get() {
                state.enter_turn(turn);
            }
            if let Some(model) = payload.model.get() {
                state.model = model.to_owned();
            }
            if let Some(tier) = payload.service_tier.get() {
                state.tier = codex_tier(tier);
            }
            None
        }
        "event_msg" => match payload.kind.get()? {
            "task_started" => {
                if let Some(turn) = payload.turn_id.get() {
                    state.enter_turn(turn);
                }
                None
            }
            "thread_settings_applied" => {
                let settings = payload.thread_settings?;
                if let Some(model) = settings.model.get() {
                    state.model = model.to_owned();
                }
                if let Some(provider) = settings.model_provider_id.get() {
                    state.provider = provider.to_owned();
                }
                if let Some(tier) = settings.service_tier.get() {
                    state.tier = codex_tier(tier);
                }
                None
            }
            "token_count" => {
                let info = payload.info?;
                let total = info.total_token_usage;
                if total.is_some() && total == state.last_total {
                    // Rate-limit refreshes repeat the previous totals.
                    return None;
                }
                let last = match (info.last_token_usage, total, state.last_total) {
                    (Some(last), _, _) => last,
                    (None, Some(total), Some(previous))
                        if total.total_tokens >= previous.total_tokens =>
                    {
                        total.minus(&previous)
                    }
                    (None, Some(total), _) => total,
                    (None, None, _) => return None,
                };
                if let Some(total) = total {
                    if let Some(previous) = state.last_total {
                        if total.total_tokens < previous.total_tokens {
                            state.epoch = state.epoch.saturating_add(1);
                        }
                    }
                    state.last_total = Some(total);
                }
                if last.is_empty() {
                    return None;
                }
                let ts = parsed.timestamp.get().and_then(parse_timestamp_ms)?;
                let total_text = format!("{:?}", total.unwrap_or_default().fields());
                let last_text = format!("{:?}", last.fields());
                let cached = last.cached_input_tokens.max(0);
                let write = last.cache_write_input_tokens.max(0);
                let identity = state.identity().to_owned();
                let inherited = identity != state.session;
                let legacy_keys = if legacy {
                    // v1 keyed every event by the session of the file it was
                    // read from: this rollout, or the ancestor's own file.
                    let mut keys = vec![codex_key(
                        b"codex",
                        &state.session,
                        None,
                        &total_text,
                        &last_text,
                    )];
                    if inherited {
                        let ancestors = std::iter::once(state.forked_from.as_str())
                            .chain(state.lineage.iter().map(|(_, id)| id.as_str()));
                        for id in ancestors.filter(|id| !id.is_empty()) {
                            let key = codex_key(b"codex", id, None, &total_text, &last_text);
                            if !keys.contains(&key) {
                                keys.push(key);
                            }
                        }
                    }
                    keys
                } else {
                    Vec::new()
                };
                Some(Record {
                    key: codex_key(
                        b"codex2",
                        &identity,
                        Some(state.epoch),
                        &total_text,
                        &last_text,
                    ),
                    ts,
                    provider: if state.provider.is_empty() {
                        "openai".into()
                    } else {
                        state.provider.clone()
                    },
                    model: state.model.clone(),
                    client: state.client.clone(),
                    tier: state.tier.clone(),
                    session: identity,
                    uncached: (last.input_tokens - cached - write).max(0),
                    cache_read: cached,
                    cache_write_5m: write,
                    cache_write_1h: 0,
                    cache_write_total: write,
                    output: last.output_tokens.max(0),
                    reasoning: last.reasoning_output_tokens.max(0),
                    merge: false,
                    inherited,
                    legacy: legacy_keys,
                })
            }
            _ => None,
        },
        _ => None,
    }
}

struct Prefilter {
    claude: memmem::Finder<'static>,
    codex: [memmem::Finder<'static>; 5],
}

fn prefilter() -> &'static Prefilter {
    static FILTER: OnceLock<Prefilter> = OnceLock::new();
    FILTER.get_or_init(|| Prefilter {
        claude: memmem::Finder::new(b"\"usage\""),
        codex: [
            memmem::Finder::new(b"\"token_count\""),
            memmem::Finder::new(b"\"turn_context\""),
            memmem::Finder::new(b"\"session_meta\""),
            memmem::Finder::new(b"\"thread_settings_applied\""),
            memmem::Finder::new(b"\"task_started\""),
        ],
    })
}

/// Line-by-line state for one file.
enum Parser {
    Claude {
        session_fallback: String,
        records: Vec<Record>,
        index: HashMap<[u8; 16], usize>,
    },
    Codex {
        state: CodexState,
        mythra: bool,
        legacy: bool,
        records: Vec<Record>,
    },
}

impl Parser {
    /// `legacy`: also compute the keys a v1 index used, so migration can
    /// retire them.
    fn new(kind: SourceKind, path: &Path, state: Option<&str>, legacy: bool) -> Parser {
        match kind {
            SourceKind::Claude => Parser::Claude {
                session_fallback: path
                    .file_stem()
                    .and_then(|stem| stem.to_str())
                    .unwrap_or("")
                    .to_owned(),
                records: Vec::new(),
                index: HashMap::new(),
            },
            SourceKind::Codex | SourceKind::MythraCodex => {
                let mythra = kind == SourceKind::MythraCodex;
                let mut state = state
                    .and_then(|state| serde_json::from_str::<CodexState>(state).ok())
                    .unwrap_or_default();
                if state.session.is_empty() {
                    state.session = rollout_id_from_name(path);
                }
                if mythra {
                    state.client = "mythra".into();
                } else if state.client.is_empty() {
                    state.client = "codex".into();
                }
                Parser::Codex {
                    state,
                    mythra,
                    legacy,
                    records: Vec::new(),
                }
            }
        }
    }

    /// Decides from a line's first bytes whether it is worth buffering.
    fn wants(&self, head: &[u8]) -> bool {
        match self {
            Parser::Claude { .. } => true,
            // The type tags sit near the start of every rollout line;
            // looking only there skips long tool outputs that quote them.
            Parser::Codex { .. } => prefilter()
                .codex
                .iter()
                .any(|finder| finder.find(head).is_some()),
        }
    }

    fn line(&mut self, line: &[u8]) {
        let filter = prefilter();
        match self {
            Parser::Claude {
                session_fallback,
                records,
                index,
            } => {
                if filter.claude.find(line).is_none() {
                    return;
                }
                let Some(record) = claude_record(line, session_fallback) else {
                    return;
                };
                match index.get(&record.key) {
                    Some(&position) => merge_max(&mut records[position], &record),
                    None => {
                        index.insert(record.key, records.len());
                        records.push(record);
                    }
                }
            }
            Parser::Codex {
                state,
                mythra,
                legacy,
                records,
            } => {
                if let Some(record) = codex_line(line, state, *mythra, *legacy) {
                    records.push(record);
                }
            }
        }
    }

    fn finish(self) -> (Vec<Record>, String) {
        match self {
            Parser::Claude { records, .. } => (records, String::new()),
            Parser::Codex { state, records, .. } => {
                (records, serde_json::to_string(&state).unwrap_or_default())
            }
        }
    }
}

fn merge_max(target: &mut Record, other: &Record) {
    target.ts = target.ts.min(other.ts);
    target.uncached = target.uncached.max(other.uncached);
    target.cache_read = target.cache_read.max(other.cache_read);
    target.cache_write_5m = target.cache_write_5m.max(other.cache_write_5m);
    target.cache_write_1h = target.cache_write_1h.max(other.cache_write_1h);
    target.cache_write_total = target.cache_write_total.max(other.cache_write_total);
    target.output = target.output.max(other.output);
    target.reasoning = target.reasoning.max(other.reasoning);
}

// ---------------------------------------------------------------------------
// Per-file work
// ---------------------------------------------------------------------------

/// What the index knows about one transcript file.
#[derive(Clone, Debug, Default)]
struct Cursor {
    id: i64,
    /// -1 when the file has never been fully indexed (or must be re-read).
    size: i64,
    /// Nanoseconds.
    mtime: i64,
    /// See `handle_identity`; 0 = unknown.
    ident: i64,
    offset: i64,
    head_len: i64,
    head_hash: i64,
    /// Fingerprint of the `tail_len` bytes that end at `offset`.
    tail_len: i64,
    tail_hash: i64,
    state: String,
}

#[derive(Debug)]
struct Job {
    file_id: i64,
    path: PathBuf,
    kind: SourceKind,
    encoding: Encoding,
    size: u64,
    mtime: i64,
    ident: i64,
    /// The stored cursor (after a failed read it still describes the last
    /// successful one).
    previous: Option<Cursor>,
    /// Rebuild pass: read from the start and report whether the re-read
    /// covers everything indexed from this file before.
    reset: bool,
    legacy: bool,
}

#[derive(Debug)]
struct Outcome {
    file_id: i64,
    size: u64,
    mtime: i64,
    ident: i64,
    offset: u64,
    head_len: u64,
    head_hash: i64,
    tail_len: u64,
    tail_hash: i64,
    state: String,
    records: Vec<Record>,
    error: Option<String>,
    /// Read the file again on the next scan even if it has not changed.
    retry: bool,
    /// Reset pass only: the file was re-read in full and still contains
    /// everything indexed from it before, so its older rows that this read
    /// did not produce again can be dropped.
    covered: bool,
    /// The content indexed before is no longer this file's prefix
    /// (truncated, rewritten or replaced): rows derived from it are detached
    /// from the file so no later pass can prune them.
    rewritten: bool,
}

fn hash_range(file: &File, start: u64, len: u64) -> std::io::Result<i64> {
    let mut buffer = vec![0u8; len as usize];
    let mut handle = file;
    handle.seek(SeekFrom::Start(start))?;
    handle.read_exact(&mut buffer)?;
    let digest = Sha256::digest(&buffer);
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&digest[..8]);
    Ok(i64::from_le_bytes(bytes))
}

/// Whether the bytes `cursor` indexed are still, unchanged, the start of the
/// open `file` (`size` / `ident` read from the same handle).
fn prefix_intact(file: &File, cursor: &Cursor, size: u64, ident: i64) -> bool {
    if cursor.offset < 0 || cursor.offset as u64 > size {
        return false;
    }
    if !same_identity(cursor.ident, ident) {
        return false;
    }
    let offset = cursor.offset as u64;
    let matches = |start: u64, len: i64, expected: i64| {
        len <= 0
            || (len as u64 <= offset
                && hash_range(file, start, len as u64).ok() == Some(expected))
    };
    matches(0, cursor.head_len, cursor.head_hash)
        && matches(
            offset.saturating_sub(cursor.tail_len.max(0) as u64),
            cursor.tail_len,
            cursor.tail_hash,
        )
}

/// Marks I/O errors raised by the file itself, as opposed to the
/// decompressor rejecting its contents.
struct TrackedRead<R> {
    inner: R,
    io_failed: Rc<Cell<bool>>,
}

impl<R: Read> Read for TrackedRead<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let result = self.inner.read(buffer);
        if let Err(error) = &result {
            if error.kind() != std::io::ErrorKind::Interrupted {
                self.io_failed.set(true);
            }
        }
        result
    }
}

const CANCELLED: &str = "cancelled";

/// Lines longer than this cannot carry usage (Claude assistant lines are
/// bounded by the output-token limit, Codex token counts are ~1 KB). They are
/// skipped without buffering so huge tool results never inflate memory.
const MAX_LINE_BYTES: usize = 8 << 20;
const LINE_BUFFER_BYTES: usize = 64 * 1024;
/// Rollout lines name their type within this many leading bytes.
const HEAD_WINDOW: usize = 512;

/// Feeds complete lines to the parser. Returns bytes consumed from `reader`.
/// A trailing line without a newline is only taken when `take_tail` is set
/// (finished compressed files) or it is already complete JSON.
fn feed_lines<R: BufRead>(
    reader: &mut R,
    parser: &mut Parser,
    cancel: &AtomicBool,
    take_tail: bool,
) -> Result<u64, String> {
    let mut consumed = 0u64;
    let mut line = Vec::with_capacity(LINE_BUFFER_BYTES);
    let mut count = 0usize;
    loop {
        line.clear();
        let mut read = 0usize;
        // Set once the line is known to be useless (too long, or a Codex line
        // whose head shows it is not a usage or context record).
        let mut skipping = false;
        let mut head_checked = false;
        let mut ended = false;
        loop {
            let available = reader.fill_buf().map_err(|error| error.to_string())?;
            if available.is_empty() {
                break;
            }
            let (take, found) = match memchr::memchr(b'\n', available) {
                Some(position) => (position + 1, true),
                None => (available.len(), false),
            };
            if !skipping {
                line.extend_from_slice(&available[..take]);
                if !head_checked && (found || line.len() >= HEAD_WINDOW) {
                    head_checked = true;
                    skipping = !parser.wants(&line[..line.len().min(HEAD_WINDOW)]);
                }
                if skipping || line.len() > MAX_LINE_BYTES {
                    skipping = true;
                    line.clear();
                }
            }
            reader.consume(take);
            read += take;
            if found {
                ended = true;
                break;
            }
        }
        if read == 0 {
            return Ok(consumed);
        }
        if ended {
            if !skipping {
                parser.line(&line[..line.len() - 1]);
            }
            consumed += read as u64;
        } else {
            let complete = take_tail
                || (!skipping
                    && line.trim_ascii_end().ends_with(b"}")
                    && serde_json::from_slice::<IgnoredAny>(&line).is_ok());
            if complete {
                if !skipping {
                    parser.line(&line);
                }
                consumed += read as u64;
            }
            return Ok(consumed);
        }
        if line.capacity() > 16 * LINE_BUFFER_BYTES {
            line = Vec::with_capacity(LINE_BUFFER_BYTES);
        }
        count += 1;
        if count % 4096 == 0 && cancel.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
    }
}

fn process_job(job: &Job, cancel: &AtomicBool) -> Outcome {
    let mut outcome = Outcome {
        file_id: job.file_id,
        size: job.size,
        mtime: job.mtime,
        ident: job.ident,
        offset: 0,
        head_len: 0,
        head_hash: 0,
        tail_len: 0,
        tail_hash: 0,
        state: String::new(),
        records: Vec::new(),
        error: None,
        // I/O failures (permissions, a file being replaced, a read error) are
        // retried on the next scan; only content the reader rejects is
        // remembered until the file changes.
        retry: true,
        covered: false,
        rewritten: false,
    };
    if job.encoding == Encoding::Unsupported {
        outcome.error = Some("compressed with an unsupported format".into());
        outcome.retry = false;
        return outcome;
    }
    // Every check and the parse itself use this one handle, so a file
    // replaced mid-scan cannot be validated as one file and read as another.
    let file = match File::open(&job.path) {
        Ok(file) => file,
        Err(error) => {
            outcome.error = Some(error.to_string());
            return outcome;
        }
    };
    match file.metadata() {
        Ok(metadata) => {
            outcome.size = metadata.len();
            outcome.mtime = mtime_ns(&metadata);
            outcome.ident = handle_identity(&file, &metadata);
        }
        Err(error) => {
            outcome.error = Some(error.to_string());
            return outcome;
        }
    }
    match job.encoding {
        Encoding::Unsupported => unreachable!(),
        Encoding::Zstd => {
            let io_failed = Rc::new(Cell::new(false));
            let tracked = TrackedRead {
                inner: file,
                io_failed: io_failed.clone(),
            };
            let mut parser = Parser::new(job.kind, &job.path, None, job.legacy);
            let result = zstd::stream::read::Decoder::new(tracked)
                .map_err(|error| error.to_string())
                .and_then(|decoder| {
                    let mut reader = BufReader::with_capacity(256 * 1024, decoder);
                    feed_lines(&mut reader, &mut parser, cancel, true)
                });
            let (records, state) = parser.finish();
            // Partial results are safe to keep: rows are keyed by content.
            outcome.records = records;
            outcome.state = state;
            match result {
                Ok(_) => {
                    outcome.offset = outcome.size;
                    // An archive is rewritten as a whole; the same archive is
                    // the same size, identity and (to the ms, which is all a
                    // v1 cursor kept) modification time.
                    let same = match job.previous.as_ref().filter(|previous| previous.offset > 0) {
                        Some(previous) => {
                            previous.size == outcome.size as i64
                                && same_identity(previous.ident, outcome.ident)
                                && previous.mtime / 1_000_000 == outcome.mtime / 1_000_000
                        }
                        // Never read successfully: no rows belong to it.
                        None => true,
                    };
                    outcome.rewritten = !same;
                    outcome.covered = job.reset && same;
                }
                Err(error) => {
                    outcome.retry = io_failed.get();
                    outcome.error = Some(error);
                }
            }
        }
        Encoding::Plain => {
            let mut start = 0u64;
            let mut state = None;
            // Rows belong to a file only through successful reads, which
            // leave a nonzero offset; with none, there is nothing to cover.
            let mut intact = true;
            if let Some(previous) = job.previous.as_ref().filter(|previous| previous.offset > 0) {
                intact = prefix_intact(&file, previous, outcome.size, outcome.ident);
                outcome.rewritten = !intact;
                if intact && !job.reset {
                    start = previous.offset as u64;
                    state = Some(previous.state.as_str());
                }
            }
            outcome.covered = job.reset && intact;
            let mut parser = Parser::new(job.kind, &job.path, state, job.legacy);
            let mut handle = &file;
            let result = handle
                .seek(SeekFrom::Start(start))
                .map_err(|error| error.to_string())
                .and_then(|_| {
                    let mut reader = BufReader::with_capacity(256 * 1024, handle);
                    feed_lines(&mut reader, &mut parser, cancel, false)
                });
            let (records, state) = parser.finish();
            outcome.records = records;
            outcome.state = state;
            match result {
                Ok(consumed) => {
                    outcome.offset = start + consumed;
                    outcome.head_len = outcome.offset.min(HEAD_BYTES);
                    outcome.tail_len = outcome.offset.min(TAIL_BYTES);
                    let hashes = hash_range(&file, 0, outcome.head_len).and_then(|head| {
                        hash_range(&file, outcome.offset - outcome.tail_len, outcome.tail_len)
                            .map(|tail| (head, tail))
                    });
                    match hashes {
                        Ok((head, tail)) => {
                            outcome.head_hash = head;
                            outcome.tail_hash = tail;
                        }
                        Err(error) => outcome.error = Some(error.to_string()),
                    }
                }
                Err(error) => outcome.error = Some(error),
            }
            if outcome.error.is_some() {
                outcome.covered = false;
            }
        }
    }
    outcome
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT -1,
  mtime INTEGER NOT NULL DEFAULT -1,
  offset INTEGER NOT NULL DEFAULT 0,
  head_len INTEGER NOT NULL DEFAULT 0,
  head_hash INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT '',
  failed INTEGER NOT NULL DEFAULT 0,
  missing INTEGER NOT NULL DEFAULT 0,
  ident INTEGER NOT NULL DEFAULT 0,
  tail_len INTEGER NOT NULL DEFAULT 0,
  tail_hash INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dims (
  id INTEGER PRIMARY KEY,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  client TEXT NOT NULL,
  tier TEXT NOT NULL,
  UNIQUE (provider, model, client, tier)
);
CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS records (
  key BLOB PRIMARY KEY,
  ts INTEGER NOT NULL,
  dim INTEGER NOT NULL,
  session INTEGER NOT NULL,
  file INTEGER NOT NULL,
  uncached INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  cache_write_5m INTEGER NOT NULL,
  cache_write_1h INTEGER NOT NULL,
  output INTEGER NOT NULL,
  reasoning INTEGER NOT NULL,
  cache_write_total INTEGER NOT NULL DEFAULT 0,
  inherited INTEGER NOT NULL DEFAULT 0,
  pass INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS records_ts ON records (ts);
";

/// v1 → v2 in place. Every row is kept; Codex rows still carry v1 keys and
/// are marked `LEGACY_PASS` so the re-derive pass that follows can retire
/// each one as soon as a transcript yields its v2 replacement. Rows whose
/// transcript is gone stay as they are. A v1 cache-write total of 0 makes
/// the stored 5m/1h figures count exactly as before.
const MIGRATE_V1: &str = "
ALTER TABLE files ADD COLUMN ident INTEGER NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN tail_len INTEGER NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN tail_hash INTEGER NOT NULL DEFAULT 0;
UPDATE files SET mtime = mtime * 1000000 WHERE mtime > 0;
ALTER TABLE records ADD COLUMN cache_write_total INTEGER NOT NULL DEFAULT 0;
ALTER TABLE records ADD COLUMN inherited INTEGER NOT NULL DEFAULT 0;
ALTER TABLE records ADD COLUMN pass INTEGER NOT NULL DEFAULT 0;
UPDATE records SET pass = -1;
UPDATE records SET file = 0
  WHERE file IN (SELECT id FROM files WHERE failed = 1 OR offset <= 0);
INSERT OR REPLACE INTO meta (key, value) VALUES ('reset_pending', '1'), ('legacy_keys', '1');
";

const V1_TABLES: [&str; 5] = ["meta", "files", "dims", "sessions", "records"];

#[derive(Debug, PartialEq, Eq)]
enum DbKind {
    Fresh,
    Current,
    V1,
    Newer(i64),
    Foreign,
}

fn is_symlink(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_symlink())
}

/// SQLite's `SQLITE_OPEN_NOFOLLOW` (Unix) rejects a symbolic link anywhere in
/// the path. Linked folders above the index (a moved home, `/var` on macOS)
/// are legitimate, so they are resolved first; only the database file itself
/// may not be a link.
fn resolve_db_path(path: &Path) -> PathBuf {
    #[cfg(unix)]
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        let parent = if parent.as_os_str().is_empty() {
            Path::new(".")
        } else {
            parent
        };
        if let Ok(parent) = parent.canonicalize() {
            return parent.join(name);
        }
    }
    path.to_path_buf()
}

/// Decides, without writing anything, whether the open file is ours.
fn classify_db(connection: &Connection) -> rusqlite::Result<DbKind> {
    let application_id: i64 =
        connection.query_row("PRAGMA application_id", [], |row| row.get(0))?;
    let version: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    let mut statement = connection.prepare(
        "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    )?;
    let objects = statement
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(if application_id == APPLICATION_ID {
        match version {
            SCHEMA_VERSION => DbKind::Current,
            newer if newer > SCHEMA_VERSION => DbKind::Newer(newer),
            _ => DbKind::Foreign,
        }
    } else if application_id != 0 {
        DbKind::Foreign
    } else if version == 0 && objects.is_empty() {
        DbKind::Fresh
    } else if version == 1
        && V1_TABLES
            .iter()
            .all(|table| objects.iter().any(|(kind, name)| kind == "table" && name == table))
        && objects.iter().all(|(kind, name)| match kind.as_str() {
            "table" => V1_TABLES.contains(&name.as_str()),
            "index" => name == "records_ts",
            _ => false,
        })
    {
        DbKind::V1
    } else {
        DbKind::Foreign
    })
}

#[derive(Debug)]
enum OpenError {
    Sqlite(rusqlite::Error),
    Refused(String),
}

impl From<rusqlite::Error> for OpenError {
    fn from(error: rusqlite::Error) -> Self {
        OpenError::Sqlite(error)
    }
}

fn refused_symlink() -> OpenError {
    OpenError::Refused(
        "The usage index file is a symbolic link; Mythra Code will not write through it.".into(),
    )
}

fn open_db_once(path: &Path) -> Result<Connection, OpenError> {
    let path = &resolve_db_path(path);
    if is_symlink(path) {
        return Err(refused_symlink());
    }
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    connection.busy_timeout(Duration::from_secs(5))?;
    // Nothing is written (not even the journal mode) until the file is known
    // to be a usage index or empty.
    let kind = classify_db(&connection)?;
    match kind {
        DbKind::Foreign => {
            return Err(OpenError::Refused(format!(
                "{} is not a Mythra Code usage index; it was left untouched.",
                path.display()
            )))
        }
        DbKind::Newer(version) => {
            return Err(OpenError::Refused(format!(
                "The usage index was written by a newer version of Mythra Code (format {version}); \
                 update Mythra Code to use it. It was left untouched."
            )))
        }
        DbKind::Fresh | DbKind::Current | DbKind::V1 => {}
    }
    connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;
    let setup = match kind {
        DbKind::Fresh => Some(SCHEMA),
        DbKind::V1 => Some(MIGRATE_V1),
        _ => None,
    };
    if let Some(setup) = setup {
        connection.execute_batch("BEGIN IMMEDIATE")?;
        let result = (|| -> rusqlite::Result<()> {
            // Re-check inside the write lock: another opener may have won.
            match classify_db(&connection)? {
                DbKind::Current => return Ok(()),
                again if again != kind => {
                    return Err(rusqlite::Error::InvalidQuery);
                }
                _ => {}
            }
            connection.execute_batch(setup)?;
            connection.execute_batch(&format!(
                "PRAGMA application_id={APPLICATION_ID}; PRAGMA user_version={SCHEMA_VERSION};"
            ))?;
            Ok(())
        })();
        match result {
            Ok(()) => connection.execute_batch("COMMIT")?,
            Err(error) => {
                let _ = connection.execute_batch("ROLLBACK");
                return Err(error.into());
            }
        }
    }
    Ok(connection)
}

fn open_db(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create the usage index folder: {error}"))?;
    }
    let describe = |error: OpenError| match error {
        OpenError::Sqlite(error) => format!("Could not open the usage index: {error}"),
        OpenError::Refused(message) => message,
    };
    match open_db_once(path) {
        Ok(connection) => Ok(connection),
        Err(OpenError::Sqlite(rusqlite::Error::SqliteFailure(code, _)))
            if matches!(
                code.code,
                rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase
            ) && !is_symlink(path) =>
        {
            for suffix in ["", "-wal", "-shm"] {
                let mut name = path.as_os_str().to_owned();
                name.push(suffix);
                let name = PathBuf::from(name);
                if !is_symlink(&name) {
                    let _ = fs::remove_file(name);
                }
            }
            open_db_once(path).map_err(describe)
        }
        Err(error) => Err(describe(error)),
    }
}

fn open_read(path: &Path) -> Option<Connection> {
    let path = &resolve_db_path(path);
    if !path.exists() || is_symlink(path) {
        return None;
    }
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .ok()?;
    connection.busy_timeout(Duration::from_secs(5)).ok()?;
    (classify_db(&connection).ok()? == DbKind::Current).then_some(connection)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn meta_get(connection: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    connection
        .query_row("SELECT value FROM meta WHERE key = ?1", params![key], |row| {
            row.get(0)
        })
        .optional()
}

fn meta_set(connection: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

/// How this scan writes rows.
#[derive(Clone, Copy, Debug)]
struct PassMode {
    /// Re-derive pass (Rebuild, or the first scan after a migration): every
    /// present file is re-read and the first copy of each row seen in this
    /// pass replaces the stored values instead of merging with them.
    reset: bool,
    /// Generation stamped on rows written by a reset pass.
    pass: i64,
    /// Retire v1 keys (`LEGACY_PASS` rows) that an event used to have.
    legacy: bool,
}

fn begin_pass(connection: &Connection, rebuild: bool) -> rusqlite::Result<PassMode> {
    if rebuild {
        // Persisted so a cancelled rebuild resumes as one.
        meta_set(connection, "reset_pending", "1")?;
    }
    let reset = meta_get(connection, "reset_pending")?.as_deref() == Some("1");
    let mut pass = meta_get(connection, "pass")?
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0)
        .max(0);
    if reset {
        pass += 1;
        meta_set(connection, "pass", &pass.to_string())?;
    }
    Ok(PassMode {
        reset,
        pass,
        legacy: meta_get(connection, "legacy_keys")?.as_deref() == Some("1"),
    })
}

/// After a complete reset pass: rows tied to a file that was re-read in full,
/// still holds everything indexed from it before, and did not produce them
/// again, came from an older derivation and are dropped. Rows of files that
/// vanished, failed, shrank or were rewritten are kept.
fn finish_pass(connection: &Connection, mode: PassMode, covered: &[i64]) -> rusqlite::Result<()> {
    connection.execute_batch(
        "BEGIN IMMEDIATE;
         CREATE TEMP TABLE IF NOT EXISTS covered_files (id INTEGER PRIMARY KEY);
         DELETE FROM covered_files;",
    )?;
    let result = (|| -> rusqlite::Result<()> {
        {
            let mut insert =
                connection.prepare("INSERT OR IGNORE INTO covered_files (id) VALUES (?1)")?;
            for id in covered {
                insert.execute(params![id])?;
            }
        }
        connection.execute(
            "DELETE FROM records WHERE pass <> ?1 AND file IN (SELECT id FROM covered_files)",
            params![mode.pass],
        )?;
        connection.execute("DELETE FROM covered_files", [])?;
        connection.execute("DELETE FROM meta WHERE key = 'reset_pending'", [])?;
        Ok(())
    })();
    match result {
        Ok(()) => connection.execute_batch("COMMIT"),
        Err(error) => {
            let _ = connection.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

struct Writer<'c> {
    connection: &'c Connection,
    dims: HashMap<(String, String, String, String), i64>,
    sessions: HashMap<String, i64>,
    in_transaction: bool,
    since_commit: Instant,
    pending: usize,
    added: u64,
}

impl<'c> Writer<'c> {
    fn new(connection: &'c Connection) -> rusqlite::Result<Self> {
        let mut dims = HashMap::new();
        {
            let mut statement =
                connection.prepare("SELECT id, provider, model, client, tier FROM dims")?;
            let rows = statement.query_map([], |row| {
                Ok((
                    (row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?),
                    row.get(0)?,
                ))
            })?;
            for row in rows {
                let (key, id) = row?;
                dims.insert(key, id);
            }
        }
        let mut sessions = HashMap::new();
        {
            let mut statement = connection.prepare("SELECT id, name FROM sessions")?;
            let rows = statement.query_map([], |row| {
                Ok((row.get::<_, String>(1)?, row.get::<_, i64>(0)?))
            })?;
            for row in rows {
                let (name, id) = row?;
                sessions.insert(name, id);
            }
        }
        Ok(Writer {
            connection,
            dims,
            sessions,
            in_transaction: false,
            since_commit: Instant::now(),
            pending: 0,
            added: 0,
        })
    }

    fn begin(&mut self) -> rusqlite::Result<()> {
        if !self.in_transaction {
            self.connection.execute_batch("BEGIN IMMEDIATE")?;
            self.in_transaction = true;
            self.since_commit = Instant::now();
            self.pending = 0;
        }
        Ok(())
    }

    fn commit(&mut self) -> rusqlite::Result<()> {
        if self.in_transaction {
            self.connection.execute_batch("COMMIT")?;
            self.in_transaction = false;
        }
        Ok(())
    }

    fn maybe_commit(&mut self) -> rusqlite::Result<()> {
        if self.pending >= COMMIT_RECORDS || self.since_commit.elapsed() >= COMMIT_INTERVAL {
            self.commit()?;
        }
        Ok(())
    }

    fn dim(&mut self, record: &Record) -> rusqlite::Result<i64> {
        let key = (
            record.provider.clone(),
            record.model.clone(),
            record.client.clone(),
            record.tier.clone(),
        );
        if let Some(id) = self.dims.get(&key) {
            return Ok(*id);
        }
        self.connection.execute(
            "INSERT OR IGNORE INTO dims (provider, model, client, tier) VALUES (?1, ?2, ?3, ?4)",
            params![key.0, key.1, key.2, key.3],
        )?;
        let id: i64 = self.connection.query_row(
            "SELECT id FROM dims WHERE provider = ?1 AND model = ?2 AND client = ?3 AND tier = ?4",
            params![key.0, key.1, key.2, key.3],
            |row| row.get(0),
        )?;
        self.dims.insert(key, id);
        Ok(id)
    }

    fn session(&mut self, name: &str) -> rusqlite::Result<i64> {
        if let Some(id) = self.sessions.get(name) {
            return Ok(*id);
        }
        self.connection.execute(
            "INSERT OR IGNORE INTO sessions (name) VALUES (?1)",
            params![name],
        )?;
        let id: i64 = self.connection.query_row(
            "SELECT id FROM sessions WHERE name = ?1",
            params![name],
            |row| row.get(0),
        )?;
        self.sessions.insert(name.to_owned(), id);
        Ok(id)
    }

    fn write(&mut self, outcome: &Outcome, mode: PassMode) -> rusqlite::Result<()> {
        self.begin()?;
        // A failed read in a reset pass may be partial: it marks the rows it
        // saw as current but only merges into them.
        let fresh = mode.reset && outcome.error.is_none();
        if outcome.rewritten {
            self.connection
                .prepare_cached("UPDATE records SET file = 0 WHERE file = ?1")?
                .execute(params![outcome.file_id])?;
        }
        // Rows only belong to a file through a successful read (0 = none).
        let file_id = if outcome.error.is_none() {
            outcome.file_id
        } else {
            0
        };
        for record in &outcome.records {
            if mode.legacy {
                for key in &record.legacy {
                    self.connection
                        .prepare_cached("DELETE FROM records WHERE key = ?1 AND pass = ?2")?
                        .execute(params![&key[..], LEGACY_PASS])?;
                }
            }
            let dim = self.dim(record)?;
            let session = self.session(&record.session)?;
            let inserted = self
                .connection
                .prepare_cached(
                    "INSERT OR IGNORE INTO records (key, ts, dim, session, file, uncached, cache_read,
                       cache_write_5m, cache_write_1h, cache_write_total, output, reasoning,
                       inherited, pass)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                )?
                .execute(params![
                    &record.key[..],
                    record.ts,
                    dim,
                    session,
                    file_id,
                    record.uncached,
                    record.cache_read,
                    record.cache_write_5m,
                    record.cache_write_1h,
                    record.cache_write_total,
                    record.output,
                    record.reasoning,
                    record.inherited,
                    mode.pass
                ])?;
            if inserted > 0 {
                self.added += 1;
                continue;
            }
            // Same response seen before. All expressions read the stored row:
            //   fresh  = first copy in this reset pass: replace the numbers
            //   take   = adopt this copy's time and labels: an original beats
            //            a fork's replay; otherwise the first copy of a pass
            //   demote = a replay never overrides an original
            // Claude numbers merge as per-channel maxima, Codex ones are exact.
            self.connection
                .prepare_cached(
                    "UPDATE records SET
                       ts = CASE
                         WHEN (inherited = 1 AND ?13 = 0)
                           OR (?16 AND pass <> ?14 AND NOT (inherited = 0 AND ?13 = 1)) THEN ?2
                         WHEN inherited = 0 AND ?13 = 1 THEN ts
                         ELSE MIN(ts, ?2) END,
                       dim = CASE WHEN (inherited = 1 AND ?13 = 0)
                           OR (?16 AND pass <> ?14 AND NOT (inherited = 0 AND ?13 = 1))
                         THEN ?3 ELSE dim END,
                       session = CASE WHEN (inherited = 1 AND ?13 = 0)
                           OR (?16 AND pass <> ?14 AND NOT (inherited = 0 AND ?13 = 1))
                         THEN ?4 ELSE session END,
                       file = CASE WHEN (inherited = 1 AND ?13 = 0)
                           OR (?16 AND pass <> ?14 AND NOT (inherited = 0 AND ?13 = 1))
                           OR (file = 0 AND ?5 <> 0)
                         THEN ?5 ELSE file END,
                       inherited = CASE WHEN (inherited = 1 AND ?13 = 0)
                           OR (?16 AND pass <> ?14 AND NOT (inherited = 0 AND ?13 = 1))
                         THEN ?13 ELSE inherited END,
                       uncached = CASE WHEN ?16 AND pass <> ?14 THEN ?6
                         WHEN ?17 THEN MAX(uncached, ?6) ELSE uncached END,
                       cache_read = CASE WHEN ?16 AND pass <> ?14 THEN ?7
                         WHEN ?17 THEN MAX(cache_read, ?7) ELSE cache_read END,
                       cache_write_5m = CASE WHEN ?16 AND pass <> ?14 THEN ?8
                         WHEN ?17 THEN MAX(cache_write_5m, ?8) ELSE cache_write_5m END,
                       cache_write_1h = CASE WHEN ?16 AND pass <> ?14 THEN ?9
                         WHEN ?17 THEN MAX(cache_write_1h, ?9) ELSE cache_write_1h END,
                       cache_write_total = CASE WHEN ?16 AND pass <> ?14 THEN ?10
                         WHEN ?17 THEN MAX(cache_write_total, ?10) ELSE cache_write_total END,
                       output = CASE WHEN ?16 AND pass <> ?14 THEN ?11
                         WHEN ?17 THEN MAX(output, ?11) ELSE output END,
                       reasoning = CASE WHEN ?16 AND pass <> ?14 THEN ?12
                         WHEN ?17 THEN MAX(reasoning, ?12) ELSE reasoning END,
                       pass = CASE WHEN ?15 THEN ?14 ELSE pass END
                     WHERE key = ?1",
                )?
                .execute(params![
                    &record.key[..],
                    record.ts,
                    dim,
                    session,
                    file_id,
                    record.uncached,
                    record.cache_read,
                    record.cache_write_5m,
                    record.cache_write_1h,
                    record.cache_write_total,
                    record.output,
                    record.reasoning,
                    record.inherited,
                    mode.pass,
                    mode.reset,
                    fresh,
                    record.merge
                ])?;
        }
        self.pending += outcome.records.len() + 1;
        if outcome.error.is_none() {
            self.connection
                .prepare_cached(
                    "UPDATE files SET size = ?2, mtime = ?3, ident = ?4, offset = ?5, head_len = ?6,
                       head_hash = ?7, tail_len = ?8, tail_hash = ?9, state = ?10, failed = 0
                     WHERE id = ?1",
                )?
                .execute(params![
                    outcome.file_id,
                    outcome.size as i64,
                    outcome.mtime,
                    outcome.ident,
                    outcome.offset as i64,
                    outcome.head_len as i64,
                    outcome.head_hash,
                    outcome.tail_len as i64,
                    outcome.tail_hash,
                    outcome.state.as_str()
                ])?;
        } else {
            // Keep the last good offset and fingerprints. A transient failure
            // forgets size/mtime so the file is read again next scan; content
            // the reader rejected is remembered until the file changes.
            let (size, mtime) = if outcome.retry {
                (-1, -1)
            } else {
                (outcome.size as i64, outcome.mtime)
            };
            self.connection
                .prepare_cached("UPDATE files SET size = ?2, mtime = ?3, failed = 1 WHERE id = ?1")?
                .execute(params![outcome.file_id, size, mtime])?;
        }
        self.maybe_commit()
    }
}

// ---------------------------------------------------------------------------
// Scan
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default)]
struct Progress {
    files_done: u64,
    files_total: u64,
    records_added: u64,
}

#[derive(Clone, Debug, Default)]
#[cfg_attr(not(test), allow(dead_code))] // Read by tests and the real-data report.
struct ScanSummary {
    files_total: u64,
    files_parsed: u64,
    files_failed: u64,
    records_added: u64,
}

fn scan_threads() -> usize {
    std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(2)
        .div_ceil(2)
        .clamp(1, 6)
}

fn rusqlite_error(error: rusqlite::Error) -> String {
    format!("Usage index database error: {error}")
}

/// Registers discovered files, marks vanished ones and builds the job list.
/// A reset pass re-reads every present file; otherwise unchanged files are
/// skipped. Nothing is deleted here.
fn plan_jobs(
    connection: &Connection,
    discovered: Vec<Discovered>,
    mode: PassMode,
) -> rusqlite::Result<(Vec<Job>, Vec<i64>)> {
    connection.execute_batch("BEGIN IMMEDIATE")?;
    let result = (|| {
        connection.execute("UPDATE files SET missing = 1", [])?;
        let mut cursors = Vec::with_capacity(discovered.len());
        {
            let mut upsert = connection.prepare(
                "INSERT INTO files (path, source) VALUES (?1, ?2)
                 ON CONFLICT (path) DO UPDATE SET missing = 0, source = excluded.source
                 RETURNING id, size, mtime, ident, offset, head_len, head_hash, tail_len,
                   tail_hash, state",
            )?;
            for file in &discovered {
                let cursor = upsert.query_row(
                    params![file.path.to_string_lossy(), file.kind.id()],
                    |row| {
                        Ok(Cursor {
                            id: row.get(0)?,
                            size: row.get(1)?,
                            mtime: row.get(2)?,
                            ident: row.get(3)?,
                            offset: row.get(4)?,
                            head_len: row.get(5)?,
                            head_hash: row.get(6)?,
                            tail_len: row.get(7)?,
                            tail_hash: row.get(8)?,
                            state: row.get(9)?,
                        })
                    },
                )?;
                cursors.push(cursor);
            }
        }
        Ok(cursors)
    })();
    let cursors = match result {
        Ok(cursors) => {
            connection.execute_batch("COMMIT")?;
            cursors
        }
        Err(error) => {
            let _ = connection.execute_batch("ROLLBACK");
            return Err(error);
        }
    };
    let mut jobs = Vec::new();
    let mut unchanged = Vec::new();
    for (file, cursor) in discovered.into_iter().zip(cursors) {
        if !mode.reset
            && cursor.size == file.size as i64
            && cursor.mtime == file.mtime
            && same_identity(cursor.ident, file.ident)
        {
            unchanged.push(cursor.id);
            continue;
        }
        jobs.push(Job {
            file_id: cursor.id,
            path: file.path,
            kind: file.kind,
            encoding: file.encoding,
            size: file.size,
            mtime: file.mtime,
            ident: file.ident,
            previous: Some(cursor),
            reset: mode.reset,
            legacy: mode.legacy,
        });
    }
    Ok((jobs, unchanged))
}

/// One scan. Incremental by default; a reset pass (`rebuild`, or pending
/// after a migration or an interrupted rebuild) re-derives every row it can
/// from the transcripts that exist without deleting anything up front: rows
/// are replaced only by a successful re-read, and at the end only rows a
/// complete, intact re-read of their own file no longer yields are dropped.
fn run_scan(
    connection: &Connection,
    sources: &[SourceSpec],
    rebuild: bool,
    cancel: &AtomicBool,
    mut progress: impl FnMut(Progress),
) -> Result<ScanSummary, String> {
    let discovered = discover(sources, cancel);
    if cancel.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    let files_total = discovered.len() as u64;
    let mode = begin_pass(connection, rebuild).map_err(rusqlite_error)?;
    let (mut jobs, unchanged) = plan_jobs(connection, discovered, mode).map_err(rusqlite_error)?;
    // Largest first keeps the slowest files from finishing last on one thread.
    jobs.sort_by(|a, b| b.size.cmp(&a.size));
    let mut summary = ScanSummary {
        files_total,
        ..ScanSummary::default()
    };
    let mut current = Progress {
        files_done: unchanged.len() as u64,
        files_total,
        records_added: 0,
    };
    progress(current);

    let mut covered = Vec::new();
    let mut writer = Writer::new(connection).map_err(rusqlite_error)?;
    let next = AtomicUsize::new(0);
    let threads = scan_threads().min(jobs.len().max(1));
    let write_result = std::thread::scope(|scope| -> Result<(), String> {
        let (sender, receiver) = mpsc::sync_channel::<Outcome>(threads * 2);
        for _ in 0..threads {
            let sender = sender.clone();
            let jobs = &jobs;
            let next = &next;
            scope.spawn(move || loop {
                if cancel.load(Ordering::Relaxed) {
                    return;
                }
                let index = next.fetch_add(1, Ordering::Relaxed);
                let Some(job) = jobs.get(index) else { return };
                let outcome = process_job(job, cancel);
                if outcome.error.as_deref() == Some(CANCELLED) {
                    return;
                }
                if sender.send(outcome).is_err() {
                    return;
                }
            });
        }
        drop(sender);
        let mut last_emit = Instant::now();
        let mut failure = None;
        for outcome in receiver {
            if failure.is_some() {
                continue;
            }
            if let Err(error) = writer.write(&outcome, mode) {
                failure = Some(rusqlite_error(error));
                cancel.store(true, Ordering::Relaxed);
                continue;
            }
            summary.files_parsed += 1;
            if outcome.error.is_some() {
                summary.files_failed += 1;
            } else if outcome.covered {
                covered.push(outcome.file_id);
            }
            current.files_done += 1;
            current.records_added = writer.added;
            if last_emit.elapsed() >= PROGRESS_INTERVAL {
                last_emit = Instant::now();
                progress(current);
            }
        }
        failure.map_or(Ok(()), Err)
    });
    let commit = writer.commit().map_err(rusqlite_error);
    summary.records_added = writer.added;
    write_result?;
    commit?;
    if cancel.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    if mode.reset {
        finish_pass(connection, mode, &covered).map_err(rusqlite_error)?;
    }
    meta_set(connection, "last_scan_at", &now_ms().to_string()).map_err(rusqlite_error)?;
    current.records_added = writer.added;
    progress(current);
    Ok(summary)
}

#[derive(Debug, Default)]
struct DbStats {
    last_scan_at: Option<i64>,
    earliest_at: Option<i64>,
    latest_at: Option<i64>,
    records: u64,
    skipped_files: u64,
    files_by_source: HashMap<String, u64>,
}

fn db_stats(connection: &Connection) -> rusqlite::Result<DbStats> {
    let mut stats = DbStats {
        last_scan_at: connection
            .query_row(
                "SELECT value FROM meta WHERE key = 'last_scan_at'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()?
            .and_then(|value| value.parse().ok()),
        ..DbStats::default()
    };
    let (earliest, latest, records): (Option<i64>, Option<i64>, i64) = connection.query_row(
        "SELECT MIN(ts), MAX(ts), COUNT(*) FROM records",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    stats.earliest_at = earliest;
    stats.latest_at = latest;
    stats.records = records.max(0) as u64;
    stats.skipped_files = connection
        .query_row(
            "SELECT COUNT(*) FROM files WHERE missing = 0 AND failed = 1",
            [],
            |row| row.get::<_, i64>(0),
        )?
        .max(0) as u64;
    let mut statement = connection
        .prepare("SELECT source, COUNT(*) FROM files WHERE missing = 0 GROUP BY source")?;
    let rows = statement.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    for row in rows {
        let (source, count) = row?;
        stats.files_by_source.insert(source, count.max(0) as u64);
    }
    Ok(stats)
}

/// Rows for `from <= ts < to`, grouped into UTC buckets of `bucket` ms.
/// Labels are joined in the same statement, so one snapshot serves both.
fn query_rows(
    connection: &Connection,
    from: i64,
    to: i64,
    bucket: i64,
) -> rusqlite::Result<Vec<UsageIndexRow>> {
    let mut statement = connection.prepare_cached(
        "SELECT r.ts - (((r.ts % ?3) + ?3) % ?3) AS bucket,
           COALESCE(d.provider, ''), COALESCE(d.model, ''), COALESCE(d.client, ''),
           COALESCE(d.tier, ''),
           SUM(r.uncached), SUM(r.cache_read),
           SUM(r.cache_write_5m
             + MAX(0, r.cache_write_total - r.cache_write_5m - r.cache_write_1h)),
           SUM(r.cache_write_1h), SUM(r.output), SUM(r.reasoning), COUNT(*),
           COUNT(DISTINCT r.session)
         FROM records r LEFT JOIN dims d ON d.id = r.dim
         WHERE r.ts >= ?1 AND r.ts < ?2
         GROUP BY bucket, r.dim ORDER BY bucket, r.dim",
    )?;
    let rows = statement.query_map(params![from, to, bucket], |row| {
        Ok(UsageIndexRow {
            hour: row.get(0)?,
            provider: row.get(1)?,
            model: row.get(2)?,
            client: row.get(3)?,
            tier: row.get(4)?,
            uncached_input: row.get(5)?,
            cache_read: row.get(6)?,
            cache_write5m: row.get(7)?,
            cache_write1h: row.get(8)?,
            output: row.get(9)?,
            reasoning_output: row.get(10)?,
            requests: row.get(11)?,
            sessions: row.get(12)?,
        })
    })?;
    rows.collect()
}

// ---------------------------------------------------------------------------
// Background runtime and commands
// ---------------------------------------------------------------------------

#[derive(Default)]
struct Runtime {
    running: bool,
    /// Another pass was requested while one was running.
    pending: bool,
    rebuild: bool,
    progress: Progress,
    error: Option<String>,
}

struct Shared {
    runtime: Mutex<Runtime>,
    cancel: AtomicBool,
}

fn shared() -> &'static Shared {
    static SHARED: OnceLock<Shared> = OnceLock::new();
    SHARED.get_or_init(|| Shared {
        runtime: Mutex::new(Runtime::default()),
        cancel: AtomicBool::new(false),
    })
}

fn lock(shared: &Shared) -> MutexGuard<'_, Runtime> {
    shared
        .runtime
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn state_name(runtime: &Runtime) -> &'static str {
    if runtime.running {
        "scanning"
    } else if runtime.error.is_some() {
        "error"
    } else {
        "idle"
    }
}

fn emit_progress(app: &AppHandle, runtime: &Runtime) {
    let _ = app.emit(
        PROGRESS_EVENT,
        UsageIndexProgress {
            state: state_name(runtime),
            files_done: runtime.progress.files_done,
            files_total: runtime.progress.files_total,
            records_added: runtime.progress.records_added,
            error: runtime.error.clone(),
        },
    );
}

fn start(app: &AppHandle, rebuild: bool) {
    let shared = shared();
    let mut runtime = lock(shared);
    if rebuild {
        runtime.rebuild = true;
    }
    if runtime.running {
        // Coalesce: one more pass runs after the current one. A rebuild
        // stops the current pass early since it will be redone anyway.
        runtime.pending = true;
        if rebuild {
            shared.cancel.store(true, Ordering::Relaxed);
        }
        return;
    }
    runtime.running = true;
    runtime.pending = false;
    runtime.error = None;
    runtime.progress = Progress::default();
    drop(runtime);
    let thread_app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("usage-index".into())
        .spawn(move || scan_loop(&thread_app));
    if let Err(error) = spawned {
        let mut runtime = lock(shared);
        runtime.running = false;
        runtime.error = Some(format!("Could not start the usage scan: {error}"));
        emit_progress(app, &runtime);
    }
}

fn scan_loop(app: &AppHandle) {
    let shared = shared();
    loop {
        let rebuild = {
            let mut runtime = lock(shared);
            runtime.pending = false;
            runtime.error = None;
            std::mem::take(&mut runtime.rebuild)
        };
        shared.cancel.store(false, Ordering::Relaxed);
        emit_progress(app, &lock(shared));
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(
            || -> Result<ScanSummary, String> {
                let path = db_path(app)?;
                let sources = resolve_sources(app);
                let connection = open_db(&path)?;
                let mut last_emit = Instant::now()
                    .checked_sub(PROGRESS_INTERVAL)
                    .unwrap_or_else(Instant::now);
                run_scan(&connection, &sources, rebuild, &shared.cancel, |progress| {
                    let mut runtime = lock(shared);
                    runtime.progress = progress;
                    if last_emit.elapsed() >= PROGRESS_INTERVAL {
                        last_emit = Instant::now();
                        emit_progress(app, &runtime);
                    }
                })
            },
        ))
        .unwrap_or_else(|_| Err("The usage scan stopped unexpectedly.".into()));
        let mut runtime = lock(shared);
        match result {
            Ok(_) => runtime.error = None,
            Err(error) if error == CANCELLED => runtime.error = None,
            Err(error) => runtime.error = Some(error),
        }
        if runtime.pending || runtime.rebuild {
            continue;
        }
        runtime.running = false;
        emit_progress(app, &runtime);
        return;
    }
}

fn status(app: &AppHandle) -> UsageIndexStatus {
    let (state, progress, error) = {
        let runtime = lock(shared());
        (
            state_name(&runtime),
            runtime.progress,
            runtime.error.clone(),
        )
    };
    let stats = db_path(app)
        .ok()
        .and_then(|path| open_read(&path))
        .and_then(|connection| db_stats(&connection).ok())
        .unwrap_or_default();
    let sources = resolve_sources(app);
    let mut listed = Vec::new();
    for kind in [
        SourceKind::Claude,
        SourceKind::Codex,
        SourceKind::MythraCodex,
    ] {
        let Some(source) = sources.iter().find(|source| source.kind == kind) else {
            continue;
        };
        listed.push(UsageIndexSource {
            id: kind.id(),
            path: source.display.to_string_lossy().into_owned(),
            files: stats.files_by_source.get(kind.id()).copied().unwrap_or(0),
            present: source.roots.iter().any(|root| root.is_dir()),
        });
    }
    let indexed_files: u64 = stats.files_by_source.values().sum();
    let (files_done, files_total) = if state == "scanning" {
        (progress.files_done, progress.files_total)
    } else {
        (indexed_files, indexed_files)
    };
    UsageIndexStatus {
        state,
        files_done,
        files_total,
        last_scan_at: stats.last_scan_at,
        earliest_at: stats.earliest_at,
        latest_at: stats.latest_at,
        records: stats.records,
        skipped_files: stats.skipped_files,
        sources: listed,
        error,
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "The usage index task stopped unexpectedly.".to_string())
}

/// Starts (or queues) an incremental background scan and returns at once.
#[tauri::command]
pub async fn usage_index_scan(app: AppHandle) -> Result<UsageIndexStatus, String> {
    start(&app, false);
    blocking(move || status(&app)).await
}

#[tauri::command]
pub async fn usage_index_status(app: AppHandle) -> Result<UsageIndexStatus, String> {
    blocking(move || status(&app)).await
}

/// Only 15-minute and hourly buckets are offered; 15 minutes is the default.
/// Every real UTC offset is a multiple of 15 minutes, so each 15-minute UTC
/// bucket lies wholly inside one local hour, day, week and month.
fn bucket_ms(value: Option<f64>) -> i64 {
    match value {
        Some(value) if value == BUCKET_HOUR_MS as f64 => BUCKET_HOUR_MS,
        _ => BUCKET_15_MIN_MS,
    }
}

/// Rows for records with `fromMs <= ts < toMs` (null = unbounded), grouped
/// by UTC bucket (`hour` = epoch ms of the bucket start) and dimension.
/// `bucketMs`: 900000 (default) or 3600000; anything else means 900000.
#[tauri::command]
pub async fn usage_index_query(
    app: AppHandle,
    from_ms: Option<f64>,
    to_ms: Option<f64>,
    bucket_ms: Option<f64>,
) -> Result<Vec<UsageIndexRow>, String> {
    // Timestamps are whole ms: ts >= from.ceil() is exactly ts >= from, and
    // ts < to.ceil() is exactly ts < to.
    let from = from_ms
        .filter(|value| value.is_finite())
        .map(|value| value.ceil() as i64)
        .unwrap_or(i64::MIN);
    let to = to_ms
        .filter(|value| value.is_finite())
        .map(|value| value.ceil() as i64)
        .unwrap_or(i64::MAX);
    let bucket = self::bucket_ms(bucket_ms);
    blocking(move || {
        let path = db_path(&app)?;
        let Some(connection) = open_read(&path) else {
            return Ok(Vec::new());
        };
        query_rows(&connection, from, to, bucket).map_err(rusqlite_error)
    })
    .await?
}

/// Re-derives every row from the transcripts that still exist and returns at
/// once. Nothing is deleted first: usage from deleted, shortened or
/// unreadable transcripts is kept.
#[tauri::command]
pub async fn usage_index_rebuild(app: AppHandle) -> Result<UsageIndexStatus, String> {
    start(&app, true);
    blocking(move || status(&app)).await
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> TempDir {
            let path = env::temp_dir().join(format!("mythra-usage-index-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).unwrap();
            TempDir(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn append(path: &Path, text: &str) {
        let mut file = fs::OpenOptions::new().append(true).open(path).unwrap();
        file.write_all(text.as_bytes()).unwrap();
        // Make sure the mtime/size change is seen even on coarse clocks.
        file.sync_all().unwrap();
    }

    fn claude_line(
        id: &str,
        request: &str,
        ts: &str,
        input: i64,
        read: i64,
        w5: i64,
        w1: i64,
        out: i64,
    ) -> String {
        format!(
            r#"{{"type":"assistant","timestamp":"{ts}","requestId":"{request}","sessionId":"s1","entrypoint":"cli","message":{{"id":"{id}","model":"claude-opus-5-5","content":[{{"type":"text","text":"hi"}}],"usage":{{"input_tokens":{input},"cache_creation_input_tokens":{},"cache_read_input_tokens":{read},"output_tokens":{out},"cache_creation":{{"ephemeral_5m_input_tokens":{w5},"ephemeral_1h_input_tokens":{w1}}},"service_tier":"standard","speed":"standard"}}}}}}"#,
            w5 + w1
        ) + "\n"
    }

    fn codex_meta(id: &str, originator: &str) -> String {
        format!(
            r#"{{"timestamp":"2026-10-01T10:00:00.000Z","type":"session_meta","payload":{{"id":"{id}","originator":"{originator}","model_provider":"openai","source":"exec","base_instructions":{{"text":"x"}}}}}}"#
        ) + "\n"
    }

    fn codex_turn(model: &str) -> String {
        format!(
            r#"{{"timestamp":"2026-10-01T10:00:01.000Z","type":"turn_context","payload":{{"turn_id":"t","model":"{model}","effort":"high"}}}}"#
        ) + "\n"
    }

    fn usage_json(input: i64, cached: i64, out: i64, reasoning: i64) -> String {
        format!(
            r#"{{"input_tokens":{input},"cached_input_tokens":{cached},"cache_write_input_tokens":0,"output_tokens":{out},"reasoning_output_tokens":{reasoning},"total_tokens":{}}}"#,
            input + out
        )
    }

    fn codex_tokens(ts: &str, total: (i64, i64, i64, i64), last: (i64, i64, i64, i64)) -> String {
        format!(
            r#"{{"timestamp":"{ts}","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{},"last_token_usage":{},"model_context_window":1000}},"rate_limits":null}}}}"#,
            usage_json(total.0, total.1, total.2, total.3),
            usage_json(last.0, last.1, last.2, last.3)
        ) + "\n"
    }

    struct Fixture {
        dir: TempDir,
        sources: Vec<SourceSpec>,
        db: PathBuf,
    }

    impl Fixture {
        fn new() -> Fixture {
            let dir = TempDir::new();
            let home = dir.0.join("home");
            let app_data = dir.0.join("app-data");
            let sources = source_specs(Some(&home), Some(&app_data), None, None);
            let db = dir.0.join("index.sqlite3");
            Fixture { dir, sources, db }
        }
        fn home(&self) -> PathBuf {
            self.dir.0.join("home")
        }
        fn scan(&self) -> ScanSummary {
            self.scan_with(false)
        }
        fn scan_with(&self, rebuild: bool) -> ScanSummary {
            let connection = open_db(&self.db).unwrap();
            run_scan(
                &connection,
                &self.sources,
                rebuild,
                &AtomicBool::new(false),
                |_| {},
            )
            .unwrap()
        }
        fn rows(&self) -> Vec<UsageIndexRow> {
            self.rows_by(BUCKET_15_MIN_MS)
        }
        fn rows_by(&self, bucket: i64) -> Vec<UsageIndexRow> {
            query_rows(&open_read(&self.db).unwrap(), i64::MIN, i64::MAX, bucket).unwrap()
        }
        fn totals(&self) -> [i64; 8] {
            let mut out = [0; 8];
            for row in self.rows() {
                let values = [
                    row.uncached_input,
                    row.cache_read,
                    row.cache_write5m,
                    row.cache_write1h,
                    row.output,
                    row.reasoning_output,
                    row.requests,
                    row.sessions,
                ];
                for (slot, value) in out.iter_mut().zip(values) {
                    *slot += value;
                }
            }
            out
        }
    }

    #[test]
    fn parses_timestamps() {
        assert_eq!(parse_timestamp_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            parse_timestamp_ms("2026-12-06T21:12:36.888Z"),
            Some(1_796_591_556_888)
        );
        assert_eq!(
            parse_timestamp_ms("2026-12-06T22:12:36.888+01:00"),
            Some(1_796_591_556_888)
        );
        assert_eq!(
            parse_timestamp_ms("2026-12-06T21:12:36.8Z"),
            Some(1_796_591_556_800)
        );
        assert_eq!(
            parse_timestamp_ms("2024-02-29T00:00:00.123456Z"),
            Some(1_709_164_800_123)
        );
        assert_eq!(parse_timestamp_ms("garbage"), None);
    }

    #[test]
    fn claude_streamed_and_copied_responses_count_once() {
        let fixture = Fixture::new();
        let projects = fixture.home().join(".claude/projects/p");
        let ts = "2026-12-06T21:12:36.888Z";
        // One response streamed as three lines with growing output, plus a
        // synthetic line and a user line that mentions "usage".
        let first = claude_line("msg_1", "req_1", ts, 3, 1000, 50, 200, 1)
            + &claude_line("msg_1", "req_1", ts, 3, 1000, 50, 200, 40)
            + &claude_line("msg_1", "req_1", ts, 3, 1000, 50, 200, 12)
            + r#"{"type":"assistant","timestamp":"2026-12-06T21:13:00Z","message":{"id":"x","model":"<synthetic>","usage":{"input_tokens":5,"output_tokens":5}}}"#
            + "\n"
            + r#"{"type":"user","timestamp":"2026-12-06T21:13:00Z","message":{"role":"user","content":"\"usage\""}}"#
            + "\n";
        write(&projects.join("a.jsonl"), &first);
        // A resumed transcript copies msg_1 and adds msg_2 (no 5m/1h split).
        let resumed = claude_line("msg_1", "req_1", ts, 3, 1000, 50, 200, 40)
            + r#"{"type":"assistant","timestamp":"2026-12-06T22:00:00Z","requestId":"req_2","sessionId":"s2","entrypoint":"sdk-cli","message":{"id":"msg_2","model":"claude-opus-5-5","usage":{"input_tokens":7,"cache_creation_input_tokens":30,"cache_read_input_tokens":0,"output_tokens":9,"speed":"fast","service_tier":"standard"}}}"#
            + "\n";
        write(&projects.join("nested/subagents/b.jsonl"), &resumed);
        let summary = fixture.scan();
        assert_eq!(summary.records_added, 2);
        assert_eq!(fixture.totals(), [10, 1000, 80, 200, 49, 0, 2, 2]);
        let rows = fixture.rows();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows[0].hour,
            parse_timestamp_ms("2026-12-06T21:00:00Z").unwrap()
        );
        assert_eq!(
            (rows[0].client.as_str(), rows[0].tier.as_str()),
            ("cli", "standard")
        );
        assert_eq!(
            (rows[1].client.as_str(), rows[1].tier.as_str()),
            ("sdk-cli", "fast")
        );
        // Nothing changed: nothing re-read, nothing added.
        let again = fixture.scan();
        assert_eq!((again.files_parsed, again.records_added), (0, 0));
        assert_eq!(fixture.totals(), [10, 1000, 80, 200, 49, 0, 2, 2]);
    }

    #[test]
    fn codex_dedupes_repeats_forks_and_copies() {
        let fixture = Fixture::new();
        let day = fixture.home().join(".codex/sessions/2026/10/01");
        let id = "01a10c4c-7881-7b40-907d-260a0a4cea71";
        let rollout = codex_meta(id, "Codex Desktop")
            + &codex_turn("gpt-6.1-sol")
            + r#"{"timestamp":"2026-10-01T10:00:01.500Z","type":"event_msg","payload":{"type":"thread_settings_applied","thread_settings":{"model":"gpt-6.1-sol","model_provider_id":"openai","service_tier":"priority"}}}"#
            + "\n"
            + r#"{"timestamp":"2026-10-01T10:00:02.000Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{}}}"#
            + "\n"
            + &codex_tokens("2026-10-01T10:00:03.000Z", (100, 60, 10, 4), (100, 60, 10, 4))
            // Rate-limit refresh repeats the same totals.
            + &codex_tokens("2026-10-01T10:00:04.000Z", (100, 60, 10, 4), (100, 60, 10, 4))
            + &codex_tokens("2026-10-01T11:30:00.000Z", (300, 210, 30, 4), (200, 150, 20, 0));
        let name = format!("rollout-2026-10-01T10-00-00-{id}.jsonl");
        write(&day.join(&name), &rollout);
        // The archived copy of the same rollout must not double count.
        write(
            &fixture.home().join(".codex/archived_sessions").join(&name),
            &rollout,
        );
        // A forked sub-agent: own meta, then the parent's meta, own usage.
        let child = "01a10c4f-a7fa-78f1-bd7b-578e17c64699";
        let fork = codex_meta(child, "Codex Desktop")
            + &codex_meta(id, "Codex Desktop")
            + &codex_turn("gpt-6.1-luna")
            + &codex_tokens(
                "2026-10-01T10:45:00.000Z",
                (100, 60, 10, 4),
                (100, 60, 10, 4),
            );
        write(
            &day.join(format!("rollout-2026-10-01T10-45-00-{child}.jsonl")),
            &fork,
        );
        // Mythra's private Codex home.
        let mythra = fixture
            .dir
            .0
            .join("app-data/codex-home/sessions/2026/10/01");
        let own = "01a20000-0000-7000-8000-000000000001";
        let mine = codex_meta(own, "mythra-code")
            + &codex_turn("gpt-6.2-sol")
            + &codex_tokens("2026-10-01T12:00:00.000Z", (50, 0, 5, 0), (50, 0, 5, 0));
        fs::create_dir_all(&mythra).unwrap();
        let compressed = zstd::stream::encode_all(mine.as_bytes(), 3).unwrap();
        fs::write(
            mythra.join(format!("rollout-2026-10-01T12-00-00-{own}.jsonl.zst")),
            compressed,
        )
        .unwrap();

        let summary = fixture.scan();
        assert_eq!(summary.files_total, 4);
        assert_eq!(summary.records_added, 4);
        let rows = fixture.rows();
        let find = |model: &str| {
            rows.iter()
                .filter(|row| row.model == model)
                .cloned()
                .collect::<Vec<_>>()
        };
        let sol = find("gpt-6.1-sol");
        assert_eq!(sol.len(), 2);
        assert_eq!(
            (
                sol[0].uncached_input,
                sol[0].cache_read,
                sol[0].output,
                sol[0].reasoning_output
            ),
            (40, 60, 10, 4)
        );
        assert_eq!(
            (sol[1].uncached_input, sol[1].cache_read, sol[1].output),
            (50, 150, 20)
        );
        assert_eq!(
            (
                sol[0].client.as_str(),
                sol[0].tier.as_str(),
                sol[0].provider.as_str()
            ),
            ("Codex Desktop", "priority", "openai")
        );
        let luna = find("gpt-6.1-luna");
        assert_eq!((luna.len(), luna[0].requests, luna[0].output), (1, 1, 10));
        let own_rows = find("gpt-6.2-sol");
        assert_eq!(
            (
                own_rows[0].client.as_str(),
                own_rows[0].uncached_input,
                own_rows[0].output
            ),
            ("mythra", 50, 5)
        );
    }

    #[test]
    fn incremental_appends_rewrites_and_deletions() {
        let fixture = Fixture::new();
        let path = fixture.home().join(".codex/sessions/2026/10/01/rollout-2026-10-01T10-00-00-01a10c4c-7881-7b40-907d-260a0a4cea71.jsonl");
        let head = codex_meta("01a10c4c-7881-7b40-907d-260a0a4cea71", "codex_cli_rs")
            + &codex_turn("gpt-5.5");
        let one = codex_tokens(
            "2026-10-01T10:00:03.000Z",
            (100, 60, 10, 0),
            (100, 60, 10, 0),
        );
        // A half-written last line is left for the next scan.
        let two = codex_tokens(
            "2026-10-01T10:05:00.000Z",
            (300, 160, 30, 0),
            (200, 100, 20, 0),
        );
        let (two_a, two_b) = two.split_at(40);
        write(&path, &(head.clone() + &one + two_a));
        assert_eq!(fixture.scan().records_added, 1);
        append(&path, two_b);
        let summary = fixture.scan();
        assert_eq!((summary.files_parsed, summary.records_added), (1, 1));
        assert_eq!(fixture.totals()[..5], [140, 160, 0, 0, 30]);
        // Model carried across the resumed scan via the saved state.
        assert!(fixture
            .rows()
            .iter()
            .all(|row| row.model == "gpt-5.5" && row.client == "codex_cli_rs"));

        // Rewritten shorter: re-read from the start, nothing double counted.
        write(&path, &(head.clone() + &one));
        assert_eq!(fixture.scan().records_added, 0);
        assert_eq!(fixture.totals()[..5], [140, 160, 0, 0, 30]);

        // Deleted: the usage stays, and a rebuild keeps it too.
        fs::remove_file(&path).unwrap();
        fixture.scan();
        assert_eq!(fixture.totals()[6], 2);
        let claude = fixture.home().join(".claude/projects/p/a.jsonl");
        write(
            &claude,
            &claude_line("m", "r", "2026-12-01T00:00:00Z", 1, 2, 3, 4, 5),
        );
        fixture.scan_with(true);
        assert_eq!(fixture.totals()[6], 3);
        let status = db_stats(&open_read(&fixture.db).unwrap()).unwrap();
        assert_eq!(status.records, 3);
        assert_eq!(status.files_by_source.get("claude"), Some(&1));
        assert_eq!(status.files_by_source.get("codex"), None);
    }

    #[test]
    fn oversized_lines_are_skipped_without_losing_neighbours() {
        let fixture = Fixture::new();
        let id = "01a10c4c-7881-7b40-907d-260a0a4cea71";
        let huge = format!(
            "{{\"timestamp\":\"2026-10-01T10:00:02.000Z\",\"type\":\"response_item\",\"payload\":{{\"output\":\"{}\"}}}}\n",
            "x".repeat(MAX_LINE_BYTES + 10)
        );
        let text = codex_meta(id, "codex_cli_rs")
            + &codex_turn("gpt-5.5")
            + &codex_tokens(
                "2026-10-01T10:00:03.000Z",
                (100, 60, 10, 0),
                (100, 60, 10, 0),
            )
            + &huge
            + &codex_tokens(
                "2026-10-01T10:05:00.000Z",
                (300, 160, 30, 0),
                (200, 100, 20, 0),
            );
        let path = fixture.home().join(format!(
            ".codex/sessions/2026/10/01/rollout-2026-10-01T10-00-00-{id}.jsonl"
        ));
        write(&path, &text);
        assert_eq!(fixture.scan().records_added, 2);
        assert_eq!(fixture.totals()[..5], [140, 160, 0, 0, 30]);
    }

    // --- Forks (finding 1) -------------------------------------------------

    const PARENT: &str = "019f5c3b-9078-7d82-af23-b1956687b2bb";
    const PARENT_TURN: &str = "019f5c3b-98ed-7df3-b457-4162b70c137e";
    const CHILD: &str = "019f5c3c-dfc3-7350-810e-ac39a211dfaa";
    const CHILD_TURN: &str = "019f5c3c-e0a3-75b3-ae4c-b814d5383dba";

    fn codex_fork_meta(id: &str, parent: &str) -> String {
        format!(
            r#"{{"timestamp":"2026-10-01T11:08:41.346Z","type":"session_meta","payload":{{"id":"{id}","forked_from_id":"{parent}","originator":"Codex Desktop","model_provider":"openai","source":{{"subagent":{{"thread_spawn":{{"parent_thread_id":"{parent}","depth":1}}}}}}}}}}"#
        ) + "\n"
    }

    fn codex_turn_started(ts: &str, turn: &str) -> String {
        format!(
            r#"{{"timestamp":"{ts}","type":"event_msg","payload":{{"type":"task_started","turn_id":"{turn}","model_context_window":1000}}}}"#
        ) + "\n"
    }

    fn codex_turn_context(ts: &str, turn: &str, model: &str) -> String {
        format!(
            r#"{{"timestamp":"{ts}","type":"turn_context","payload":{{"turn_id":"{turn}","model":"{model}","effort":"high"}}}}"#
        ) + "\n"
    }

    fn parent_rollout() -> String {
        codex_meta(PARENT, "codex_cli_rs")
            + &codex_turn_started("2026-10-01T10:00:00.500Z", PARENT_TURN)
            + &codex_turn_context("2026-10-01T10:00:01.000Z", PARENT_TURN, "gpt-5.5")
            + &codex_tokens("2026-10-01T10:00:03.000Z", (100, 60, 10, 0), (100, 60, 10, 0))
            + &codex_tokens("2026-10-01T10:05:00.000Z", (300, 160, 30, 0), (200, 100, 20, 0))
    }

    /// The child replays the parent's turn with regenerated timestamps, then
    /// runs its own turn; its counters continue from the parent's.
    fn child_rollout() -> String {
        codex_fork_meta(CHILD, PARENT)
            + &codex_turn_started("2026-10-01T11:08:41.346Z", PARENT_TURN)
            + &codex_turn_context("2026-10-01T11:08:41.346Z", PARENT_TURN, "gpt-5.5")
            + &codex_tokens("2026-10-01T11:08:41.347Z", (100, 60, 10, 0), (100, 60, 10, 0))
            + &codex_tokens("2026-10-01T11:08:41.347Z", (300, 160, 30, 0), (200, 100, 20, 0))
            + &codex_turn_started("2026-10-01T11:08:41.381Z", CHILD_TURN)
            + &codex_turn_context("2026-10-01T11:08:42.000Z", CHILD_TURN, "gpt-5.5")
            + &codex_tokens("2026-10-01T11:09:00.000Z", (450, 210, 35, 0), (150, 50, 5, 0))
    }

    fn rollout_path(fixture: &Fixture, id: &str) -> PathBuf {
        fixture
            .home()
            .join(format!(".codex/sessions/2026/10/01/rollout-2026-10-01T10-00-00-{id}.jsonl"))
    }

    /// (requests in the 10:00 bucket, requests in the 11:00 bucket, totals)
    fn fork_shape(fixture: &Fixture) -> (i64, i64, [i64; 8]) {
        let rows = fixture.rows_by(BUCKET_HOUR_MS);
        let at = |hour: &str| {
            let hour = parse_timestamp_ms(hour).unwrap();
            rows.iter()
                .filter(|row| row.hour == hour)
                .map(|row| row.requests)
                .sum::<i64>()
        };
        (
            at("2026-10-01T10:00:00Z"),
            at("2026-10-01T11:00:00Z"),
            fixture.totals(),
        )
    }

    const FORK_TOTALS: [i64; 8] = [240, 210, 0, 0, 35, 0, 3, 0];

    #[test]
    fn fork_replay_counts_once_parent_first() {
        let fixture = Fixture::new();
        write(&rollout_path(&fixture, PARENT), &parent_rollout());
        assert_eq!(fixture.scan().records_added, 2);
        write(&rollout_path(&fixture, CHILD), &child_rollout());
        assert_eq!(fixture.scan().records_added, 1);
        let (ten, eleven, totals) = fork_shape(&fixture);
        assert_eq!((ten, eleven), (2, 1));
        assert_eq!(totals[..7], FORK_TOTALS[..7]);
    }

    #[test]
    fn fork_replay_counts_once_child_first_and_parent_wins_the_time() {
        let fixture = Fixture::new();
        write(&rollout_path(&fixture, CHILD), &child_rollout());
        // Parent never seen: the replayed requests still count, once, at the
        // fork time (the only time this transcript knows).
        assert_eq!(fixture.scan().records_added, 3);
        let (ten, eleven, totals) = fork_shape(&fixture);
        assert_eq!((ten, eleven), (0, 3));
        assert_eq!(totals[..7], FORK_TOTALS[..7]);
        // Sessions: the replayed requests belong to the parent.
        assert_eq!(fixture.rows_by(BUCKET_HOUR_MS)[0].sessions, 2);
        // The parent shows up later: no new requests, original times win.
        write(&rollout_path(&fixture, PARENT), &parent_rollout());
        assert_eq!(fixture.scan().records_added, 0);
        let (ten, eleven, totals) = fork_shape(&fixture);
        assert_eq!((ten, eleven), (2, 1));
        assert_eq!(totals[..7], FORK_TOTALS[..7]);
        // And a rebuild does not let the replay take the time back.
        fixture.scan_with(true);
        assert_eq!(fork_shape(&fixture).0, 2);
        assert_eq!(fixture.totals()[..7], FORK_TOTALS[..7]);
    }

    #[test]
    fn fork_replay_counts_once_in_one_scan_and_without_the_parent() {
        let fixture = Fixture::new();
        write(&rollout_path(&fixture, PARENT), &parent_rollout());
        write(&rollout_path(&fixture, CHILD), &child_rollout());
        assert_eq!(fixture.scan().records_added, 3);
        assert_eq!(fork_shape(&fixture).0, 2);
        // The parent transcript is deleted: nothing is lost or doubled, even
        // after a rebuild re-reads the child.
        fs::remove_file(rollout_path(&fixture, PARENT)).unwrap();
        fixture.scan_with(true);
        let (ten, eleven, totals) = fork_shape(&fixture);
        assert_eq!((ten, eleven), (2, 1));
        assert_eq!(totals[..7], FORK_TOTALS[..7]);
    }

    // --- Counter resets (finding 5) ----------------------------------------

    #[test]
    fn codex_counter_reset_keeps_a_repeated_tuple() {
        let fixture = Fixture::new();
        let id = "019f8fec-ed60-7832-92db-75e6d6fa47b2";
        let text = codex_meta(id, "codex_cli_rs")
            + &codex_turn_started("2026-10-01T10:00:00.000Z", "019f8fec-ee00-7000-8000-000000000001")
            + &codex_turn("gpt-5.5")
            + &codex_tokens("2026-10-01T10:00:03.000Z", (100, 60, 10, 0), (100, 60, 10, 0))
            + &codex_tokens("2026-10-01T10:05:00.000Z", (300, 160, 30, 0), (200, 100, 20, 0))
            // Resumed: counters restart and the first response happens to
            // match the session's very first one.
            + &codex_turn_started("2026-10-02T09:00:00.000Z", "019f9000-0000-7000-8000-000000000002")
            + &codex_tokens("2026-10-02T09:00:03.000Z", (100, 60, 10, 0), (100, 60, 10, 0))
            // A rate-limit refresh repeating it still collapses.
            + &codex_tokens("2026-10-02T09:00:04.000Z", (100, 60, 10, 0), (100, 60, 10, 0));
        write(&rollout_path(&fixture, id), &text);
        assert_eq!(fixture.scan().records_added, 3);
        assert_eq!(fixture.totals()[6], 3);
        assert_eq!(fixture.totals()[..5], [180, 220, 0, 0, 40]);
    }

    // --- Claude cache-write TTL (finding 4) --------------------------------

    fn claude_write_line(id: &str, total: i64, split: Option<(i64, i64)>, out: i64) -> String {
        let split = split
            .map(|(w5, w1)| {
                format!(
                    r#","cache_creation":{{"ephemeral_5m_input_tokens":{w5},"ephemeral_1h_input_tokens":{w1}}}"#
                )
            })
            .unwrap_or_default();
        format!(
            r#"{{"type":"assistant","timestamp":"2026-12-06T21:12:36.888Z","requestId":"req_{id}","sessionId":"s1","entrypoint":"cli","message":{{"id":"{id}","model":"claude-opus-5-5","usage":{{"input_tokens":3,"cache_creation_input_tokens":{total},"cache_read_input_tokens":0,"output_tokens":{out}{split}}}}}}}"#
        ) + "\n"
    }

    #[test]
    fn claude_cache_write_counts_once_across_ttl_buckets() {
        let fixture = Fixture::new();
        let projects = fixture.home().join(".claude/projects/p");
        // Same file: an early streamed copy without the split, then the
        // final copy with it.
        write(
            &projects.join("a.jsonl"),
            &(claude_write_line("m1", 100, None, 1) + &claude_write_line("m1", 100, Some((0, 100)), 9)),
        );
        // Across files (merged in the database), in both orders.
        write(&projects.join("b.jsonl"), &claude_write_line("m2", 100, None, 1));
        write(&projects.join("c.jsonl"), &claude_write_line("m2", 100, Some((0, 100)), 9));
        write(&projects.join("d.jsonl"), &claude_write_line("m3", 100, Some((0, 100)), 9));
        fixture.scan();
        write(&projects.join("e.jsonl"), &claude_write_line("m3", 100, None, 1));
        fixture.scan();
        // A split that leaves part of the total unresolved: the rest is 5m.
        write(&projects.join("f.jsonl"), &claude_write_line("m4", 100, Some((30, 20)), 1));
        fixture.scan();
        let totals = fixture.totals();
        assert_eq!((totals[2], totals[3]), (80, 320));
        assert_eq!(totals[6], 4);
        let record = claude_record(
            claude_write_line("m4", 100, Some((30, 20)), 1).trim_end().as_bytes(),
            "",
        )
        .unwrap();
        assert_eq!((resolved_write_5m(&record), record.cache_write_1h), (80, 20));
    }

    // --- Rewrites (finding 3) ----------------------------------------------

    fn set_mtime(path: &Path, time: SystemTime) {
        fs::OpenOptions::new()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(time)
            .unwrap();
    }

    #[test]
    fn same_size_rewrite_with_same_head_is_reread() {
        let fixture = Fixture::new();
        let id = "01a10c4c-7881-7b40-907d-260a0a4cea71";
        let path = rollout_path(&fixture, id);
        // A head longer than the 4 KiB fingerprint.
        let head = format!(
            r#"{{"timestamp":"2026-10-01T10:00:00.000Z","type":"session_meta","payload":{{"id":"{id}","originator":"codex_cli_rs","model_provider":"openai","base_instructions":{{"text":"{}"}}}}}}"#,
            "x".repeat(6000)
        ) + "\n"
            + &codex_turn("gpt-5.5");
        let one = codex_tokens("2026-10-01T10:00:03.000Z", (100, 60, 10, 0), (100, 60, 10, 0));
        let two = codex_tokens("2026-10-01T10:00:03.000Z", (200, 60, 10, 0), (200, 60, 10, 0));
        assert_eq!(one.len(), two.len());
        write(&path, &(head.clone() + &one));
        assert_eq!(fixture.scan().records_added, 1);
        let before = fs::metadata(&path).unwrap().modified().unwrap();
        write(&path, &(head + &two));
        set_mtime(&path, before + Duration::from_secs(5));
        assert_eq!(fixture.scan().records_added, 1);
        // The replaced row stays (the index never forgets usage).
        assert_eq!(fixture.totals()[6], 2);
    }

    #[cfg(unix)]
    #[test]
    fn replaced_file_with_same_size_and_mtime_is_reread() {
        let fixture = Fixture::new();
        let id = "01a10c4c-7881-7b40-907d-260a0a4cea71";
        let path = rollout_path(&fixture, id);
        let head = codex_meta(id, "codex_cli_rs") + &codex_turn("gpt-5.5");
        write(
            &path,
            &(head.clone()
                + &codex_tokens("2026-10-01T10:00:03.000Z", (100, 60, 10, 0), (100, 60, 10, 0))),
        );
        assert_eq!(fixture.scan().records_added, 1);
        let mtime = fs::metadata(&path).unwrap().modified().unwrap();
        // Written elsewhere, given the same mtime, and renamed over it.
        let staged = path.with_extension("tmp");
        write(
            &staged,
            &(head + &codex_tokens("2026-10-01T10:00:03.000Z", (200, 60, 10, 0), (200, 60, 10, 0))),
        );
        set_mtime(&staged, mtime);
        fs::rename(&staged, &path).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), mtime);
        assert_eq!(fixture.scan().records_added, 1);
    }

    // --- Compressed rollouts (finding 7) -----------------------------------

    fn zst_path(fixture: &Fixture, id: &str) -> PathBuf {
        fixture
            .home()
            .join(format!(".codex/archived_sessions/rollout-2026-10-01T10-00-00-{id}.jsonl.zst"))
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_archive_is_retried_once_readable() {
        use std::os::unix::fs::PermissionsExt;
        let fixture = Fixture::new();
        let id = "01a20000-0000-7000-8000-000000000001";
        let path = zst_path(&fixture, id);
        let text = codex_meta(id, "codex_cli_rs")
            + &codex_turn("gpt-5.5")
            + &codex_tokens("2026-10-01T10:00:03.000Z", (100, 60, 10, 0), (100, 60, 10, 0));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, zstd::stream::encode_all(text.as_bytes(), 3).unwrap()).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
        if File::open(&path).is_ok() {
            // Running with privileges that ignore file modes.
            return;
        }
        let summary = fixture.scan();
        assert_eq!((summary.files_failed, summary.records_added), (1, 0));
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        let summary = fixture.scan();
        assert_eq!((summary.files_failed, summary.records_added), (0, 1));
    }

    #[test]
    fn corrupt_archive_is_remembered_until_it_changes() {
        let fixture = Fixture::new();
        let id = "01a20000-0000-7000-8000-000000000002";
        let path = zst_path(&fixture, id);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"this is not zstd at all").unwrap();
        let summary = fixture.scan();
        assert_eq!((summary.files_parsed, summary.files_failed), (1, 1));
        let summary = fixture.scan();
        assert_eq!((summary.files_parsed, summary.files_failed), (0, 0));
        let text = codex_meta(id, "codex_cli_rs")
            + &codex_tokens("2026-10-01T10:00:03.000Z", (100, 60, 10, 0), (100, 60, 10, 0));
        fs::write(&path, zstd::stream::encode_all(text.as_bytes(), 3).unwrap()).unwrap();
        assert_eq!(fixture.scan().records_added, 1);
    }

    // --- Non-destructive rebuild (finding 2) -------------------------------

    #[test]
    fn rebuild_keeps_rows_it_cannot_rederive() {
        let fixture = Fixture::new();
        let path = fixture.home().join(".claude/projects/p/a.jsonl");
        let one = claude_line("m1", "r1", "2026-12-01T00:00:00Z", 1, 2, 3, 4, 5);
        let two = claude_line("m2", "r2", "2026-12-01T00:10:00Z", 1, 2, 3, 4, 5);
        write(&path, &(one.clone() + &two));
        fixture.scan();
        assert_eq!(fixture.totals()[6], 2);
        // Truncated in place: m2 can no longer be re-derived, so it stays.
        write(&path, &one);
        fixture.scan_with(true);
        assert_eq!(fixture.totals()[6], 2);
        // A row the intact file no longer yields (an older derivation) goes.
        let connection = open_db(&fixture.db).unwrap();
        let file: i64 = connection
            .query_row("SELECT id FROM files WHERE path LIKE '%a.jsonl'", [], |row| {
                row.get(0)
            })
            .unwrap();
        connection
            .execute(
                "INSERT INTO records (key, ts, dim, session, file, uncached, cache_read,
                   cache_write_5m, cache_write_1h, output, reasoning)
                 SELECT X'00112233445566778899AABBCCDDEEFF', ts, dim, session, ?1, 1, 1, 1, 1, 1, 0
                 FROM records LIMIT 1",
                params![file],
            )
            .unwrap();
        drop(connection);
        assert_eq!(fixture.totals()[6], 3);
        fixture.scan_with(true);
        assert_eq!(fixture.totals()[6], 2);
    }

    #[cfg(unix)]
    #[test]
    fn rebuild_keeps_rows_of_unreadable_files() {
        use std::os::unix::fs::PermissionsExt;
        let fixture = Fixture::new();
        let path = fixture.home().join(".claude/projects/p/a.jsonl");
        write(&path, &claude_line("m1", "r1", "2026-12-01T00:00:00Z", 1, 2, 3, 4, 5));
        fixture.scan();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
        if File::open(&path).is_ok() {
            return;
        }
        assert_eq!(fixture.scan_with(true).files_failed, 1);
        assert_eq!(fixture.totals()[6], 1);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    }

    const V1_SCHEMA: &str = "
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, source TEXT NOT NULL,
      size INTEGER NOT NULL DEFAULT -1, mtime INTEGER NOT NULL DEFAULT -1,
      offset INTEGER NOT NULL DEFAULT 0, head_len INTEGER NOT NULL DEFAULT 0,
      head_hash INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT '',
      failed INTEGER NOT NULL DEFAULT 0, missing INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE dims (id INTEGER PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL,
      client TEXT NOT NULL, tier TEXT NOT NULL, UNIQUE (provider, model, client, tier));
    CREATE TABLE sessions (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
    CREATE TABLE records (key BLOB PRIMARY KEY, ts INTEGER NOT NULL, dim INTEGER NOT NULL,
      session INTEGER NOT NULL, file INTEGER NOT NULL, uncached INTEGER NOT NULL,
      cache_read INTEGER NOT NULL, cache_write_5m INTEGER NOT NULL,
      cache_write_1h INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX records_ts ON records (ts);
    INSERT INTO dims VALUES (1, 'openai', 'gpt-5.5', 'codex_cli_rs', ''),
      (2, 'claude', 'claude-opus-5-5', 'cli', 'standard');
    INSERT INTO sessions VALUES (1, 'v1-session');
    PRAGMA user_version = 1;
    ";

    #[test]
    fn v1_index_migrates_without_losing_or_doubling_history() {
        let fixture = Fixture::new();
        let id = "01a10c4c-7881-7b40-907d-260a0a4cea71";
        // The rollout now lives in archived_sessions; v1 indexed it under its
        // old path, which is gone.
        let archived = fixture
            .home()
            .join(format!(".codex/archived_sessions/rollout-2026-10-01T10-00-00-{id}.jsonl"));
        let events = [
            ("2026-10-01T10:00:03.000Z", (100, 60, 10, 0), (100, 60, 10, 0)),
            ("2026-10-01T10:05:00.000Z", (300, 160, 30, 0), (200, 100, 20, 0)),
        ];
        let mut text = codex_meta(id, "codex_cli_rs") + &codex_turn("gpt-5.5");
        for (ts, total, last) in events {
            text += &codex_tokens(ts, total, last);
        }
        write(&archived, &text);
        let claude = fixture.home().join(".claude/projects/p/a.jsonl");
        write(&claude, &claude_write_line("m1", 100, Some((0, 100)), 9));

        let connection = Connection::open(&fixture.db).unwrap();
        connection.execute_batch(V1_SCHEMA).unwrap();
        connection
            .execute(
                "INSERT INTO files (id, path, source) VALUES (1, '/gone/rollout.jsonl', 'codex'),
                   (2, ?1, 'claude')",
                params![claude.to_string_lossy()],
            )
            .unwrap();
        let usage = |values: (i64, i64, i64, i64)| CodexUsage {
            input_tokens: values.0,
            cached_input_tokens: values.1,
            output_tokens: values.2,
            reasoning_output_tokens: values.3,
            total_tokens: values.0 + values.2,
            ..CodexUsage::default()
        };
        let insert = |key: [u8; 16], ts: i64, dim: i64, file: i64, row: [i64; 6]| {
            connection
                .execute(
                    "INSERT INTO records VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![&key[..], ts, dim, file, row[0], row[1], row[2], row[3], row[4], row[5]],
                )
                .unwrap();
        };
        for (ts, total, last) in events {
            let key = codex_key(
                b"codex",
                id,
                None,
                &format!("{:?}", usage(total).fields()),
                &format!("{:?}", usage(last).fields()),
            );
            let last = usage(last);
            insert(
                key,
                parse_timestamp_ms(ts).unwrap(),
                1,
                1,
                [
                    last.input_tokens - last.cached_input_tokens,
                    last.cached_input_tokens,
                    0,
                    0,
                    last.output_tokens,
                    0,
                ],
            );
        }
        // Usage from a transcript that no longer exists anywhere.
        insert([7; 16], parse_timestamp_ms("2026-09-01T00:00:00Z").unwrap(), 1, 1, [1000, 0, 0, 0, 10, 0]);
        // A Claude row inflated by the old per-channel merge (100 counted as
        // both 5m and 1h).
        insert(
            record_key(&[b"claude", b"m1", b"req_m1"]),
            parse_timestamp_ms("2026-12-06T21:12:36.888Z").unwrap(),
            2,
            2,
            [3, 0, 100, 100, 9, 0],
        );

        drop(connection);

        fixture.scan();
        let totals = fixture.totals();
        // 2 Codex requests (not 4), the vanished one, and the Claude one.
        assert_eq!(totals[6], 4);
        assert_eq!(totals[..5], [1000 + 40 + 100 + 3, 160, 0, 100, 10 + 30 + 9]);
        let connection = open_read(&fixture.db).unwrap();
        let application_id: i64 = connection
            .query_row("PRAGMA application_id", [], |row| row.get(0))
            .unwrap();
        assert_eq!(application_id, APPLICATION_ID);
        assert_eq!(meta_get(&connection, "reset_pending").unwrap(), None);
        // Later scans are incremental again.
        assert_eq!(fixture.scan().files_parsed, 0);
        assert_eq!(fixture.totals(), totals);
    }

    // --- Database safety (finding 8) ---------------------------------------

    fn journal_mode(path: &Path) -> String {
        Connection::open(path)
            .unwrap()
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn foreign_and_newer_databases_are_left_untouched() {
        let dir = TempDir::new();
        let other = dir.0.join("other.sqlite3");
        {
            let connection = Connection::open(&other).unwrap();
            connection
                .execute_batch("CREATE TABLE important (x); INSERT INTO important VALUES (42); PRAGMA user_version = 7;")
                .unwrap();
        }
        assert!(open_db(&other).is_err());
        assert!(open_read(&other).is_none());
        assert_eq!(journal_mode(&other), "delete");
        let kept: i64 = Connection::open(&other)
            .unwrap()
            .query_row("SELECT x FROM important", [], |row| row.get(0))
            .unwrap();
        assert_eq!(kept, 42);

        let newer = dir.0.join("newer.sqlite3");
        Connection::open(&newer)
            .unwrap()
            .execute_batch(&format!(
                "CREATE TABLE t (x); PRAGMA application_id = {APPLICATION_ID}; PRAGMA user_version = 99;"
            ))
            .unwrap();
        let error = open_db(&newer).unwrap_err();
        assert!(error.contains("newer"), "{error}");
        assert_eq!(journal_mode(&newer), "delete");
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_database_is_refused() {
        let dir = TempDir::new();
        let target = dir.0.join("target.sqlite3");
        Connection::open(&target)
            .unwrap()
            .execute_batch("CREATE TABLE important (x); PRAGMA user_version = 1;")
            .unwrap();
        let link = dir.0.join("usage-index.sqlite3");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(open_db(&link).is_err());
        assert!(open_read(&link).is_none());
        assert_eq!(journal_mode(&target), "delete");
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        // Even an empty target is not initialised through the link.
        let empty = dir.0.join("empty.sqlite3");
        fs::write(&empty, b"").unwrap();
        let link2 = dir.0.join("link2.sqlite3");
        std::os::unix::fs::symlink(&empty, &link2).unwrap();
        assert!(open_db(&link2).is_err());
        assert_eq!(fs::metadata(&empty).unwrap().len(), 0);
    }

    // --- Query (finding 6 / contract) --------------------------------------

    #[test]
    fn query_buckets_default_to_fifteen_minutes() {
        let fixture = Fixture::new();
        let path = fixture.home().join(".claude/projects/p/a.jsonl");
        write(
            &path,
            &(claude_line("m1", "r1", "2026-12-01T10:05:00Z", 1, 2, 3, 4, 5)
                + &claude_line("m2", "r2", "2026-12-01T10:20:00Z", 1, 2, 3, 4, 5)),
        );
        fixture.scan();
        let quarter = fixture.rows();
        assert_eq!(
            quarter.iter().map(|row| row.hour).collect::<Vec<_>>(),
            vec![
                parse_timestamp_ms("2026-12-01T10:00:00Z").unwrap(),
                parse_timestamp_ms("2026-12-01T10:15:00Z").unwrap()
            ]
        );
        assert!(quarter.iter().all(|row| row.provider == "claude" && row.model == "claude-opus-5-5"));
        let hourly = fixture.rows_by(BUCKET_HOUR_MS);
        assert_eq!((hourly.len(), hourly[0].requests), (1, 2));
        assert_eq!(bucket_ms(None), BUCKET_15_MIN_MS);
        assert_eq!(bucket_ms(Some(3_600_000.0)), BUCKET_HOUR_MS);
        assert_eq!(bucket_ms(Some(60_000.0)), BUCKET_15_MIN_MS);
        // Lower bound is inclusive at whole ms.
        let from = parse_timestamp_ms("2026-12-01T10:20:00Z").unwrap();
        let connection = open_read(&fixture.db).unwrap();
        assert_eq!(query_rows(&connection, from, i64::MAX, BUCKET_15_MIN_MS).unwrap().len(), 1);
        assert_eq!(query_rows(&connection, from + 1, i64::MAX, BUCKET_15_MIN_MS).unwrap().len(), 0);
    }

    /// Scans the real transcripts on this machine into a temporary database.
    /// `cargo test --lib usage_index::tests::real_data -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_data() {
        let home = env::var_os("HOME")
            .or_else(|| env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .unwrap();
        let app_data = env::var_os("USAGE_INDEX_APP_DATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("Library/Application Support/com.kiwi.harness"));
        let sources = source_specs(
            Some(&home),
            Some(&app_data),
            env::var_os("CLAUDE_CONFIG_DIR"),
            env::var_os("CODEX_HOME"),
        );
        let dir = TempDir::new();
        let db = dir.0.join("usage-index.sqlite3");
        let connection = open_db(&db).unwrap();
        let started = Instant::now();
        let full = run_scan(
            &connection,
            &sources,
            false,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        let full_time = started.elapsed();
        let started = Instant::now();
        let again = run_scan(
            &connection,
            &sources,
            false,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        let again_time = started.elapsed();
        println!("full scan: {full:?} in {full_time:?}");
        println!("incremental scan: {again:?} in {again_time:?}");
        // A rebuild re-derives every row; on unchanged transcripts it must
        // not change any total.
        let sums = |connection: &Connection| -> Vec<i64> {
            connection
                .query_row(
                    "SELECT COUNT(*), SUM(uncached), SUM(cache_read), SUM(cache_write_5m
                       + MAX(0, cache_write_total - cache_write_5m - cache_write_1h)),
                       SUM(cache_write_1h), SUM(output), SUM(reasoning) FROM records",
                    [],
                    |row| (0..7).map(|index| row.get::<_, i64>(index)).collect(),
                )
                .unwrap()
        };
        let before = sums(&connection);
        let started = Instant::now();
        let rebuilt = run_scan(&connection, &sources, true, &AtomicBool::new(false), |_| {}).unwrap();
        println!("rebuild: {rebuilt:?} in {:?}", started.elapsed());
        let after = sums(&connection);
        println!("rebuild totals before {before:?} after {after:?}");
        let stats = db_stats(&connection).unwrap();
        println!(
            "records {} skipped {} files {:?} earliest {:?} latest {:?}",
            stats.records,
            stats.skipped_files,
            stats.files_by_source,
            stats.earliest_at,
            stats.latest_at
        );
        let started = Instant::now();
        let rows = query_rows(&connection, i64::MIN, i64::MAX, BUCKET_HOUR_MS).unwrap();
        println!(
            "all-time query: {} rows in {:?}",
            rows.len(),
            started.elapsed()
        );
        let mut by_provider: HashMap<String, [i64; 7]> = HashMap::new();
        let mut by_client: HashMap<(String, String), [i64; 7]> = HashMap::new();
        for row in &rows {
            let values = [
                row.uncached_input,
                row.cache_read,
                row.cache_write5m,
                row.cache_write1h,
                row.output,
                row.reasoning_output,
                row.requests,
            ];
            for target in [
                by_provider.entry(row.provider.clone()).or_default(),
                by_client
                    .entry((row.provider.clone(), row.client.clone()))
                    .or_default(),
            ] {
                for (slot, value) in target.iter_mut().zip(values) {
                    *slot += value;
                }
            }
        }
        println!("[uncached, cacheRead, write5m, write1h, output, reasoning, requests] total");
        for (provider, values) in &by_provider {
            println!(
                "provider {provider}: {values:?} total {}",
                values[..5].iter().sum::<i64>()
            );
        }
        let mut clients: Vec<_> = by_client.into_iter().collect();
        clients.sort();
        for ((provider, client), values) in clients {
            println!(
                "client {provider}/{client}: {values:?} total {}",
                values[..5].iter().sum::<i64>()
            );
        }
        if let Ok(path) = env::var("USAGE_INDEX_KEEP_DB") {
            connection
                .execute_batch(&format!("VACUUM INTO '{}'", path.replace('\'', "''")))
                .unwrap();
        }
    }
}
