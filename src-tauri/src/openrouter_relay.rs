//! Request bodies for the OpenRouter loopback relay: bounded buffering,
//! adjustments, and an upload whose progress the relay can see.
//!
//! The relay re-serializes a request only when it actually changes something,
//! and then through an order-preserving JSON tree: `serde_json::Value` sorts
//! object keys (the crate's `preserve_order` feature is off and would change
//! key order for every JSON user in the app), which would alphabetize tool
//! parameter properties and every other object the model sees.
use axum::{
    body::{Body, Bytes},
    http::{header, HeaderMap},
};
use futures_util::{Stream, StreamExt};
use serde::de::{self, Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde::ser::{Serialize, SerializeMap, SerializeSeq, Serializer};
use std::collections::HashSet;
use std::fmt;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc,
};
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore},
    time::{timeout, Duration, Instant},
};

/// OpenRouter requests are buffered once so their bodies can be adjusted.
/// Images and long histories easily pass axum's 2 MiB default; this cap only
/// keeps a runaway local client from exhausting memory. (LM Studio requests
/// are streamed through unchanged and never buffered.)
pub(crate) const RELAY_MAX_REQUEST_BYTES: usize = 512 * 1024 * 1024;
/// Approximate peak memory per buffered body byte: the received bytes, the
/// order-preserving JSON tree, and the re-serialized copy. The received bytes
/// are released before serializing, so this is an estimate with headroom.
const BUFFER_FACTOR: usize = 3;
/// The budget is counted in KiB so it fits a semaphore's `u32` requests.
const BUDGET_UNIT: usize = 1024;
/// Shared by every in-flight OpenRouter request; one request at the cap fits.
const BUDGET_UNITS: usize = RELAY_MAX_REQUEST_BYTES * BUFFER_FACTOR / BUDGET_UNIT;
/// How long a request that declares its length waits for budget before it is
/// refused (with a 503, which Codex retries with backoff).
const BUDGET_WAIT: Duration = Duration::from_secs(60);
/// Upload chunk size, so the relay can see the upload making progress.
const UPLOAD_CHUNK_BYTES: usize = 64 * 1024;

pub(crate) fn request_budget() -> Semaphore {
    Semaphore::new(BUDGET_UNITS)
}

fn budget_units(bytes: usize, factor: usize) -> u32 {
    u32::try_from(bytes.saturating_mul(factor).div_ceil(BUDGET_UNIT).max(1)).unwrap_or(u32::MAX)
}

pub(crate) enum BodyRefusal {
    TooLarge,
    /// The shared budget is spent by other in-flight requests.
    Busy,
    Unreadable,
}

/// Reads a request body while holding its share of the relay's memory budget.
/// A declared length reserves its whole share up front (waiting up to
/// `BUDGET_WAIT`); a body without one reserves as it arrives and is refused
/// as soon as the budget runs out, so no request holds part of the budget
/// while waiting for more.
pub(crate) async fn read_budgeted_body(
    budget: &Arc<Semaphore>,
    headers: &HeaderMap,
    body: Body,
) -> Result<(Bytes, OwnedSemaphorePermit), BodyRefusal> {
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<usize>().ok());
    if declared.is_some_and(|length| length > RELAY_MAX_REQUEST_BYTES) {
        return Err(BodyRefusal::TooLarge);
    }
    let mut permit = match declared {
        Some(length) => timeout(
            BUDGET_WAIT,
            budget
                .clone()
                .acquire_many_owned(budget_units(length, BUFFER_FACTOR)),
        )
        .await
        .map_err(|_| BodyRefusal::Busy)?
        .map_err(|_| BodyRefusal::Busy)?,
        None => budget
            .clone()
            .try_acquire_many_owned(1)
            .map_err(|_| BodyRefusal::Busy)?,
    };
    let mut buffer = Vec::with_capacity(declared.unwrap_or(0));
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| BodyRefusal::Unreadable)?;
        if buffer.len() + chunk.len() > RELAY_MAX_REQUEST_BYTES {
            return Err(BodyRefusal::TooLarge);
        }
        let needed = budget_units(buffer.len() + chunk.len(), BUFFER_FACTOR) as usize;
        if needed > permit.num_permits() {
            let more = u32::try_from(needed - permit.num_permits()).unwrap_or(u32::MAX);
            let extra = budget
                .clone()
                .try_acquire_many_owned(more)
                .map_err(|_| BodyRefusal::Busy)?;
            permit.merge(extra);
        }
        buffer.extend_from_slice(&chunk);
    }
    Ok((Bytes::from(buffer), permit))
}

