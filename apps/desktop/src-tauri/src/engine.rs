//! The engine as the shell sees it: attach-or-start once, then hand out connection tickets.
//! The bootstrap secret stays here; the webview only ever gets a single-use ticket.

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::bootstrap::{attach_or_start, plain_path};
use crate::engine_http::{self, EngineJson};
use crate::paths::{Sidecars, data_root, log_line};

pub struct Engine {
    pub home: PathBuf,
    sidecars: Sidecars,
    version: String,
    current: Mutex<Option<EngineJson>>,
    /// The engine is ending for good: the app quits, or an update is replacing the engine's files.
    held: AtomicBool,
}

/// What the webview gets from `engine_connection`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub ws_url: String,
    pub http_url: String,
    pub ticket: String,
    pub expires_at: String,
    pub engine_version: String,
    pub instance_id: String,
    pub protocols: Vec<u32>,
}

impl Engine {
    pub fn from_app(app: &AppHandle) -> Result<Engine, String> {
        let path = app.path();
        let home_dir = path.home_dir().map_err(|e| format!("home dir: {e}"))?;
        let resources = plain_path(
            path.resource_dir()
                .map_err(|e| format!("resource dir: {e}"))?,
        );
        Ok(Engine {
            home: data_root(&app.config().identifier, &home_dir),
            sidecars: Sidecars::locate(&resources)?,
            version: app.package_info().version.to_string(),
            current: Mutex::new(None),
            held: AtomicBool::new(false),
        })
    }

    /// While held, `ensure` starts no engine: the updater has drained the old one and is about to
    /// replace its files (lifecycle.md §10.3), or the app is quitting, and the page would ask for a
    /// new engine as soon as it lost the old one. Taking the lock lets a start already under way finish.
    pub fn hold(&self, held: bool) {
        let _starting = self.current.lock().unwrap_or_else(|p| p.into_inner());
        self.held.store(held, Ordering::SeqCst);
    }

    /// The engine we're attached to, starting one if needed. Serialized: concurrent callers wait.
    pub fn ensure(&self) -> Result<EngineJson, String> {
        let mut current = self.current.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(info) = current.as_ref() {
            if engine_http::health(info, Duration::from_secs(1)).is_ok_and(|h| h.state == "ready") {
                return Ok(info.clone());
            }
            *current = None;
        }
        if self.held.load(Ordering::SeqCst) {
            return Err("Mythra Code is closing or updating.".into());
        }
        let result = attach_or_start(&self.home, &self.sidecars, &self.version);
        if let Err(e) = &result {
            log_line(&self.home, &format!("bootstrap failed: {e}"));
        }
        *current = result.clone().ok();
        result
    }

    /// The last engine we attached to, without probing it.
    pub fn cached(&self) -> Option<EngineJson> {
        self.current
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    /// A fresh single-use ticket. If the engine went away since, bootstrap again once.
    pub fn connection(&self) -> Result<Connection, String> {
        let info = self.ensure()?;
        let (info, ticket) = match engine_http::ticket(&info) {
            Ok(t) => (info, t),
            Err(_) => {
                *self.current.lock().unwrap_or_else(|p| p.into_inner()) = None;
                let info = self.ensure()?;
                let t = engine_http::ticket(&info)?;
                (info, t)
            }
        };
        Ok(Connection {
            ws_url: format!("ws://127.0.0.1:{}/ws", info.port),
            http_url: format!("http://127.0.0.1:{}", info.port),
            ticket: ticket.ticket,
            expires_at: ticket.expires_at,
            engine_version: info.version,
            instance_id: info.instance_id,
            protocols: info.protocols,
        })
    }
}

/// The webview's only way in: a ticket and where to use it (protocol.md §1.1). A reconnecting
/// webview calls it again for a fresh ticket.
#[tauri::command]
pub async fn engine_connection(app: AppHandle) -> Result<Connection, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Engine>().connection())
        .await
        .map_err(|e| e.to_string())?
}
