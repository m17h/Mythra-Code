//! Best-effort receipt observation. Forwarded bytes are never changed or held
//! until a complete event, and memory stays bounded however large an event is.
//!
//! SSE events are assembled per the spec: `data:` lines (one optional leading
//! space removed) are joined with `\n` and dispatched on a blank line. The
//! final `response.completed` echoes the whole output, so it can be many
//! megabytes. Events up to `MAX_FULL_EVENT_BYTES` are parsed whole; a larger
//! one keeps only its head and a rolling tail, and the receipt is recovered by
//! reading those by structure (`response.id` sits near the start, `usage`
//! after the output).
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

/// Receipt from an event too large to parse whole. Both ends are read by
/// structure, never by the first or last matching key: the id must be
/// `response.id` (or, for a Chat Completions body, the top-level `id`), and
/// the usage object must close at the matching depth, so an output item's own
/// `id` or `usage` is never taken for the receipt's. Anything ambiguous
/// yields no receipt rather than a wrong one.
fn scan_receipt(head: &[u8], tail: &[u8]) -> Option<Value> {
    let fields = head_fields(head);
    if let Some(kind) = &fields.kind {
        if kind.starts_with("response.") && !is_final_event(kind) {
            return None;
        }
    }
    // A Responses event nests the response one level down; a Chat
    // Completions body is the response itself.
    let (id, depth) = match (fields.response_id, fields.top_id) {
        (Some(id), _) => (id, 2),
        (None, Some(id)) if !fields.has_response && fields.kind.is_none() => (id, 1),
        _ => return None,
    };
    let usage = tail_usage(tail, depth)?;
    receipt(&id, usage.get("cost")?.as_f64()?)
}

#[derive(Default)]
struct HeadFields {
    kind: Option<String>,
    top_id: Option<String>,
    response_id: Option<String>,
    has_response: bool,
}

struct Frame {
    object: bool,
    /// In an object: the next string is a key.
    expect_key: bool,
    key: Option<String>,
}

/// Reads the top-level `type` and `id`, and `response.id`, from the start
/// of a JSON document, tracking where each value sits. Stops at the end of
/// the head, so a field the head cuts off is simply absent.
fn head_fields(head: &[u8]) -> HeadFields {
    let mut fields = HeadFields::default();
    let mut stack: Vec<Frame> = Vec::new();
    let mut index = 0;
    while index < head.len() {
        match head[index] {
            b'{' | b'[' => {
                if stack.len() == 1 && stack[0].key.as_deref() == Some("response") {
                    fields.has_response = true;
                }
                stack.push(Frame {
                    object: head[index] == b'{',
                    expect_key: head[index] == b'{',
                    key: None,
                });
            }
            b'}' | b']' => {
                stack.pop();
                if stack.is_empty() {
                    break;
                }
            }
            b',' => {
                if let Some(frame) = stack.last_mut() {
                    frame.expect_key = frame.object;
                }
            }
            b':' => {
                if let Some(frame) = stack.last_mut() {
                    frame.expect_key = false;
                }
            }
            b'"' => {
                let Some(end) = string_end(head, index) else {
                    break;
                };
                let text = || serde_json::from_slice::<String>(&head[index..=end]).ok();
                let depth = stack.len();
                let in_response = stack.first().and_then(|frame| frame.key.as_deref()) == Some("response");
                match stack.last_mut() {
                    Some(frame) if frame.object && frame.expect_key => frame.key = text(),
                    Some(frame) if frame.object => {
                        let key = frame.key.as_deref();
                        if depth == 1 {
                            match key {
                                Some("type") if fields.kind.is_none() => fields.kind = text(),
                                Some("id") if fields.top_id.is_none() => fields.top_id = text(),
                                _ => {}
                            }
                        } else if depth == 2
                            && key == Some("id")
                            && in_response
                            && fields.response_id.is_none()
                        {
                            fields.response_id = text();
                        }
                    }
                    _ => {}
                }
                index = end;
            }
            _ => {}
        }
        if fields.response_id.is_some() && fields.kind.is_some() {
            break;
        }
        index += 1;
    }
    if stack.len() == 1 && stack[0].key.as_deref() == Some("response") {
        fields.has_response = true;
    }
    fields
}

/// The last `"usage": {...}` member in the tail whose object is followed by
/// exactly `depth` closing brackets before the document ends, i.e. the usage
/// of the response itself rather than of anything nested inside it.
fn tail_usage(tail: &[u8], depth: usize) -> Option<Value> {
    let mut search_end = tail.len();
    while let Some(at) = memchr::memmem::rfind(&tail[..search_end], b"\"usage\"") {
        search_end = at;
        if escaped_quote(tail, at) {
            continue;
        }
        let Some(after) = skip_colon(tail, at + b"\"usage\"".len()) else {
            continue;
        };
        let Some(object) = balanced_object(&tail[after..]) else {
            continue;
        };
        if closes_document(&tail[after + object.len()..], depth) {
            return serde_json::from_slice(object).ok();
        }
    }
    None
}

/// A quote preceded by an odd number of backslashes is inside a string.
fn escaped_quote(bytes: &[u8], quote: usize) -> bool {
    bytes[..quote]
        .iter()
        .rev()
        .take_while(|&&byte| byte == b'\\')
        .count()
        % 2
        == 1
}

/// Whether `rest` (structural JSON following a value) closes exactly the
/// `depth` containers enclosing that value and then ends.
fn closes_document(rest: &[u8], depth: usize) -> bool {
    let mut level = depth as isize;
    let mut index = 0;
    while index < rest.len() {
        match rest[index] {
            b'"' => match string_end(rest, index) {
                Some(end) => index = end,
                None => return false,
            },
            b'{' | b'[' => {
                if level == 0 {
                    return false;
                }
                level += 1;
            }
            b'}' | b']' => {
                level -= 1;
                if level < 0 {
                    return false;
                }
            }
            byte if level == 0 && !byte.is_ascii_whitespace() => return false,
            _ => {}
        }
        index += 1;
    }
    level == 0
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
