//! Native provider-event journal (engine boundary, wave 1 slice 1D).
//!
//! A bounded, in-memory, per-thread ring of the exact Claude and Cursor event
//! envelopes Rust emits to the webviews. Provider processes are owned by Rust
//! and keep running when the page reloads; without this journal, everything
//! they say while no listener is attached is lost. Renderer recovery replays
//! entries after a transcript's last applied position.
//!
//! Positions. Each thread ring gets a fresh `journalEpoch` (a v4 UUID) when it
//! is created in this process, and every envelope recorded in it a gap-free
//! `journalSeq` starting at 1. The same two fields are added to the emitted
//! envelope: at the top level for `claude-event` / `cursor-event`, and on each
//! entry of a `claude-events` / `cursor-events` batch. Nothing else in the
//! payload changes. The TS routers destructure `threadId`, `turnId`,
//! `message` and (Cursor) `startRequestId` only. Intake owns the stamps.
//! A sequence number is only comparable within one epoch: a ring that is
//! evicted and later recreated, or a restarted app, starts a new epoch.
//!
//! What is recorded. Only provider-to-app messages: the journal sits at the
//! emit edge and nowhere else. App-to-provider traffic never passes through
//! it. Approval and question answers, including secret Cursor answers, travel
//! `claude_permission_respond` / `claude_control_error` -> `ClaudeTurn::write`
//! and `cursor_permission_respond` -> `CursorProcess::respond` ->
//! `write_value`, which write to the provider's stdin and never emit. Rust's
//! automatic answers (full access, read-only, unattended, theme tools) are
//! also stdin writes. The journal therefore holds exactly what the renderer
//! was sent, no more. If a provider later repeats an answer in its own output
//! (for example in a tool result), that repetition is provider output the
//! renderer already receives today, and it is journaled like any other event.
//!
//! Hot path. Each envelope is serialized once. The same string is emitted
//! with `emit_str` (byte-identical to what `emit` would have produced) and
//! kept as an `Arc<str>` in the ring. The global lock is taken twice per emit
//! for a handful of field updates (reserve a sequence, then record the
//! entry); serialization, eviction-free reads and the emit itself happen
//! outside it. A per-thread gate, held across reserve, record and emit, keeps
//! the wire order of one thread's events equal to its sequence order even
//! when two producers emit for the same thread (Cursor's stdout reader, its
//! stderr reader and its prompt tasks). Different threads never wait on each
//! other's gates. A missing journal state (unit tests, early startup) falls
//! back to the plain emit.
//!
//! Bounds. Per thread: 4,096 entries or 8 MiB, oldest entries dropped first.
//! Globally: 64 MiB and 256 rings. When over the global bound, whole rings
//! are evicted, settled threads first (the last recorded message was a
//! terminal `result`, `openkiwi_exit`, `openkiwi_error` or
//! `openkiwi_cutoff_uncertain`), least recently appended first. The settled
//! flag only orders eviction; a misclassified message cannot lose data that
//! the bounds would otherwise keep. A single envelope larger than the
//! per-thread byte bound still consumes its sequence number but is not kept,
//! so a read across it reports `truncated`.
//!
//! Reads. `provider_journal_read { threadId, after?, limit? }` returns the
//! entries strictly after `after` in sequence order, at most `limit`
//! (default 512, at most 4,096). `truncated` is true exactly when the returned
//! entries do not continue directly from the requested position: entries in
//! between were evicted, `after` names another epoch, or `after` is ahead of
//! the ring. Without `after`, the position is the start of the current epoch.
//! `provider_journal_position { threadId }` returns the ring's bounds. Both
//! return null for a thread with no ring.
//!
//! Codex is out of scope: App Server is the durable source of Codex history
//! and `server_requests` already keeps its request identities.
//!
//! Live check (needs a dev build; not run by the implementing agent). Start
//! `npm run desktop`, run a long Claude turn and a Cursor turn, then in the
//! main window's devtools console:
//!   const { invoke } = window.__TAURI_INTERNALS__;
//!   await invoke("provider_journal_position", { threadId: "<thread id>" });
//!   await invoke("provider_journal_read", { threadId: "<thread id>", limit: 5 });
//! Confirm `lastSeq` grows while the turn streams, each payload parses to the
//! envelope the renderer received (with `journalEpoch` / `journalSeq`), and a
//! read with `after: { epoch, seq: lastSeq - 3 }` returns the last three
//! entries with `truncated: false`. Watch the app's memory in Activity Monitor
//! (or Task Manager) during a long turn: the journal never holds more than
//! 8 MiB for one thread.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

