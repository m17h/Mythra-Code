//! Best-effort receipt observation. Forwarded bytes are never changed or held
//! until a complete event, and memory stays bounded however large an event is.
//!
//! SSE events are assembled per the spec: `data:` lines (one optional leading
//! space removed) are joined with `\n` and dispatched on a blank line. The
//! final `response.completed` echoes the whole output, so it can be many
//! megabytes. Events up to `MAX_FULL_EVENT_BYTES` are parsed whole; a larger
//! one keeps only its head and a rolling tail, and the receipt is recovered by
//! scanning those (`id` sits near the start, `usage` after the output).
use serde_json::Value;

const MAX_FULL_EVENT_BYTES: usize = 8 * 1024 * 1024;
const HEAD_BYTES: usize = 16 * 1024;
const TAIL_BYTES: usize = 256 * 1024;

/// One event's (or one JSON body's) bytes, bounded.
#[derive(Default)]
struct Capture {
    buffer: Vec<u8>,
    /// Set once the event outgrew `MAX_FULL_EVENT_BYTES`; `buffer` then
    /// holds a rolling tail of between `TAIL_BYTES` and twice that.
    head: Option<Vec<u8>>,
}

impl Capture {
    fn extend(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        if self.head.is_none() && self.buffer.len() + bytes.len() > MAX_FULL_EVENT_BYTES {
            let head_len = self.buffer.len().min(HEAD_BYTES);
            let mut head = self.buffer[..head_len].to_vec();
            if head.len() < HEAD_BYTES {
                let more = (HEAD_BYTES - head.len()).min(bytes.len());
                head.extend_from_slice(&bytes[..more]);
            }
            self.head = Some(head);
        }
        self.buffer.extend_from_slice(bytes);
        if self.head.is_some() && self.buffer.len() > TAIL_BYTES * 2 {
            let excess = self.buffer.len() - TAIL_BYTES;
            self.buffer.drain(..excess);
        }
    }

    fn push(&mut self, byte: u8) {
        self.extend(&[byte]);
    }

    fn is_empty(&self) -> bool {
        self.head.is_none() && self.buffer.is_empty()
    }

    fn clear(&mut self) {
        self.buffer.clear();
        self.head = None;
    }