/// When the upload last made progress: the connection accepted a chunk.
pub(crate) struct UploadProgress {
    start: Instant,
    last_millis: AtomicU64,
}

impl UploadProgress {
    pub(crate) fn new() -> Self {
        Self {
            start: Instant::now(),
            last_millis: AtomicU64::new(0),
        }
    }

    fn mark(&self) {
        let elapsed = u64::try_from(self.start.elapsed().as_millis()).unwrap_or(u64::MAX);
        self.last_millis.store(elapsed, Ordering::Relaxed);
    }

    pub(crate) fn last(&self) -> Instant {
        self.start + Duration::from_millis(self.last_millis.load(Ordering::Relaxed))
    }
}

/// The body as zero-copy chunks. Each chunk the connection asks for marks
/// progress (the previous one was accepted). Only the final body's share of
/// the budget is kept, and it is released once the upload ends or is dropped.
pub(crate) fn upload_stream(
    body: Bytes,
    mut permit: OwnedSemaphorePermit,
    progress: Arc<UploadProgress>,
) -> impl Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static {
    let keep = budget_units(body.len(), 1) as usize;
    if permit.num_permits() > keep {
        drop(permit.split(permit.num_permits() - keep));
    }
    futures_util::stream::unfold(
        (body, Some(permit), progress),
        |(mut rest, mut permit, progress)| async move {
            progress.mark();
            if rest.is_empty() {
                drop(permit.take());
                return None;
            }
            let chunk = rest.split_to(rest.len().min(UPLOAD_CHUNK_BYTES));
            Some((Ok(chunk), (rest, permit, progress)))
        },
    )
}

/// JSON that keeps object members in their original order.
#[derive(Debug, Clone, PartialEq)]
enum Json {
    Null,
    Bool(bool),
    Number(serde_json::Number),
    String(String),
    Array(Vec<Json>),
    Object(Vec<(String, Json)>),
}

impl Json {
    fn as_str(&self) -> Option<&str> {
        match self {
            Json::String(value) => Some(value),
            _ => None,
        }
    }

    fn as_object(&self) -> Option<&Vec<(String, Json)>> {
        match self {
            Json::Object(entries) => Some(entries),
            _ => None,
        }
    }

    /// Last member wins, as with `serde_json::Value`.
    fn get(&self, key: &str) -> Option<&Json> {
        self.as_object()?
            .iter()
            .rev()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value)
    }

    fn get_mut(&mut self, key: &str) -> Option<&mut Json> {
        match self {
            Json::Object(entries) => entries
                .iter_mut()
                .rev()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value),
            _ => None,
        }
    }

    fn contains_key(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    fn remove(&mut self, key: &str) -> bool {
        match self {
            Json::Object(entries) => {
                let before = entries.len();
                entries.retain(|(name, _)| name != key);
                entries.len() != before
            }
            _ => false,
        }
    }
}

