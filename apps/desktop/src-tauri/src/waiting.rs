//! Start-up waits for the last session's engine: after Quit › Wait it goes on until its agents are done,
//! and there's one engine at a time (lifecycle.md §10.2). The page says what the app waits for
//! (`ShellEngineWait` in packages/protocol/src/shell.ts), and quitting ends the wait, never the engine.
//! The user can have that engine stop its work: it's asked over its own port, and never killed.
// quirk: PLATFORM-112

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::engine::Engine;
use crate::engine_http::{self, EngineJson, Status};
use crate::paths::log_line;

/// `SHELL_EVENTS.engineWait`.
pub const EVENT: &str = "mythra:engine-wait";

/// How long an engine may leave every question unanswered. It's far longer than its shutdown takes.
const SILENCE: Duration = Duration::from_secs(10);
/// How often it's asked what it's still working on.
const ASK: Duration = Duration::from_secs(1);
const PAUSE: Duration = Duration::from_millis(50);

/// `ShellEngineWait`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum EngineWait {
    /// It said so itself, with how many agents and commands are at work and how many questions and
    /// approvals wait for the user. `stopping`: the user had it stop them.
    Finishing {
        active_work: u32,
        open_requests: u32,
        stopping: bool,
    },
    /// It runs and answers nothing, so no other can start.
    NotAnswering,
}

/// What a start asks and tells the app.
pub struct Host<'a> {
    pub say: &'a dyn Fn(Option<EngineWait>),
    /// The app is quitting or updating: stop waiting and start nothing.
    pub leaving: &'a dyn Fn() -> bool,
    pub last: &'a LastEngine,
}

/// The engine a start waits for, and whether the user had it stop. It's the one that was found, with
/// its own secret: `engine.json` could name its successor by the time the user confirms.
#[derive(Default)]
pub struct LastEngine {
    engine: Mutex<Option<EngineJson>>,
    stopping: AtomicBool,
}

impl LastEngine {
    pub fn wait_for(&self, engine: Option<EngineJson>) {
        let mut current = self.engine.lock().unwrap_or_else(PoisonError::into_inner);
        self.stopping.store(false, Ordering::SeqCst);
        *current = engine;
    }

    /// Asks it to stop its work and exit, as Quit › Stop does. False when it's gone already.
    pub fn stop(&self) -> Result<bool, String> {
        let Some(info) = self
            .engine
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
        else {
            return Ok(false);
        };
        engine_http::drain(&info, "stop")?;
        let current = self.engine.lock().unwrap_or_else(PoisonError::into_inner);
        if current
            .as_ref()
            .is_some_and(|e| e.instance_id == info.instance_id)
        {
            self.stopping.store(true, Ordering::SeqCst);
        }
        Ok(true)
    }
}

pub const LEAVING: &str = "Mythra Code is closing or updating.";

#[tauri::command]
pub fn shell_engine_wait(engine: State<Engine>) -> Option<EngineWait> {
    engine.waiting()
}