pub const CLAUDE_EVENT: &str = "claude-event";
pub const CLAUDE_EVENTS: &str = "claude-events";
pub const CURSOR_EVENT: &str = "cursor-event";
pub const CURSOR_EVENTS: &str = "cursor-events";

/// Bookkeeping cost charged per entry and per ring on top of payload bytes,
/// so the byte bounds also cover the structures that hold the payloads.
const ENTRY_OVERHEAD: usize = 64;
const RING_OVERHEAD: usize = 256;
const DEFAULT_READ_LIMIT: usize = 512;

/// Message types after which a thread has no provider work in flight.
const TERMINAL_MESSAGE_TYPES: &[&str] = &["result", "openkiwi_exit", "openkiwi_error", "openkiwi_cutoff_uncertain"];

#[derive(Clone, Copy, Debug)]
pub struct JournalLimits {
    pub thread_entries: usize,
    pub thread_bytes: usize,
    pub total_bytes: usize,
    pub max_threads: usize,
}

impl JournalLimits {
    pub const DEFAULT: Self = Self {
        thread_entries: 4_096,
        thread_bytes: 8 * 1024 * 1024,
        total_bytes: 64 * 1024 * 1024,
        max_threads: 256,
    };
}

struct Entry {
    seq: u64,
    event: &'static str,
    payload: Arc<str>,
}

impl Entry {
    fn cost(&self) -> usize {
        self.payload.len() + ENTRY_OVERHEAD
    }
}

struct ThreadRing {
    epoch: Arc<str>,
    /// Highest sequence handed out by `reserve`.
    reserved: u64,
    /// Highest sequence recorded (kept or dropped by the bounds).
    last_seq: u64,
    entries: VecDeque<Entry>,
    bytes: usize,
    last_append: u64,
    settled: bool,
    gate: Arc<Mutex<()>>,
}

impl ThreadRing {
    fn new() -> Self {
        Self {
            epoch: Arc::from(uuid::Uuid::new_v4().to_string()),
            reserved: 0,
            last_seq: 0,
            entries: VecDeque::new(),
            bytes: 0,
            last_append: 0,
            settled: false,
            gate: Arc::new(Mutex::new(())),
        }
    }

    fn first_seq(&self) -> u64 {
        self.entries.front().map_or(self.last_seq + 1, |entry| entry.seq)
    }

    fn cost(thread_id: &str) -> usize {
        RING_OVERHEAD + thread_id.len()
    }
}

#[derive(Default)]
struct Inner {
    rings: HashMap<String, ThreadRing>,
    total_bytes: usize,
    clock: u64,
}

impl Inner {
    fn ring(&mut self, thread_id: &str) -> &mut ThreadRing {
        if !self.rings.contains_key(thread_id) {
            // A new ring counts as just appended, so another thread's
            // eviction cannot pick it before its first entry is recorded.
            self.clock += 1;
            let mut ring = ThreadRing::new();
            ring.last_append = self.clock;
            self.total_bytes += ThreadRing::cost(thread_id);
            self.rings.insert(thread_id.to_owned(), ring);
        }
        self.rings.get_mut(thread_id).expect("ring was just ensured")
    }

    fn remove(&mut self, thread_id: &str) {
        if let Some(ring) = self.rings.remove(thread_id) {
            self.total_bytes -= ring.bytes + ThreadRing::cost(thread_id);
        }
    }

    fn pop_front(&mut self, thread_id: &str) -> bool {
        let Some(ring) = self.rings.get_mut(thread_id) else { return false };
        let Some(entry) = ring.entries.pop_front() else { return false };
        ring.bytes -= entry.cost();
        self.total_bytes -= entry.cost();
        true
    }

    /// Evict until both global bounds hold. `current` is the thread being
    /// written; it is evicted only when it alone exceeds the bounds, and then
    /// only from its oldest entries, never as a whole ring.
    fn enforce_global(&mut self, limits: &JournalLimits, current: &str) {
        while self.total_bytes > limits.total_bytes || self.rings.len() > limits.max_threads {
            let victim = self
                .rings
                .iter()
                .filter(|(thread_id, _)| thread_id.as_str() != current)
                // Settled before active, then least recently appended.
                .min_by_key(|(_, ring)| (!ring.settled, ring.last_append))
                .map(|(thread_id, _)| thread_id.clone());
            match victim {
                Some(thread_id) => self.remove(&thread_id),
                None => {
                    if !self.pop_front(current) {
                        break;
                    }
                }
            }
        }
    }
}

