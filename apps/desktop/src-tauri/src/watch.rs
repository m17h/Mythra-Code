//! The shell's own engine connection: one `desktop` WebSocket client subscribed to `desk` and
//! `settings` (protocol.md §2, §3). It keeps the tray count and the notifications going while the
//! window is hidden, without depending on the web view. It reconnects with backoff; a connection
//! counts as a client, so the engine doesn't idle-exit while the shell is running.

use std::io::ErrorKind;
use std::net::TcpStream;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};
use tungstenite::{Message, WebSocket};

use crate::attention::{Desk, DeskEntry, Focus, Op, Toast};
use crate::engine::Engine;
use crate::paths::log_line;
use crate::{notify, tray};

/// The parts of the engine's `Settings` the shell uses.
#[derive(Debug, Clone)]
pub struct ShellSettings {
    pub notifications: bool,
    /// "When I close the window" (M3.23): keep running in the tray instead of quitting.
    pub close_to_tray: bool,
    pub editor: Option<String>,
    pub terminal: Option<String>,
}

pub struct Watch {
    pub active_thread: Mutex<Option<String>>,
    settings: Mutex<ShellSettings>,
    /// The engine has sent the user's settings: `settings` isn't just the defaults.
    heard: AtomicBool,
}

impl Watch {
    pub fn new() -> Watch {
        Watch {
            active_thread: Mutex::new(None),
            settings: Mutex::new(ShellSettings {
                notifications: true,
                // Until the engine's settings arrive, closing the window quits (the default).
                close_to_tray: false,
                editor: None,
                terminal: None,
            }),
            heard: AtomicBool::new(false),
        }
    }

    pub fn has_settings(&self) -> bool {
        self.heard.load(Ordering::Acquire)
    }

    pub fn settings(&self) -> ShellSettings {
        self.settings
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    fn focus(&self, app: &AppHandle) -> Focus {
        Focus {
            window: tray::window_in_front(app),
            thread: self
                .active_thread
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone(),
        }
    }
}

/// The web view says which thread it shows (`shell_set_active_thread`, protocol/src/shell.ts).
#[tauri::command]
pub fn shell_set_active_thread(app: AppHandle, thread_id: Option<String>) {
    *app.state::<Watch>()
        .active_thread
        .lock()
        .unwrap_or_else(|p| p.into_inner()) = thread_id;
}

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let mut desk = Desk::default();
        let mut backoff = Duration::from_secs(1);
        loop {
            let started = std::time::Instant::now();
            let home = app.state::<Engine>().home.clone();
            if let Err(e) = session(&app, &mut desk) {
                log_line(&home, &format!("tray connection: {e}"));
            }
            if started.elapsed() > Duration::from_secs(60) {
                backoff = Duration::from_secs(1);
            }
            std::thread::sleep(backoff);
            backoff = (backoff * 2).min(Duration::from_secs(30));
        }
    });
}

type Socket = WebSocket<tungstenite::stream::MaybeTlsStream<TcpStream>>;

fn send(ws: &mut Socket, id: u64, method: &str, params: Value) -> Result<(), String> {
    let frame = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
    ws.send(Message::text(frame.to_string()))
        .map_err(|e| format!("send {method}: {e}"))
}

const HELLO: u64 = 1;
const SUB_DESK: u64 = 2;
const SUB_SETTINGS: u64 = 3;
const KEEPALIVE: Duration = Duration::from_secs(15);