/// The banner's Stop them, once confirmed. The wait goes on until that engine is gone.
#[tauri::command]
pub async fn shell_stop_last_engine(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = app.state::<Engine>();
        let result = engine.last.stop();
        log_line(&engine.home, &format!("stop the last engine: {result:?}"));
        result.map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Waits until the engine is gone, for as long as it answers: it has a limit of its own (E9). `work`
/// asks it what's still running.
pub fn until_gone(
    alive: impl Fn() -> bool,
    work: impl Fn() -> Option<Status>,
    host: &Host,
    waited: impl Fn() -> Duration,
    sleep: impl Fn(Duration),
) -> Result<(), String> {
    let mut answered = waited();
    let mut asked = None;
    while alive() {
        if (host.leaving)() {
            (host.say)(None);
            return Err(LEAVING.into());
        }
        if asked.is_none_or(|at| waited() - at >= ASK) {
            asked = Some(waited());
            if let Some(status) = work() {
                answered = waited();
                (host.say)(Some(EngineWait::Finishing {
                    active_work: status.active_work,
                    open_requests: status.open_requests,
                    stopping: host.last.stopping.load(Ordering::SeqCst),
                }));
            } else if waited() - answered >= SILENCE {
                (host.say)(Some(EngineWait::NotAnswering));
                return Err("The last session's engine isn't answering.".into());
            }
        }
        sleep(PAUSE);
    }
    (host.say)(None);
    Ok(())
}

/// Tells the page. The start that waits is one thread, so the events come in order.
pub fn tell(app: &AppHandle, wait: Option<EngineWait>) {
    use tauri::Emitter;
    let _ = app.emit_to(crate::chrome::MAIN, EVENT, wait);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    /// The result, how long it took and what was said, when the engine is gone after `gone` seconds,
    /// `work` answers by the second, and the app quits at `quits`.
    fn run(
        gone: u64,
        quits: u64,
        work: impl Fn(u64) -> Option<u32>,
    ) -> (Result<(), String>, u64, Vec<Option<EngineWait>>) {
        let clock = Cell::new(Duration::ZERO);
        let said = RefCell::new(Vec::new());
        let say = |wait| {
            if said.borrow().last() != Some(&wait) {
                said.borrow_mut().push(wait);
            }
        };
        let leaving = || clock.get().as_secs() >= quits;
        let host = Host {
            say: &say,
            leaving: &leaving,
            last: &LastEngine::default(),
        };
        let result = until_gone(
            || clock.get().as_secs() < gone,
            || {
                work(clock.get().as_secs()).map(|active_work| Status {
                    active_work,
                    open_requests: 0,
                })
            },
            &host,
            || clock.get(),
            |pause| clock.set(clock.get() + pause),
        );
        (result, clock.get().as_secs(), said.into_inner())
    }

    const fn finishing(active_work: u32) -> Option<EngineWait> {
        Some(EngineWait::Finishing {
            active_work,
            open_requests: 0,
            stopping: false,
        })
    }

    /// It gave up after a minute, with nothing said before or after.
    #[test]
    fn waits_as_long_as_the_engine_works_and_says_for_what() {
        let work = |s| Some(if s < 600 { 2 } else { 1 });
        assert_eq!(
            run(1800, u64::MAX, work),
            (Ok(()), 1800, vec![finishing(2), finishing(1), None])
        );
    }

    /// Closing the window waited until the engine was gone.
    #[test]
    fn quitting_ends_the_wait_at_once() {
        let (result, took, said) = run(1800, 5, |_| Some(1));
        assert_eq!(result, Err(LEAVING.into()));
        assert_eq!((took, said), (5, vec![finishing(1), None]));
    }

    #[test]
    fn an_engine_that_stops_answering_is_said_to_and_a_short_silence_isnt() {
        let (result, took, said) = run(1800, u64::MAX, |s| (s < 5).then_some(1));
        assert!(result.is_err());
        assert!((14..=16).contains(&took), "{took} s");
        assert_eq!(said, [finishing(1), Some(EngineWait::NotAnswering)]);
        // Its shutdown: the port closes first, the process ends a few seconds later.
        let (result, _, said) = run(12, u64::MAX, |s| (s < 5).then_some(0));
        assert_eq!((result, said), (Ok(()), vec![finishing(0), None]));
    }

    /// An engine's port: answers one request with 202 and hands over what it was sent.
    fn port() -> (EngineJson, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let info = EngineJson {
            pid: 1,
            process_started_at: String::new(),
            exe_path: String::new(),
            port: listener.local_addr().unwrap().port(),
            version: "2.0.0".into(),
            protocols: vec![1],
            instance_id: "last".into(),
            bootstrap_secret: "secret-of-the-last".into(),
        };
        let heard = std::thread::spawn(move || {
            let (mut to, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut part = [0; 1024];
            while !request.ends_with(b"}") {
                let n = to.read(&mut part).unwrap();
                assert!(n > 0, "the request ended early");
                request.extend_from_slice(&part[..n]);
            }
            let body = r#"{"state":"draining"}"#;
            let head = format!("HTTP/1.1 202 Accepted\r\ncontent-length: {}", body.len());
            write!(to, "{head}\r\nconnection: close\r\n\r\n{body}").unwrap();
            String::from_utf8(request).unwrap()
        });
        (info, heard)
    }

    /// An agent that asked something after Quit › Wait held the app up for an hour.
    #[test]
    fn stop_them_asks_that_engine_and_the_start_goes_on_when_its_gone() {
        let (info, heard) = port();
        let last = LastEngine::default();
        last.wait_for(Some(info));
        let clock = Cell::new(0);
        let said = RefCell::new(Vec::new());
        let result = until_gone(
            // It ends some seconds after it was asked to, and never by itself.
            || clock.get() < 5 || !last.stopping.load(Ordering::SeqCst),
            || {
                Some(Status {
                    active_work: 1,
                    open_requests: 1,
                })
            },
            &Host {
                say: &|wait| said.borrow_mut().push(wait),
                leaving: &|| false,
                last: &last,
            },
            || Duration::from_secs(clock.get()),
            |_| {
                clock.set(clock.get() + 1);
                if clock.get() == 3 {
                    assert_eq!(last.stop(), Ok(true));
                }
            },
        );
        assert_eq!(result, Ok(()));
        let request = heard.join().unwrap();
        assert!(request.starts_with("POST /admin/drain "), "{request}");
        assert!(request.contains("Bearer secret-of-the-last"), "{request}");
        assert!(request.ends_with(r#"{"mode":"stop"}"#), "{request}");
        let wait = |stopping| {
            Some(EngineWait::Finishing {
                active_work: 1,
                open_requests: 1,
                stopping,
            })
        };
        let mut said = said.into_inner();
        said.dedup();
        assert_eq!(said, [wait(false), wait(true), None]);
    }

    /// Confirmed a moment too late: the next engine isn't told to stop.
    #[test]
    fn stop_them_does_nothing_once_that_engine_is_gone() {
        let last = LastEngine::default();
        last.wait_for(Some(port().0));
        last.wait_for(None);
        assert_eq!(last.stop(), Ok(false));
        assert!(!last.stopping.load(Ordering::SeqCst));
    }

    #[test]
    fn an_older_engine_says_nothing_of_its_requests() {
        let status: Status =
            serde_json::from_str(r#"{"state":"draining","activeWork":2}"#).unwrap();
        assert_eq!((status.active_work, status.open_requests), (2, 0));
    }

    #[test]
    fn matches_the_protocol_fixture() {
        let fixture =
            include_str!("../../../../packages/protocol/fixtures/v1/shell/engine-wait.json");
        let want: serde_json::Value = serde_json::from_str(fixture).unwrap();
        let wait = EngineWait::Finishing {
            active_work: 2,
            open_requests: 1,
            stopping: false,
        };
        assert_eq!(serde_json::to_value(wait).unwrap(), want);
        assert_eq!(
            serde_json::to_value(EngineWait::NotAnswering).unwrap(),
            serde_json::json!({ "state": "notAnswering" })
        );
    }
}
