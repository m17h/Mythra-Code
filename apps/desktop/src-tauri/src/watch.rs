//! The shell's own engine connection: one `desktop` WebSocket client subscribed to `desk` and
//! `settings` (protocol.md §2, §3). It keeps the tray count and the notifications going while the
//! window is hidden, without depending on the web view, and it's the only one that notifies: neither
//! the engine nor the page does. It reconnects with backoff; a connection counts as a client, so the
//! engine doesn't idle-exit while the shell is running.

use std::io::ErrorKind;
use std::net::TcpStream;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State};
use tungstenite::{Message, WebSocket};

use crate::attention::{Desk, Focus, Toast};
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
    /// What the page shows, by its own word (`window` is asked of the OS instead).
    page: Mutex<Focus>,
    settings: Mutex<ShellSettings>,
    /// The engine has sent the user's settings: `settings` isn't just the defaults.
    heard: AtomicBool,
}

impl Watch {
    pub fn new() -> Watch {
        Watch {
            page: Mutex::default(),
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

    /// What the page shows now: a thread, and whether that's by its Receipt. A new page: nothing yet.
    pub fn shows(&self, thread: Option<String>, receipt: bool) {
        *self.page.lock().unwrap_or_else(|p| p.into_inner()) = Focus {
            window: false,
            thread,
            receipt,
        };
    }

    fn focus(&self, app: &AppHandle) -> Focus {
        Focus {
            window: tray::window_in_front(app),
            ..self.page.lock().unwrap_or_else(|p| p.into_inner()).clone()
        }
    }
}

/// The web view says which thread it shows (`ShellActiveThread` in protocol/src/shell.ts).
#[tauri::command]
pub fn shell_set_active_thread(
    watch: State<Watch>,
    thread_id: Option<String>,
    receipt: Option<bool>,
) {
    watch.shows(thread_id, receipt.unwrap_or(false));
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
    let (mut desk_sub, mut settings_sub) = (None::<String>, None::<String>);
    let mut batches = Batches(Some(0));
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
                desk.snapshot(&result["snapshot"], &watch.focus(app))
            }
            (Some(SUB_SETTINGS), _) => {
                settings_sub = result["subId"].as_str().map(String::from);
                apply_settings(&watch, &result["snapshot"]["settings"]);
                continue;
            }
            (None, Some("sub.delta")) if is(&desk_sub) => {
                batches.next(params["n"].as_u64().unwrap_or(0))?;
                desk.delta(&params["ops"], &watch.focus(app))
            }
            (None, Some("sub.delta")) if is(&settings_sub) => {
                for op in params["ops"].as_array().into_iter().flatten() {
                    apply_settings(&watch, &op["value"]);
                }
                continue;
            }
            (None, Some("sub.resnapshot")) if is(&desk_sub) => {
                batches = Batches(None);
                desk.snapshot(&params["snapshot"], &watch.focus(app))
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

/// The number of the subscription's last batch. A resnapshot replaces batches it doesn't name, and
/// the engine counts on after it, so then any number is the next one.
struct Batches(Option<u64>);

impl Batches {
    /// A gap means a lost batch: start over with a fresh snapshot (protocol.md §3.2).
    fn next(&mut self, n: u64) -> Result<(), String> {
        match self.0.replace(n) {
            Some(last) if n != last + 1 => Err(format!("desk delta gap ({last} → {n})")),
            _ => Ok(()),
        }
    }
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
        // The reason and the event's id only: titles are user content.
        let what = format!("{:?} {}", t.target.reason, t.target.desk_entry_id);
        match notify::show(app, t) {
            Ok(()) => log_line(&home, &format!("notification: {what}")),
            Err(e) => log_line(&home, &format!("notification {what} failed: {e}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Batches, close_to_tray};
    use serde_json::json;

    /// The shell took the first batch after a resnapshot for a lost one, and reconnected.
    #[test]
    fn a_batch_is_missed_by_its_number_but_not_after_a_resnapshot() {
        let mut batches = Batches(Some(0));
        assert!(batches.next(1).is_ok() && batches.next(2).is_ok());
        assert!(batches.next(4).is_err());
        batches = Batches(None);
        assert!(batches.next(7).is_ok() && batches.next(8).is_ok());
        assert!(batches.next(8).is_err());
    }

    #[test]
    fn closing_the_window_quits_unless_the_tray_was_chosen() {
        assert!(!close_to_tray(&json!({})));
        assert!(!close_to_tray(&json!({ "window": { "onClose": "quit" } })));
        assert!(close_to_tray(&json!({ "window": { "onClose": "tray" } })));
    }
}
