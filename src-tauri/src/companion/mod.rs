//! A single temporary, loopback-only phone session. The phone forwards its
//! own localhost port over SSH. Nothing here participates in LAN discovery,
//! device grants, the terminal, the agent bridge or general-purpose RPC.
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::oneshot;
use uuid::Uuid;

const LIFETIME: Duration = Duration::from_secs(20 * 60);
const HEARTBEAT: Duration = Duration::from_secs(45);

#[derive(Default)]
pub(crate) struct Companion(Mutex<Option<Running>>);

struct Running {
    id: String,
    session: Arc<Mutex<Session>>,
    _shutdown: oneshot::Sender<()>,
}

impl Drop for Running {
    fn drop(&mut self) {
        // A pre-existing HTTP connection must lose access immediately too.
        let mut session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        session.revoked = true;
        session.snapshot = Value::Null;
        session.pending = None;
    }
}

struct Session {
    host: String,
    deadline: Instant,
    wall_deadline: SystemTime,
    heartbeat: Instant,
    revoked: bool,
    approvals: bool,
    questions: bool,
    pairing: Option<String>,
    token: String,
    snapshot: Value,
    pending: Option<Action>,
    outstanding: Option<String>,
    receipt: Option<(String, String)>,
}

impl Session {
    fn live(&self) -> bool {
        !self.revoked && Instant::now() < self.deadline && SystemTime::now() < self.wall_deadline
            && self.heartbeat.elapsed() < HEARTBEAT
    }
}

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" { return Err("Only the main window can share a thread.".into()); }
    Ok(())
}

pub(crate) fn end_on_reload(app: &AppHandle) {
    if let Some(companion) = app.try_state::<Companion>() {
        companion.0.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

#[tauri::command]
pub(crate) fn companion_stop(window: WebviewWindow, state: tauri::State<'_, Companion>, id: String) -> Result<(), String> {
    main_only(&window)?;
    let mut active = state.0.lock().unwrap_or_else(|e| e.into_inner());
    if active.as_ref().is_some_and(|s| s.id == id) { active.take(); }
    Ok(())
}

#[tauri::command]
pub(crate) async fn companion_start(window: WebviewWindow, state: tauri::State<'_, Companion>, approvals: bool, questions: bool) -> Result<Value, String> {
    main_only(&window)?;
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await.map_err(|_| "Could not open a local phone session.")?;
    let host = listener.local_addr().map_err(|_| "Could not read the local port.")?.to_string();
    let id = Uuid::new_v4().to_string();
    let pairing = Uuid::new_v4().simple().to_string();
    let session = Arc::new(Mutex::new(Session {
        host: host.clone(),
        deadline: Instant::now() + LIFETIME,
        wall_deadline: SystemTime::now() + LIFETIME,
        heartbeat: Instant::now(),
        revoked: false,
        approvals,
        questions,
        pairing: Some(pairing.clone()),
        token: format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple()),
        snapshot: Value::Null,
        pending: None,
        outstanding: None,
        receipt: None,
    }));
    let (shutdown, mut stopped) = oneshot::channel();
    *state.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(Running {
        id: id.clone(), session: session.clone(), _shutdown: shutdown,
    });

    let router = Router::new()
        .route("/", get(|| async { axum::response::Html(include_str!("phone.html")) }))
        .route("/phone.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript")], include_str!("phone.js")) }))
        .route("/phone.css", get(|| async { ([(header::CONTENT_TYPE, "text/css")], include_str!("phone.css")) }))
        .route("/session", post(exchange))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(middleware::from_fn_with_state(session.clone(), protect))
        .with_state(session.clone());
    let app = window.app_handle().clone();
    let running_id = id.clone();
    tauri::async_runtime::spawn(async move {
        let expired = async {
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                if !session.lock().unwrap_or_else(|e| e.into_inner()).live() { break; }
            }
        };
        tokio::select! {
            _ = &mut stopped => (),
            _ = expired => (),
            _ = async { let _ = axum::serve(listener, router).await; } => (),
        }
        let state = app.state::<Companion>();
        let mut active = state.0.lock().unwrap_or_else(|e| e.into_inner());
        if active.as_ref().is_some_and(|s| s.id == running_id) { active.take(); }
    });
    Ok(json!({"id":id,"host":host,"pairing":pairing,"seconds":LIFETIME.as_secs()}))
}