/// Managed Tauri state. One journal per app process.
pub struct ProviderJournal {
    inner: Mutex<Inner>,
    limits: JournalLimits,
}

impl Default for ProviderJournal {
    fn default() -> Self {
        Self::with_limits(JournalLimits::DEFAULT)
    }
}

#[derive(Deserialize, Clone, Debug)]
pub struct JournalAfter {
    pub epoch: String,
    pub seq: u64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntryOut {
    pub seq: u64,
    /// `claude-event` or `cursor-event`: which router the payload belongs to.
    pub event: &'static str,
    /// The exact JSON text that was emitted for this envelope.
    pub payload: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JournalPage {
    pub epoch: String,
    pub first_seq: u64,
    pub last_seq: u64,
    pub entries: Vec<JournalEntryOut>,
    pub truncated: bool,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JournalBounds {
    pub epoch: String,
    /// Oldest retained sequence; `lastSeq + 1` when nothing is retained.
    pub first_seq: u64,
    pub last_seq: u64,
    pub settled: bool,
}

fn stamp(envelope: &mut Value, epoch: &str, seq: u64) {
    if let Some(object) = envelope.as_object_mut() {
        object.insert("journalEpoch".into(), Value::String(epoch.to_owned()));
        object.insert("journalSeq".into(), Value::from(seq));
    }
}

fn is_terminal(envelope: &Value) -> bool {
    envelope
        .get("message")
        .and_then(|message| message.get("type"))
        .and_then(Value::as_str)
        .is_some_and(|kind| TERMINAL_MESSAGE_TYPES.contains(&kind))
}

fn thread_of(envelope: &Value) -> Option<&str> {
    envelope.get("threadId").and_then(Value::as_str)
}

impl ProviderJournal {
    pub fn with_limits(limits: JournalLimits) -> Self {
        Self { inner: Mutex::new(Inner::default()), limits }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn gate(&self, thread_id: &str) -> Arc<Mutex<()>> {
        self.lock().ring(thread_id).gate.clone()
    }

    /// Hand out `count` consecutive sequence numbers. Call with `gate` (the
    /// thread's gate) held so reservation order is recording and emission
    /// order. None when the ring was evicted or replaced after the gate was
    /// fetched: that gate no longer orders this thread, so fetch it again.
    fn reserve(&self, thread_id: &str, gate: &Arc<Mutex<()>>, count: u64) -> Option<(Arc<str>, u64)> {
        let mut inner = self.lock();
        let ring = inner.ring(thread_id);
        if !Arc::ptr_eq(&ring.gate, gate) {
            return None;
        }
        let first = ring.reserved + 1;
        ring.reserved += count;
        Some((ring.epoch.clone(), first))
    }

    /// Drop a thread's ring, for a conversation that was deleted.
    pub fn forget(&self, thread_id: &str) {
        self.lock().remove(thread_id);
    }

    fn record(&self, thread_id: &str, epoch: &Arc<str>, entries: Vec<Entry>, settled: bool) {
        let limits = self.limits;
        let mut inner = self.lock();
        inner.clock += 1;
        let clock = inner.clock;
        let Some(ring) = inner.rings.get_mut(thread_id) else { return };
        // Evicted (and possibly recreated) since `reserve`: the emitted
        // envelope keeps its old epoch, which no current ring matches.
        if !Arc::ptr_eq(&ring.epoch, epoch) {
            return;
        }
        let mut added = 0;
        for entry in entries {
            ring.last_seq = entry.seq;
            added += entry.cost();
            ring.entries.push_back(entry);
        }
        ring.bytes += added;
        ring.last_append = clock;
        ring.settled = settled;
        inner.total_bytes += added;
        loop {
            let ring = &inner.rings[thread_id];
            if ring.entries.len() <= limits.thread_entries && ring.bytes <= limits.thread_bytes {
                break;
            }
            if !inner.pop_front(thread_id) {
                break;
            }
        }
        inner.enforce_global(&limits, thread_id);
    }

    /// Journal one envelope and hand its JSON text to `emit`. An envelope
    /// without a string `threadId` is emitted unchanged and not journaled.
    pub fn emit_single(&self, event: &'static str, mut envelope: Value, emit: impl FnOnce(String)) {
        let Some(thread_id) = thread_of(&envelope).map(str::to_owned) else {
            emit(envelope.to_string());
            return;
        };
        loop {
            let gate = self.gate(&thread_id);
            let _order = gate.lock().unwrap_or_else(PoisonError::into_inner);
            // Replaced since its gate was fetched: retry under the new gate.
            let Some((epoch, seq)) = self.reserve(&thread_id, &gate, 1) else { continue };
            stamp(&mut envelope, &epoch, seq);
            let settled = is_terminal(&envelope);
            let text = envelope.to_string();
            drop(envelope);
            let entry = Entry { seq, event, payload: Arc::from(text.as_str()) };
            self.record(&thread_id, &epoch, vec![entry], settled);
            emit(text);
            return;
        }
    }

    /// Journal a batch (one entry per envelope, consecutive sequences) and
    /// hand the batch's JSON array text to `emit`. `event` is the per-entry
    /// event name. Both readers only batch one thread's deltas; a batch that
    /// mixes threads or lacks thread ids is emitted unchanged, unjournaled.
    pub fn emit_batch(&self, event: &'static str, mut envelopes: Vec<Value>, emit: impl FnOnce(String)) {
        let thread_id = match envelopes.first().and_then(thread_of) {
            Some(first) if envelopes.iter().all(|envelope| thread_of(envelope) == Some(first)) => first.to_owned(),
            _ => {
                emit(Value::Array(envelopes).to_string());
                return;
            }
        };
        loop {
            let gate = self.gate(&thread_id);
            let _order = gate.lock().unwrap_or_else(PoisonError::into_inner);
            // Replaced since its gate was fetched: retry under the new gate.
            let Some((epoch, first)) = self.reserve(&thread_id, &gate, envelopes.len() as u64) else { continue };
            let settled = envelopes.last().is_some_and(is_terminal);
            let mut entries = Vec::with_capacity(envelopes.len());
            let mut length = 1;
            for (offset, envelope) in envelopes.iter_mut().enumerate() {
                let seq = first + offset as u64;
                stamp(envelope, &epoch, seq);
                let payload: Arc<str> = Arc::from(envelope.to_string());
                length += payload.len() + 1;
                entries.push(Entry { seq, event, payload });
            }
            drop(envelopes);
            let mut text = String::with_capacity(length);
            text.push('[');
            for (index, entry) in entries.iter().enumerate() {
                if index > 0 {
                    text.push(',');
                }
                text.push_str(&entry.payload);
            }
            text.push(']');
            self.record(&thread_id, &epoch, entries, settled);
            emit(text);
            return;
        }
    }

    pub fn bounds(&self, thread_id: &str) -> Option<JournalBounds> {
        let inner = self.lock();
        let ring = inner.rings.get(thread_id)?;
        Some(JournalBounds {
            epoch: ring.epoch.to_string(),
            first_seq: ring.first_seq(),
            last_seq: ring.last_seq,
            settled: ring.settled,
        })
    }

    pub fn read(&self, thread_id: &str, after: Option<&JournalAfter>, limit: Option<usize>) -> Option<JournalPage> {
        let limit = limit.unwrap_or(DEFAULT_READ_LIMIT).clamp(1, self.limits.thread_entries.max(1));
        // Clone only `Arc` handles under the lock; copy text outside it.
        let (epoch, first_seq, last_seq, truncated, picked) = {
            let inner = self.lock();
            let ring = inner.rings.get(thread_id)?;
            let first_seq = ring.first_seq();
            let (from, mut truncated) = match after {
                Some(after) if *after.epoch == *ring.epoch => (after.seq, after.seq > ring.last_seq),
                Some(_) => (0, true),
                None => (0, false),
            };
            truncated |= from + 1 < first_seq;
            let picked: Vec<(u64, &'static str, Arc<str>)> = ring
                .entries
                .iter()
                .skip_while(|entry| entry.seq <= from)
                .take(limit)
                .map(|entry| (entry.seq, entry.event, entry.payload.clone()))
                .collect();
            (ring.epoch.to_string(), first_seq, ring.last_seq, truncated, picked)
        };
        Some(JournalPage {
            epoch,
            first_seq,
            last_seq,
            truncated,
            entries: picked
                .into_iter()
                .map(|(seq, event, payload)| JournalEntryOut { seq, event, payload: payload.to_string() })
                .collect(),
        })
    }

    #[cfg(test)]
    fn total_bytes(&self) -> usize {
        self.lock().total_bytes
    }

    #[cfg(test)]
    fn ring_count(&self) -> usize {
        self.lock().rings.len()
    }
}

/// Emit a provider event to the webviews, journaling Claude and Cursor
/// envelopes on the way. Any other event, or an app without the journal
/// state, is emitted exactly as `app.emit` would.
pub fn emit_provider_event(app: &AppHandle, event: &str, payload: Value) {
    let Some(journal) = app.try_state::<ProviderJournal>() else {
        let _ = app.emit(event, payload);
        return;
    };
    let send = |text: String| {
        let _ = app.emit_str(event, text);
    };
    match (event, payload) {
        (CLAUDE_EVENT, payload) => journal.emit_single(CLAUDE_EVENT, payload, send),
        (CURSOR_EVENT, payload) => journal.emit_single(CURSOR_EVENT, payload, send),
        (CLAUDE_EVENTS, Value::Array(batch)) => journal.emit_batch(CLAUDE_EVENT, batch, send),
        (CURSOR_EVENTS, Value::Array(batch)) => journal.emit_batch(CURSOR_EVENT, batch, send),
        (_, payload) => {
            let _ = app.emit(event, payload);
        }
    }
}

#[tauri::command]
pub async fn provider_journal_read(
    state: State<'_, ProviderJournal>,
    thread_id: String,
    after: Option<JournalAfter>,
    limit: Option<usize>,
) -> Result<Option<JournalPage>, String> {
    Ok(state.read(&thread_id, after.as_ref(), limit))
}

#[tauri::command]
pub async fn provider_journal_position(
    state: State<'_, ProviderJournal>,
    thread_id: String,
) -> Result<Option<JournalBounds>, String> {
    Ok(state.bounds(&thread_id))
}

/// Bootstrap live turns, and turns that ended while the view was away. For
/// the latter require a durable *unfinished* position in this exact ring.
/// Never hydrate every conversation or infer a live owner from old output.
#[tauri::command]
pub async fn provider_journal_candidates(
    app: AppHandle, state: State<'_, ProviderJournal>, provider: String,
) -> Result<HashMap<String, String>, String> {
    use std::sync::atomic::Ordering;
    let (event, mut owners) = match provider.as_str() {
        "claude" => {
            let claude = app.state::<crate::ClaudeState>();
            let live = claude.turns.lock().await.iter()
                .filter(|(_, turn)| turn.alive.load(Ordering::Acquire))
                .map(|(id, turn)| (id.clone(), turn.turn_id.clone())).collect();
            (CLAUDE_EVENT, live)
        }
        "cursor" => (CURSOR_EVENT, crate::cursor::journal_owners(&app.state::<crate::CursorState>()).await),
        _ => return Err("Unknown local provider".into()),
    };
    let rings: Vec<_> = state.lock().rings.iter()
        .filter(|(id, ring)| !owners.contains_key(*id)
            && ring.entries.back().is_some_and(|entry| entry.event == event))
        .map(|(id, ring)| (id.clone(), ring.epoch.clone(), ring.last_seq)).collect();
    if rings.is_empty() { return Ok(owners); }
    let reader = crate::persistence::shared_state_db_reader(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let db = crate::persistence::lock_state_db(&reader)?;
        let mut query = db.prepare_cached(
            "SELECT thread_json FROM local_transcript_meta WHERE provider = ?1 AND thread_id = ?2"
        ).map_err(|err| format!("Could not read provider recovery metadata: {err}"))?;
        for (id, epoch, last) in rings {
            let Ok(raw) = query.query_row([&provider, &id], |row| row.get::<_, String>(0)) else { continue };
            let Ok(thread) = serde_json::from_str::<Value>(&raw) else { continue };
            let saved = &thread["_mythraJournal"];
            if saved["journalEpoch"].as_str() == Some(epoch.as_ref())
                && saved["journalSeq"].as_u64().is_some_and(|seq| seq < last)
            {
                if let Some(turn) = saved["turnId"].as_str() { owners.insert(id, turn.to_owned()); }
            }
        }
        Ok(owners)
    }).await.map_err(|err| format!("Could not discover interrupted provider turns: {err}"))?
}

/// Approvals do not travel in transcript snapshots. Only expose requests
/// the native process still owns. Never replay a historic control response.
#[tauri::command]
pub async fn provider_journal_requests(
    app: AppHandle, provider: String, thread_id: String, turn_id: String,
) -> Result<Vec<Value>, String> {
    use std::sync::atomic::Ordering;
    match provider.as_str() {
        "cursor" => Ok(crate::cursor::journal_requests(
            &app.state::<crate::CursorState>(), &thread_id, &turn_id,
        ).await),
        "claude" => {
            let state = app.state::<crate::ClaudeState>();
            let Some(turn) = state.turns.lock().await.get(&thread_id).cloned() else { return Ok(vec![]) };
            if turn.turn_id != turn_id || !turn.alive.load(Ordering::Acquire) { return Ok(vec![]); }
            let pending = turn.control_requests.lock().await;
            let requests = turn.remote_requests.lock().await;
            Ok(pending.iter().filter_map(|id| {
                let request = requests.get(id)?;
                Some(serde_json::json!({ "type": "control_request", "request_id": id, "request": request }))
            }).collect())
        }
        _ => Err("Unknown local provider".into()),
    }
}

#[cfg(test)]
mod provider_journal_tests {
    use super::*;
    use serde_json::json;

    fn envelope(thread: &str, kind: &str, text: &str) -> Value {
        json!({ "threadId": thread, "turnId": "turn-1", "message": { "type": kind, "text": text } })
    }

    fn single(journal: &ProviderJournal, thread: &str, kind: &str, text: &str) -> Value {
        let mut out = None;
        journal.emit_single(CLAUDE_EVENT, envelope(thread, kind, text), |text| out = Some(text));
        serde_json::from_str(&out.expect("emitted")).expect("valid JSON")
    }

    fn seqs(page: &JournalPage) -> Vec<u64> {
        page.entries.iter().map(|entry| entry.seq).collect()
    }

    fn after(page_epoch: &str, seq: u64) -> JournalAfter {
        JournalAfter { epoch: page_epoch.to_owned(), seq }
    }

    #[test]
    fn provider_journal_stamps_emitted_payload_and_keeps_the_rest() {
        let journal = ProviderJournal::default();
        let original = envelope("t", "assistant", "hi");
        let emitted = single(&journal, "t", "assistant", "hi");
        let bounds = journal.bounds("t").unwrap();
        assert_eq!(emitted["journalSeq"], json!(1));
        assert_eq!(emitted["journalEpoch"], json!(bounds.epoch));
        let mut stripped = emitted.clone();
        stripped.as_object_mut().unwrap().remove("journalSeq");
        stripped.as_object_mut().unwrap().remove("journalEpoch");
        assert_eq!(stripped, original);
        // The journal keeps exactly the text that was emitted.
        let page = journal.read("t", None, None).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&page.entries[0].payload).unwrap(), emitted);
        assert_eq!(page.entries[0].event, CLAUDE_EVENT);
    }

    #[test]
    fn provider_journal_sequences_are_gap_free_across_singles_and_batches() {
        let journal = ProviderJournal::default();
        single(&journal, "t", "system", "a");
        let mut batch_text = None;
        journal.emit_batch(
            CURSOR_EVENT,
            vec![envelope("t", "notification", "b"), envelope("t", "notification", "c")],
            |text| batch_text = Some(text),
        );
        let batch: Vec<Value> = serde_json::from_str(&batch_text.unwrap()).unwrap();
        assert_eq!(batch.iter().map(|entry| entry["journalSeq"].as_u64().unwrap()).collect::<Vec<_>>(), vec![2, 3]);
        assert_eq!(batch[0]["message"]["text"], json!("b"));
        single(&journal, "t", "result", "d");
        let page = journal.read("t", None, None).unwrap();
        assert_eq!(seqs(&page), vec![1, 2, 3, 4]);
        assert_eq!((page.first_seq, page.last_seq, page.truncated), (1, 4, false));
        assert_eq!(page.entries[1].event, CURSOR_EVENT);
        // Threads are sequenced independently.
        assert_eq!(single(&journal, "other", "system", "x")["journalSeq"], json!(1));
    }

    #[test]
    fn provider_journal_reads_strictly_after_a_position_with_limits() {
        let journal = ProviderJournal::default();
        for index in 0..10 {
            single(&journal, "t", "assistant", &index.to_string());
        }
        let epoch = journal.bounds("t").unwrap().epoch;
        let page = journal.read("t", Some(&after(&epoch, 6)), None).unwrap();
        assert_eq!(seqs(&page), vec![7, 8, 9, 10]);
        assert!(!page.truncated);
        let page = journal.read("t", Some(&after(&epoch, 2)), Some(3)).unwrap();
        assert_eq!(seqs(&page), vec![3, 4, 5]);
        assert_eq!(page.last_seq, 10);
        let page = journal.read("t", Some(&after(&epoch, 10)), None).unwrap();
        assert!(page.entries.is_empty() && !page.truncated);
        // A position ahead of the ring cannot be continued.
        assert!(journal.read("t", Some(&after(&epoch, 11)), None).unwrap().truncated);
        // Another epoch restarts from the oldest retained entry, truncated.
        let page = journal.read("t", Some(&after("stale", 4)), None).unwrap();
        assert_eq!(seqs(&page).first(), Some(&1));
        assert!(page.truncated);
        assert!(journal.read("missing", None, None).is_none());
        assert!(journal.bounds("missing").is_none());
    }

    #[test]
    fn provider_journal_per_thread_entry_bound_drops_oldest_and_reports_truncation() {
        let journal = ProviderJournal::with_limits(JournalLimits { thread_entries: 4, ..JournalLimits::DEFAULT });
        for index in 0..7 {
            single(&journal, "t", "assistant", &index.to_string());
        }
        let bounds = journal.bounds("t").unwrap();
        assert_eq!((bounds.first_seq, bounds.last_seq), (4, 7));
        let epoch = bounds.epoch;
        let page = journal.read("t", Some(&after(&epoch, 1)), None).unwrap();
        assert_eq!(seqs(&page), vec![4, 5, 6, 7]);
        assert!(page.truncated);
        // Exactly at the boundary nothing is missing.
        let page = journal.read("t", Some(&after(&epoch, 3)), None).unwrap();
        assert_eq!(seqs(&page), vec![4, 5, 6, 7]);
        assert!(!page.truncated);
        assert!(journal.read("t", None, None).unwrap().truncated);
    }

    #[test]
    fn provider_journal_byte_bounds_hold_and_oversize_entries_keep_their_seq() {
        let limits = JournalLimits { thread_bytes: 2_000, total_bytes: 1 << 30, ..JournalLimits::DEFAULT };
        let journal = ProviderJournal::with_limits(limits);
        for _ in 0..50 {
            single(&journal, "t", "assistant", &"x".repeat(300));
            let inner = journal.lock();
            assert!(inner.rings["t"].bytes <= limits.thread_bytes);
        }
        let before = journal.bounds("t").unwrap();
        let emitted = single(&journal, "t", "assistant", &"y".repeat(5_000));
        assert_eq!(emitted["journalSeq"], json!(before.last_seq + 1));
        let bounds = journal.bounds("t").unwrap();
        assert_eq!(bounds.last_seq, before.last_seq + 1);
        assert_eq!(bounds.first_seq, bounds.last_seq + 1, "oversize entry is not retained");
        let page = journal.read("t", Some(&after(&bounds.epoch, before.last_seq)), None).unwrap();
        assert!(page.entries.is_empty() && page.truncated);
        assert_eq!(single(&journal, "t", "assistant", "z")["journalSeq"], json!(bounds.last_seq + 1));
    }

    #[test]
    fn provider_journal_global_bound_evicts_settled_threads_first_then_least_recent() {
        let ring = ThreadRing::cost("a");
        // Room for roughly three threads of one ~1 KB entry each.
        let entry = 1_000 + ENTRY_OVERHEAD;
        let limits = JournalLimits { total_bytes: 3 * (entry + ring) + 500, ..JournalLimits::DEFAULT };
        let journal = ProviderJournal::with_limits(limits);
        let payload = "p".repeat(900);
        single(&journal, "a", "assistant", &payload); // active, oldest
        single(&journal, "b", "result", &payload); // settled
        single(&journal, "c", "assistant", &payload); // active
        assert_eq!(journal.ring_count(), 3);
        single(&journal, "d", "assistant", &payload);
        assert!(journal.bounds("b").is_none(), "the settled thread goes first");
        assert!(journal.bounds("a").is_some());
        single(&journal, "e", "assistant", &payload);
        assert!(journal.bounds("a").is_none(), "then the least recently appended");
        assert!(journal.bounds("c").is_some() && journal.bounds("d").is_some() && journal.bounds("e").is_some());
        assert!(journal.total_bytes() <= limits.total_bytes);
        // A recreated ring starts a new epoch at seq 1.
        let emitted = single(&journal, "a", "assistant", "again");
        assert_eq!(emitted["journalSeq"], json!(1));
    }

    #[test]
    fn provider_journal_ring_count_bound_and_accounting_return_to_zero() {
        let limits = JournalLimits { max_threads: 3, ..JournalLimits::DEFAULT };
        let journal = ProviderJournal::with_limits(limits);
        for index in 0..10 {
            single(&journal, &format!("t{index}"), "assistant", "x");
            assert!(journal.ring_count() <= 3);
        }
        assert!(journal.bounds("t9").is_some() && journal.bounds("t0").is_none());
        let mut inner = journal.lock();
        let ids: Vec<String> = inner.rings.keys().cloned().collect();
        for id in ids {
            inner.remove(&id);
        }
        assert_eq!(inner.total_bytes, 0);
    }

    #[test]
    fn provider_journal_leaves_unthreaded_and_mixed_payloads_unjournaled() {
        let journal = ProviderJournal::default();
        let mut out = None;
        journal.emit_single(CLAUDE_EVENT, json!({ "message": {} }), |text| out = Some(text));
        assert_eq!(out.take().unwrap(), json!({ "message": {} }).to_string());
        journal.emit_batch(CURSOR_EVENT, vec![envelope("a", "n", "1"), envelope("b", "n", "2")], |text| out = Some(text));
        let batch: Vec<Value> = serde_json::from_str(&out.unwrap()).unwrap();
        assert!(batch.iter().all(|entry| entry.get("journalSeq").is_none()));
        assert_eq!(journal.ring_count(), 0);
    }

    #[test]
    fn provider_journal_long_streaming_turns_stay_within_default_bounds() {
        let limits = JournalLimits::DEFAULT;
        let journal = ProviderJournal::default();
        let delta = "d".repeat(4_000);
        // Twelve threads, each streaming ~16 MB in batches of 32 deltas.
        for round in 0..128 {
            for thread in 0..12 {
                let thread = format!("t{thread}");
                let batch = (0..32).map(|_| envelope(&thread, "stream_event", &delta)).collect();
                journal.emit_batch(CLAUDE_EVENT, batch, |_| {});
            }
            if round % 16 == 0 {
                let inner = journal.lock();
                assert!(inner.total_bytes <= limits.total_bytes);
                for ring in inner.rings.values() {
                    assert!(ring.entries.len() <= limits.thread_entries && ring.bytes <= limits.thread_bytes);
                }
            }
        }
        let inner = journal.lock();
        assert!(inner.total_bytes <= limits.total_bytes);
        let recomputed: usize = inner
            .rings
            .iter()
            .map(|(id, ring)| ThreadRing::cost(id) + ring.entries.iter().map(Entry::cost).sum::<usize>())
            .sum();
        assert_eq!(recomputed, inner.total_bytes, "byte accounting matches the retained entries");
    }

    #[test]
    fn provider_journal_concurrent_producers_keep_wire_order_equal_to_seq_order() {
        let journal = Arc::new(ProviderJournal::default());
        let wire = Arc::new(Mutex::new(Vec::new()));
        let workers: Vec<_> = (0..4)
            .map(|worker| {
                let journal = journal.clone();
                let wire = wire.clone();
                std::thread::spawn(move || {
                    for index in 0..250 {
                        journal.emit_single(CURSOR_EVENT, envelope("t", "notification", &format!("{worker}-{index}")), |text| {
                            let value: Value = serde_json::from_str(&text).unwrap();
                            wire.lock().unwrap().push(value["journalSeq"].as_u64().unwrap());
                        });
                    }
                })
            })
            .collect();
        for worker in workers {
            worker.join().unwrap();
        }
        let wire = wire.lock().unwrap();
        assert_eq!(*wire, (1..=1000).collect::<Vec<_>>());
        let page = journal.read("t", None, Some(4_096)).unwrap();
        assert_eq!(seqs(&page), (1..=1000).collect::<Vec<_>>());
    }
}