impl<'de> Deserialize<'de> for Json {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct JsonVisitor;
        impl<'de> Visitor<'de> for JsonVisitor {
            type Value = Json;
            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("any JSON value")
            }
            fn visit_bool<E>(self, value: bool) -> Result<Json, E> {
                Ok(Json::Bool(value))
            }
            fn visit_i64<E>(self, value: i64) -> Result<Json, E> {
                Ok(Json::Number(value.into()))
            }
            fn visit_u64<E>(self, value: u64) -> Result<Json, E> {
                Ok(Json::Number(value.into()))
            }
            fn visit_f64<E: de::Error>(self, value: f64) -> Result<Json, E> {
                serde_json::Number::from_f64(value)
                    .map(Json::Number)
                    .ok_or_else(|| E::custom("non-finite number"))
            }
            fn visit_str<E>(self, value: &str) -> Result<Json, E> {
                Ok(Json::String(value.to_owned()))
            }
            fn visit_string<E>(self, value: String) -> Result<Json, E> {
                Ok(Json::String(value))
            }
            fn visit_unit<E>(self) -> Result<Json, E> {
                Ok(Json::Null)
            }
            fn visit_none<E>(self) -> Result<Json, E> {
                Ok(Json::Null)
            }
            fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Json, D::Error> {
                Json::deserialize(deserializer)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Json, A::Error> {
                let mut items = Vec::with_capacity(seq.size_hint().unwrap_or(0).min(4096));
                while let Some(item) = seq.next_element()? {
                    items.push(item);
                }
                Ok(Json::Array(items))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Json, A::Error> {
                let mut entries = Vec::with_capacity(map.size_hint().unwrap_or(0).min(4096));
                while let Some((key, value)) = map.next_entry::<String, Json>()? {
                    entries.push((key, value));
                }
                Ok(Json::Object(entries))
            }
        }
        deserializer.deserialize_any(JsonVisitor)
    }
}

impl Serialize for Json {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Json::Null => serializer.serialize_unit(),
            Json::Bool(value) => serializer.serialize_bool(*value),
            Json::Number(value) => value.serialize(serializer),
            Json::String(value) => serializer.serialize_str(value),
            Json::Array(items) => {
                let mut seq = serializer.serialize_seq(Some(items.len()))?;
                for item in items {
                    seq.serialize_element(item)?;
                }
                seq.end()
            }
            Json::Object(entries) => {
                let mut map = serializer.serialize_map(Some(entries.len()))?;
                for (key, value) in entries {
                    map.serialize_entry(key, value)?;
                }
                map.end()
            }
        }
    }
}

/// Keywords through which a schema can declare (or constrain) properties
/// outside its own `properties` member. When any is present a `required` name
/// missing from `properties` may still be declared, so it is left alone.
const SCHEMA_COMPOSITION_KEYS: &[&str] = &[
    "allOf",
    "anyOf",
    "oneOf",
    "$ref",
    "$dynamicRef",
    "$recursiveRef",
    "if",
    "then",
    "else",
    "dependentSchemas",
    "dependencies",
    "patternProperties",
];

/// Some OpenRouter upstreams reject a schema whose `required` names a
/// property it never declares. Strip only names that are provably undeclared.
fn sanitize_json_schema(value: &mut Json) -> usize {
    let mut removed = 0;
    match value {
        Json::Array(items) => {
            for item in items {
                removed += sanitize_json_schema(item);
            }
        }
        Json::Object(entries) => {
            for (_, child) in entries.iter_mut() {
                removed += sanitize_json_schema(child);
            }
            if !value.contains_key("required")
                || SCHEMA_COMPOSITION_KEYS.iter().any(|key| value.contains_key(key))
            {
                return removed;
            }
            let property_names = value
                .get("properties")
                .and_then(Json::as_object)
                .map(|properties| {
                    properties
                        .iter()
                        .map(|(name, _)| name.clone())
                        .collect::<HashSet<_>>()
                });
            let drop_required = match (property_names, value.get_mut("required")) {
                (Some(property_names), Some(Json::Array(required))) => {
                    let before = required.len();
                    required.retain(|name| {
                        name.as_str()
                            .is_some_and(|name| property_names.contains(name))
                    });
                    removed += before.saturating_sub(required.len());
                    required.is_empty()
                }
                _ => {
                    removed += 1;
                    true
                }
            };
            if drop_required {
                value.remove("required");
            }
        }
        _ => {}
    }
    removed
}