async fn protect(State(shared): State<Arc<Mutex<Session>>>, request: axum::extract::Request, next: Next) -> Response {
    {
        let session = shared.lock().unwrap_or_else(|e| e.into_inner());
        let headers = request.headers();
        let header_text = |key: &str| headers.get(key).and_then(|v| v.to_str().ok());
        if !session.live()
            || header_text("host") != Some(session.host.as_str())
            || request.uri().authority().is_some()
            || request.uri().query().is_some()
            || (request.method() == axum::http::Method::POST &&
                (header_text("origin") != Some(format!("http://{}", session.host).as_str())
                || header_text("sec-fetch-site").is_some_and(|site| site != "same-origin")))
        {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    let mut response = next.run(request).await;
    for (name, value) in [
        ("cache-control", "no-store"),
        ("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"),
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        ("cross-origin-opener-policy", "same-origin"),
        ("cross-origin-resource-policy", "same-origin"),
        ("connection", "close"),
    ] {
        response.headers_mut().insert(name, HeaderValue::from_static(value));
    }
    response
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Draft { text: String },
    Decision { challenge: String, allow: bool },
    Answer { challenge: String, text: String },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    pair: bool,
    action: Option<Action>,
}

async fn exchange(State(shared): State<Arc<Mutex<Session>>>, headers: HeaderMap, Json(request): Json<Request>) -> Result<Json<Value>, StatusCode> {
    let mut session = shared.lock().unwrap_or_else(|e| e.into_inner());
    if !session.live() { return Err(StatusCode::GONE); }
    let auth = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer ")).ok_or(StatusCode::UNAUTHORIZED)?;
    if request.pair {
        if session.pairing.as_deref() != Some(auth) || request.action.is_some() { return Err(StatusCode::UNAUTHORIZED); }
        session.pairing = None;
        return Ok(Json(json!({"token": session.token})));
    }
    if session.pairing.is_some() || auth != session.token { return Err(StatusCode::UNAUTHORIZED); }
    if let Some(action) = request.action {
        if session.outstanding.is_some() { return Err(StatusCode::CONFLICT); }
        match &action {
            Action::Decision { challenge, .. } if session.approvals
                && session.snapshot.pointer("/approval/challenge").and_then(Value::as_str) == Some(challenge.as_str()) => (),
            Action::Answer { challenge, text } if session.questions && !text.trim().is_empty() && text.len() <= 4_096
                && session.snapshot.pointer("/question/challenge").and_then(Value::as_str) == Some(challenge.as_str()) => (),
            Action::Draft { text } if !text.trim().is_empty() && text.len() <= 8_192 => (),
            _ => return Err(StatusCode::BAD_REQUEST),
        }
        session.pending = Some(action);
        session.outstanding = Some(Uuid::new_v4().to_string());
    }
    Ok(Json(json!({
        "snapshot": session.snapshot, "pending": session.outstanding, "receipt": session.receipt,
        "seconds": session.deadline.saturating_duration_since(Instant::now()).as_secs(),
    })))
}

// Only the desktop publishes thread state and chooses what a challenge means.
// The phone never supplies a thread ID, tool payload or provider response.
#[tauri::command]
pub(crate) fn companion_sync(
    window: WebviewWindow, state: tauri::State<'_, Companion>, id: String,
    snapshot: Value, receipt: Option<(String, String)>,
) -> Result<Value, String> {
    main_only(&window)?;
    let active = state.0.lock().unwrap_or_else(|e| e.into_inner());
    let mut session = active.as_ref().filter(|s| s.id == id)
        .ok_or("Phone session ended.")?.session.lock().unwrap_or_else(|e| e.into_inner());
    if !session.live() { return Err("Phone session ended.".into()); }
    session.heartbeat = Instant::now();
    session.snapshot = snapshot;
    if let Some((id, message)) = receipt {
        if session.outstanding.as_ref() == Some(&id) {
            session.outstanding = None;
            session.receipt = Some((id, message));
        }
    }
    let action = session.pending.take();
    Ok(json!({"paired": session.pairing.is_none(), "action": action, "request": session.outstanding}))
}
