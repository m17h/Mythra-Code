//! Window-independent Codex turn identity. No prompts, output, paths or errors
//! are retained here. The provider remains the owner of transcript history.
use super::RuntimeState;
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::VecDeque, sync::Arc};
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Completion {
    thread_id: String,
    turn_id: String,
    status: String,
}

// A terminal event can beat both the start reply and the started event.
// Hold it until the reply proves which turn this request actually started.
#[derive(Default)]
pub(super) struct StartClaim {
    pub(super) ticket: Arc<()>,
    pub(super) early: Option<EarlyCompletion>,
}

pub(super) struct EarlyCompletion {
    pub(super) id: String,
    pub(super) status: Option<String>,
    pub(super) observed: bool,
}

#[derive(Default)]
pub(super) struct Completions(VecDeque<Completion>);

impl Completions {
    pub(super) fn forget(&mut self, thread: &str) {
        self.0.retain(|entry| entry.thread_id != thread);
    }

    pub(super) fn record(&mut self, thread: &str, turn: &str, status: Option<&str>) {
        let Some(status @ ("completed" | "failed" | "interrupted")) = status else { return };
        if thread.is_empty() || turn.is_empty() || thread.len() > 512 || turn.len() > 512 {
            return;
        }
        self.forget(thread);
        if self.0.len() >= 512 {
            self.0.pop_front();
        }
        self.0.push_back(Completion {
            thread_id: thread.into(),
            turn_id: turn.into(),
            status: status.into(),
        });
    }
}

// A confirmed process exit can happen while the renderer is gone. The
// replacement process cannot know the outcomes of its predecessor's turns.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LostTurn {
    instance: String,
    thread_id: String,
    turn_id: String,
}

#[derive(Default)]
pub(super) struct LostTurns(VecDeque<LostTurn>);

impl LostTurns {
    pub(super) fn forget(&mut self, thread: &str) {
        self.0.retain(|entry| entry.thread_id != thread);
    }

    pub(super) fn record(&mut self, instance: &str, thread: &str, turn: &str) {
        if thread.is_empty() || turn.is_empty() || thread.len() > 512 || turn.len() > 512 { return; }
        self.forget(thread);
        if self.0.len() >= 512 { self.0.pop_front(); }
        self.0.push_back(LostTurn {
            instance: instance.into(), thread_id: thread.into(), turn_id: turn.into(),
        });
    }
}

#[tauri::command]
pub(crate) fn codex_observed_runtime(
    webview: tauri::Webview, state: State<'_, RuntimeState>,
) -> Result<Option<String>, String> {
    if webview.label() != "main" { return Err("Only the workspace can observe the runtime.".into()); }
    Ok(state.lifecycle.lock().instance.clone())
}

// Reading this snapshot must never start an app server or resume a thread.
#[tauri::command]
pub(crate) fn codex_turn_snapshot(
    webview: tauri::Webview,
    state: State<'_, RuntimeState>,
) -> Result<Value, String> {
    if webview.label() != "main" {
        return Err("Only the workspace can recover turns.".into());
    }
    let live = state.lifecycle.lock();
    let active: Vec<_> = live.remote_turn_owners.iter()
        .filter(|(thread, _)| live.active_turns.contains(*thread))
        .map(|(thread, turn)| json!({ "threadId": thread, "turnId": turn }))
        .collect();
    let unresolved: Vec<_> = live.active_turns.iter()
        .filter(|thread| !live.remote_turn_owners.contains_key(*thread))
        .collect();
    Ok(json!({
        "instance": live.instance,
        "active": active,
        "unresolved": unresolved,
        "finished": live.completions.0,
        "lost": live.lost_turns.0,
    }))
}

#[tauri::command]
pub(crate) fn codex_observe_completion(
    webview: tauri::Webview,
    state: State<'_, RuntimeState>,
    instance: String,
    thread_id: String,
    turn_id: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("Only the workspace can acknowledge turns.".into());
    }
    let mut live = state.lifecycle.lock();
    live.lost_turns.0.retain(|entry| {
        entry.instance != instance || entry.thread_id != thread_id || entry.turn_id != turn_id
    });
    if live.instance.as_deref() == Some(&instance) {
        if let Some(early) = live.start_claims.get_mut(&thread_id).and_then(|claim| claim.early.as_mut()) {
            if early.id == turn_id { early.observed = true; }
        }
        live.completions.0.retain(|entry| entry.thread_id != thread_id || entry.turn_id != turn_id);
    }
    Ok(())
}
