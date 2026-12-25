//! The engine as the shell sees it: attach-or-start once, then hand out connection tickets.
//! The bootstrap secret stays here; the webview only ever gets a single-use ticket.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::bootstrap::{attach_or_start, plain_path};
use crate::engine_http::{self, EngineJson};
use crate::paths::{Sidecars, data_root, log_line};
use crate::waiting::{self, EngineWait, Host, LEAVING, LastEngine};

pub struct Engine {
    pub home: PathBuf,
    sidecars: Sidecars,
    version: String,
    app: AppHandle,
    /// Held for as long as a start takes, which can be long: what the app does when it quits only
    /// takes it after `held` is set.
    starting: Mutex<()>,
    current: Mutex<Option<EngineJson>>,
    waiting: Mutex<Option<EngineWait>>,
    /// The engine that start-up waits for.
    pub last: LastEngine,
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

fn lock<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(|p| p.into_inner())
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
            app: app.clone(),
            starting: Mutex::new(()),
            current: Mutex::new(None),
            waiting: Mutex::new(None),
            last: LastEngine::default(),
            held: AtomicBool::new(false),
        })
    }

    /// While held, `ensure` starts no engine: the updater has drained the old one and is about to
    /// replace its files (lifecycle.md §10.3), or the app is quitting, and the page would ask for a
    /// new engine as soon as it lost the old one. A start that waits for the last session's engine
    /// gives up; one already under way finishes first.
    pub fn hold(&self, held: bool) {
        self.held.store(held, Ordering::SeqCst);
        if held {
            drop(lock(&self.starting));
        }
    }

    /// The engine we're attached to, starting one if needed. Serialized: concurrent callers wait.
    pub fn ensure(&self) -> Result<EngineJson, String> {
        let _starting = lock(&self.starting);
        if let Some(info) = self.cached() {
            if engine_http::health(&info, Duration::from_secs(1)).is_ok_and(|h| h.state == "ready")
            {
                return Ok(info);
            }
            *lock(&self.current) = None;
        }
        if self.held.load(Ordering::SeqCst) {
            return Err(LEAVING.into());
        }
        let result = attach_or_start(
            &self.home,
            &self.sidecars,
            &self.version,
            &Host {
                say: &|wait| self.say(wait),
                leaving: &|| self.held.load(Ordering::SeqCst),
                last: &self.last,
            },
        );
        if let Err(e) = &result {
            log_line(&self.home, &format!("bootstrap failed: {e}"));
        }
        if result.is_ok() {
            self.say(None);
        }
        *lock(&self.current) = result.clone().ok();
        result
    }

    /// The last engine we attached to, without probing it or waiting for a start.
    pub fn cached(&self) -> Option<EngineJson> {
        lock(&self.current).clone()
    }

    /// The engine the app has to think of when it quits. Without one, nothing waits or starts any
    /// more; an engine whose start was under way counts, or it would be left running.
    pub fn when_quitting(&self) -> Option<EngineJson> {
        self.cached().or_else(|| {
            self.hold(true);
            let info = self.cached();
            // The user may still cancel.
            self.hold(info.is_none());
            info
        })
    }

    /// What start-up is waiting for.
    pub fn waiting(&self) -> Option<EngineWait> {
        *lock(&self.waiting)
    }

    fn say(&self, wait: Option<EngineWait>) {
        if std::mem::replace(&mut *lock(&self.waiting), wait) != wait {
            let what = match wait {
                Some(EngineWait::Finishing {
                    active_work,
                    open_requests,
                    stopping,
                }) => {
                    let how = if stopping { "stopping" } else { "waiting for" };
                    format!("{how} the last engine: {active_work} at work, {open_requests} asking")
                }
                Some(EngineWait::NotAnswering) => "the last engine isn't answering".into(),
                None => "no longer waiting for the last engine".into(),
            };
            log_line(&self.home, &format!("start: {what}"));
            waiting::tell(&self.app, wait);
        }
    }

    /// The agents and commands at work, in this session's engine or the last one's.
    pub fn active_work(&self) -> u32 {
        match (self.cached(), self.waiting()) {
            (Some(info), _) => engine_http::status(&info).map_or(0, |s| s.active_work),
            (None, Some(EngineWait::Finishing { active_work, .. })) => active_work,
            _ => 0,
        }
    }

    /// A fresh single-use ticket. If the engine went away since, bootstrap again once.
    pub fn connection(&self) -> Result<Connection, String> {
        let info = self.ensure()?;
        let (info, ticket) = match engine_http::ticket(&info) {
            Ok(t) => (info, t),
            Err(_) => {
                *lock(&self.current) = None;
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