/// Codex sends `{"type":"web_search","external_web_access":false}` for its
/// cached-only search. OpenRouter maps `web_search` tools onto its own paid,
/// live web search and has no cached mode, so that tool is dropped. A tool
/// the user explicitly switched to live access (`external_web_access: true`)
/// is passed through unchanged.
fn is_unrequested_web_search(tool: &Json) -> bool {
    let Some(kind) = tool.get("type").and_then(Json::as_str) else {
        return false;
    };
    kind.starts_with("web_search") && tool.get("external_web_access") != Some(&Json::Bool(true))
}

/// Effort values OpenRouter accepts; it maps each to the nearest level the
/// selected model supports (https://openrouter.ai/docs/use-cases/reasoning-tokens).
const OPENROUTER_EFFORTS: &[&str] = &["max", "xhigh", "high", "medium", "low", "minimal", "none"];

fn normalize_reasoning_effort(body: &mut Json) -> bool {
    let Some(reasoning) = body.get_mut("reasoning") else {
        return false;
    };
    let Some(effort) = reasoning.get("effort").and_then(Json::as_str) else {
        return false;
    };
    if OPENROUTER_EFFORTS.contains(&effort) {
        return false;
    }
    let lowered = effort.to_ascii_lowercase();
    let mapped = if OPENROUTER_EFFORTS.contains(&lowered.as_str()) {
        Some(lowered)
    } else if lowered == "ultra" {
        Some("max".to_string())
    } else {
        None
    };
    match mapped {
        Some(mapped) => {
            if let Some(slot) = reasoning.get_mut("effort") {
                *slot = Json::String(mapped);
            }
        }
        // An unknown level would be a 400; the model default is the closest
        // honest substitute.
        None => {
            reasoning.remove("effort");
        }
    }
    true
}

/// Applies the relay's request adjustments. A body that is not JSON, or that
/// needs no change, is returned as-is. Otherwise the received bytes are
/// released before the adjusted copy is written, so at most the tree and one
/// copy of the body are held at a time. `None` only if serializing failed.
pub(crate) fn prepare_openrouter_body(body: Bytes) -> Option<Bytes> {
    let Ok(mut json) = serde_json::from_slice::<Json>(&body) else {
        return Some(body);
    };
    let mut changed = sanitize_json_schema(&mut json) > 0;
    if matches!(json, Json::Object(_)) {
        // Codex's installation, session and sandbox details; OpenRouter does
        // not document or use this field.
        changed |= json.remove("client_metadata");
        let mut dropped_web_search = false;
        if let Some(Json::Array(tools)) = json.get_mut("tools") {
            let before = tools.len();
            tools.retain(|tool| !is_unrequested_web_search(tool));
            dropped_web_search = tools.len() != before;
        }
        if dropped_web_search {
            changed = true;
            let forced_web_search = json
                .get("tool_choice")
                .and_then(|choice| choice.get("type"))
                .and_then(Json::as_str)
                .is_some_and(|kind| kind.starts_with("web_search"));
            if forced_web_search {
                json.remove("tool_choice");
            }
            if matches!(json.get("tools"), Some(Json::Array(tools)) if tools.is_empty()) {
                json.remove("tools");
                json.remove("tool_choice");
                json.remove("parallel_tool_calls");
            }
        }
        changed |= normalize_reasoning_effort(&mut json);
    }
    if !changed {
        return Some(body);
    }
    let capacity = body.len();
    drop(body);
    let mut adjusted = Vec::with_capacity(capacity);
    serde_json::to_writer(&mut adjusted, &json).ok()?;
    Some(Bytes::from(adjusted))
}
