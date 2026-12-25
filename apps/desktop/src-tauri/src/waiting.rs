//! Start-up waits for the last session's engine: after Quit › Wait it goes on until its agents are done,
//! and there's one engine at a time (lifecycle.md §10.2). The page says what the app waits for
//! (`ShellEngineWait` in packages/protocol/src/shell.ts), and quitting ends the wait, never the engine.
// quirk: PLATFORM-112

use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::engine::Engine;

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
    /// It said so itself, with how many agents and commands are at work.
    Finishing { active_work: u32 },
    /// It runs and answers nothing, so no other can start.
    NotAnswering,
}

/// What a start asks and tells the app.
pub struct Host<'a> {
    pub say: &'a dyn Fn(Option<EngineWait>),
    /// The app is quitting or updating: stop waiting and start nothing.
    pub leaving: &'a dyn Fn() -> bool,
}

pub const LEAVING: &str = "Mythra Code is closing or updating.";

#[tauri::command]
pub fn shell_engine_wait(engine: State<Engine>) -> Option<EngineWait> {
    engine.waiting()
}

/// Waits until the engine is gone, for as long as it answers: it has a limit of its own (E9). `work`
/// asks it what's still running.
pub fn until_gone(
    alive: impl Fn() -> bool,
    work: impl Fn() -> Option<u32>,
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
            if let Some(active_work) = work() {
                answered = waited();
                (host.say)(Some(EngineWait::Finishing { active_work }));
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
        };
        let result = until_gone(
            || clock.get().as_secs() < gone,
            || work(clock.get().as_secs()),
            &host,
            || clock.get(),
            |pause| clock.set(clock.get() + pause),
        );
        (result, clock.get().as_secs(), said.into_inner())
    }

    const fn finishing(active_work: u32) -> Option<EngineWait> {
        Some(EngineWait::Finishing { active_work })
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

    #[test]
    fn matches_the_protocol_fixture() {
        let fixture =
            include_str!("../../../../packages/protocol/fixtures/v1/shell/engine-wait.json");
        let want: serde_json::Value = serde_json::from_str(fixture).unwrap();
        assert_eq!(serde_json::to_value(finishing(2)).unwrap(), want);
        assert_eq!(
            serde_json::to_value(EngineWait::NotAnswering).unwrap(),
            serde_json::json!({ "state": "notAnswering" })
        );
    }
}