fn session(app: &AppHandle, desk: &mut Desk) -> Result<(), String> {
    let conn = app.state::<Engine>().connection()?;
    let (mut ws, _) =
        tungstenite::connect(conn.ws_url.as_str()).map_err(|e| format!("connect: {e}"))?;
    // Speak every 15 s so the engine's heartbeat (60 s of silence) never fires on a quiet tray.
    if let tungstenite::stream::MaybeTlsStream::Plain(tcp) = ws.get_ref() {
        tcp.set_read_timeout(Some(KEEPALIVE))
            .map_err(|e| format!("socket: {e}"))?;
    }
    let client = json!({
        "kind": "desktop",
        "version": app.package_info().version.to_string(),
        "instanceId": format!("shell-tray-{}", std::process::id()),
    });
    let auth = json!({ "kind": "ticket", "ticket": conn.ticket });
    send(
        &mut ws,
        HELLO,
        "hello",
        json!({ "protocols": conn.protocols, "client": client, "auth": auth }),
    )?;
    let watch = app.state::<Watch>();
    let (mut desk_sub, mut settings_sub, mut last_n) = (None::<String>, None::<String>, 0u64);
    loop {
        let text = match ws.read() {
            Ok(Message::Text(t)) => t,
            Ok(Message::Close(_)) => return Ok(()),
            Ok(_) => continue,
            Err(tungstenite::Error::Io(e))
                if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
            {
                ws.send(Message::Ping(Vec::new().into()))
                    .map_err(|e| format!("ping: {e}"))?;
                continue;
            }
            Err(e) => return Err(format!("read: {e}")),
        };
        let msg: Value = serde_json::from_str(text.as_str()).map_err(|e| format!("frame: {e}"))?;
        if let Some(err) = msg.get("error") {
            return Err(format!("request {} failed: {err}", msg["id"]));
        }
        let result = &msg["result"];
        let params = &msg["params"];
        let sub_id = params["subId"].as_str();
        let is = |sub: &Option<String>| sub_id.is_some() && sub_id == sub.as_deref();
        let toasts = match (msg["id"].as_u64(), msg["method"].as_str()) {
            (Some(HELLO), _) => {
                send(
                    &mut ws,
                    SUB_DESK,
                    "sub.open",
                    json!({ "topic": { "topic": "desk" } }),
                )?;
                send(
                    &mut ws,
                    SUB_SETTINGS,
                    "sub.open",
                    json!({ "topic": { "topic": "settings" } }),
                )?;
                continue;
            }
            (Some(SUB_DESK), _) => {
                desk_sub = result["subId"].as_str().map(String::from);
                desk.snapshot(entries(&result["snapshot"]), &watch.focus(app))
            }
            (Some(SUB_SETTINGS), _) => {
                settings_sub = result["subId"].as_str().map(String::from);
                apply_settings(&watch, &result["snapshot"]["settings"]);
                continue;
            }
            (None, Some("sub.delta")) if is(&desk_sub) => {
                let n = params["n"].as_u64().unwrap_or(0);
                // A gap means a lost batch: start over with a fresh snapshot (protocol.md §3.2).
                if n != last_n + 1 {
                    return Err(format!("desk delta gap ({last_n} → {n})"));
                }
                last_n = n;
                desk.apply(ops(&params["ops"]), &watch.focus(app))
            }
            (None, Some("sub.delta")) if is(&settings_sub) => {
                for op in params["ops"].as_array().into_iter().flatten() {
                    apply_settings(&watch, &op["value"]);
                }
                continue;
            }
            (None, Some("sub.resnapshot")) if is(&desk_sub) => {
                last_n = 0;
                desk.snapshot(entries(&params["snapshot"]), &watch.focus(app))
            }
            (None, Some("sub.resnapshot")) if is(&settings_sub) => {
                apply_settings(&watch, &params["snapshot"]["settings"]);
                continue;
            }
            (None, Some("sub.closed")) => return Err(format!("subscription closed: {params}")),
            _ => continue,
        };
        tray::set_count(app, desk.count());
        show(app, &watch, toasts);
    }
}

fn entries(snapshot: &Value) -> Vec<DeskEntry> {
    serde_json::from_value(snapshot["entries"].clone()).unwrap_or_default()
}

fn ops(ops: &Value) -> Vec<Op> {
    let mut out = Vec::new();
    for op in ops.as_array().into_iter().flatten() {
        if op["ref"]["type"] != "deskEntry" {
            continue;
        }
        match op["op"].as_str() {
            Some("upsert") => {
                if let Ok(e) = serde_json::from_value(op["value"].clone()) {
                    out.push(Op::Upsert(e));
                }
            }
            Some("remove") => out.push(Op::Remove(op["ref"]["id"].as_str().unwrap_or("").into())),
            _ => {}
        }
    }
    out
}

fn apply_settings(watch: &Watch, s: &Value) {
    if !s.is_object() {
        return;
    }
    let text = |v: &Value| {
        v.as_str()
            .filter(|t| !t.trim().is_empty())
            .map(String::from)
    };
    *watch.settings.lock().unwrap_or_else(|p| p.into_inner()) = ShellSettings {
        notifications: s["notifications"]["enabled"].as_bool().unwrap_or(true),
        close_to_tray: close_to_tray(s),
        editor: text(&s["editor"]["command"]),
        terminal: text(&s["terminal"]["shell"]),
    };
    watch.heard.store(true, Ordering::Release);
}

/// `settings.window.onClose`: only an explicit "tray" keeps the shell running; absent means quit.
fn close_to_tray(s: &Value) -> bool {
    s["window"]["onClose"].as_str() == Some("tray")
}

fn show(app: &AppHandle, watch: &Watch, toasts: Vec<Toast>) {
    if toasts.is_empty() || !watch.settings().notifications {
        return;
    }
    let home = app.state::<Engine>().home.clone();
    for t in toasts {
        // The reason and the Desk entry id only: titles are user content.
        let what = format!("{:?} {}", t.target.reason, t.target.desk_entry_id);
        match notify::show(app, t) {
            Ok(()) => log_line(&home, &format!("notification: {what}")),
            Err(e) => log_line(&home, &format!("notification {what} failed: {e}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::close_to_tray;
    use serde_json::json;

    #[test]
    fn closing_the_window_quits_unless_the_tray_was_chosen() {
        assert!(!close_to_tray(&json!({})));
        assert!(!close_to_tray(&json!({ "window": { "onClose": "quit" } })));
        assert!(close_to_tray(&json!({ "window": { "onClose": "tray" } })));
    }
}