    fn receipt(&self) -> Option<Value> {
        match &self.head {
            None => parse_receipt(&self.buffer),
            Some(head) => scan_receipt(head, &self.buffer),
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum LineKind {
    /// The field name is not known yet (fewer than five bytes seen).
    Pending,
    Data,
    Ignored,
}

pub struct ReceiptObserver {
    sse: bool,
    emitted: bool,
    event: Capture,
    event_has_data: bool,
    line_prefix: Vec<u8>,
    line_len: usize,
    line_kind: LineKind,
    /// The optional single space after `data:` has been handled.
    data_space_handled: bool,
    /// A `\r` seen at the current end of a data line; written only if the
    /// line continues, so CRLF endings never reach the payload.
    held_cr: bool,
}

impl ReceiptObserver {
    pub fn new(sse: bool) -> Self {
        Self {
            sse,
            emitted: false,
            event: Capture::default(),
            event_has_data: false,
            line_prefix: Vec::with_capacity(5),
            line_len: 0,
            line_kind: LineKind::Pending,
            data_space_handled: false,
            held_cr: false,
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> Option<Value> {
        if self.emitted {
            return None;
        }
        if !self.sse {
            // A plain JSON body is parsed once, at the end of the stream.
            self.event.extend(bytes);
            return None;
        }
        let mut rest = bytes;
        while !rest.is_empty() {
            match memchr::memchr(b'\n', rest) {
                Some(index) => {
                    self.feed_line(&rest[..index]);
                    rest = &rest[index + 1..];
                    if let Some(receipt) = self.end_line() {
                        self.emitted = true;
                        return Some(receipt);
                    }
                }
                None => {
                    self.feed_line(rest);
                    break;
                }
            }
        }
        None
    }

    /// Called once the upstream body ended. Parses a plain JSON body, or an
    /// SSE event that was not followed by a blank line.
    pub fn finish(&mut self) -> Option<Value> {
        if self.emitted {
            return None;
        }
        let receipt = if self.sse {
            if self.line_len > 0 {
                self.end_line();
            }
            self.dispatch()
        } else {
            let receipt = self.event.receipt();
            self.event.clear();
            receipt
        };
        self.emitted = receipt.is_some();
        receipt
    }

    fn feed_line(&mut self, mut bytes: &[u8]) {
        self.line_len += bytes.len();
        if self.line_kind == LineKind::Pending {
            let take = (5 - self.line_prefix.len()).min(bytes.len());
            self.line_prefix.extend_from_slice(&bytes[..take]);
            bytes = &bytes[take..];
            if self.line_prefix.as_slice() == b"data:" {
                self.line_kind = LineKind::Data;
                // Multiple data lines in one event are joined with LF.
                if self.event_has_data {
                    self.event.push(b'\n');
                }
                self.event_has_data = true;
            } else if !b"data:".starts_with(&self.line_prefix) {
                self.line_kind = LineKind::Ignored;
            }
        }
        if self.line_kind != LineKind::Data || bytes.is_empty() {
            return;
        }
        if !self.data_space_handled {
            self.data_space_handled = true;
            if bytes[0] == b' ' {
                bytes = &bytes[1..];
            }
            if bytes.is_empty() {
                return;
            }
        }
        if self.held_cr {
            self.held_cr = false;
            self.event.push(b'\r');
        }
        if let Some((&b'\r', body)) = bytes.split_last() {
            self.held_cr = true;
            bytes = body;
        }
        self.event.extend(bytes);
    }

    fn end_line(&mut self) -> Option<Value> {
        // A line holding nothing (or only the CR of a CRLF) ends the event.
        let blank = self.line_len == 0
            || (self.line_len == 1 && self.line_prefix.as_slice() == b"\r");
        self.line_len = 0;
        self.line_prefix.clear();
        self.line_kind = LineKind::Pending;
        self.data_space_handled = false;
        self.held_cr = false;
        if blank {
            self.dispatch()
        } else {
            None
        }
    }

    fn dispatch(&mut self) -> Option<Value> {
        let receipt = if self.event_has_data && !self.event.is_empty() {
            self.event.receipt()
        } else {
            None
        };
        self.event.clear();
        self.event_has_data = false;
        receipt
    }
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    memchr::memmem::find(haystack, needle).is_some()
}

fn parse_receipt(bytes: &[u8]) -> Option<Value> {
    // Almost every frame is text/tool output. Avoid JSON allocation for those.
    if !contains(bytes, b"\"usage\"") {
        return None;
    }
    let value: Value = serde_json::from_slice(bytes).ok()?;
    if let Some(kind) = value.get("type").and_then(Value::as_str) {
        if kind.starts_with("response.") && !is_final_event(kind) {
            return None;
        }
    }
    // Mythra uses Responses, but also tolerate a Chat Completions receipt.
    let response = value.get("response").unwrap_or(&value);
    let id = response.get("id")?.as_str()?;
    let cost = response.pointer("/usage/cost")?.as_f64()?;
    receipt(id, cost)
}

fn is_final_event(kind: &str) -> bool {
    matches!(
        kind,
        "response.completed" | "response.failed" | "response.incomplete"
    )
}

fn receipt(id: &str, cost: f64) -> Option<Value> {
    if id.trim().is_empty() || id.len() > 240 || !cost.is_finite() || cost < 0.0 {
        return None;
    }
    Some(serde_json::json!({ "id": id, "cost": cost }))
}

/// Receipt from an event too large to parse whole: the event type and id are
/// read from its head, and the last `usage` object from its tail.
fn scan_receipt(head: &[u8], tail: &[u8]) -> Option<Value> {
    if let Some(kind) = string_field(head, b"type") {
        if kind.starts_with("response.") && !is_final_event(&kind) {
            return None;
        }
    }
    let id = string_field(head, b"id")?;
    let usage_at = memchr::memmem::rfind(tail, b"\"usage\"")?;
    let after = skip_colon(tail, usage_at + b"\"usage\"".len())?;
    let object = balanced_object(&tail[after..])?;
    let usage: Value = serde_json::from_slice(object).ok()?;
    receipt(&id, usage.get("cost")?.as_f64()?)
}

fn skip_whitespace(bytes: &[u8], mut index: usize) -> usize {
    while bytes.get(index).is_some_and(u8::is_ascii_whitespace) {
        index += 1;
    }
    index
}

fn skip_colon(bytes: &[u8], index: usize) -> Option<usize> {
    let index = skip_whitespace(bytes, index);
    (bytes.get(index) == Some(&b':')).then(|| skip_whitespace(bytes, index + 1))
}

/// The first `"name": "value"` string member found in `bytes`.
fn string_field(bytes: &[u8], name: &[u8]) -> Option<String> {
    let mut key = Vec::with_capacity(name.len() + 2);
    key.push(b'"');
    key.extend_from_slice(name);
    key.push(b'"');
    let mut from = 0;
    while let Some(offset) = memchr::memmem::find(&bytes[from..], &key) {
        let after_key = from + offset + key.len();
        from = after_key;
        let Some(start) = skip_colon(bytes, after_key) else {
            continue;
        };
        if bytes.get(start) != Some(&b'"') {
            continue;
        }
        let end = string_end(bytes, start)?;
        return serde_json::from_slice::<String>(&bytes[start..=end]).ok();
    }
    None
}

/// Index of the closing quote of the JSON string that opens at `start`.
fn string_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut index = start + 1;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => index += 2,
            b'"' => return Some(index),
            _ => index += 1,
        }
    }
    None
}

/// The complete `{...}` object at the start of `bytes`, respecting strings.
fn balanced_object(bytes: &[u8]) -> Option<&[u8]> {
    if bytes.first() != Some(&b'{') {
        return None;
    }
    let mut depth = 0usize;
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'"' => index = string_end(bytes, index)?,
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(&bytes[..=index]);
                }
            }
            _ => {}
        }
        index += 1;
    }
    None
}
