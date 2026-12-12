//! Reconnect the local Codex runtime even when no renderer is listening.
//! A reconnect initializes the provider only. It never repeats an RPC or
//! retries a user's prompt, workflow, approval, or terminal command.
use super::{spawn_server, RuntimeState};
use serde_json::json;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const GRACE: Duration = Duration::from_millis(1500);
const COOLDOWN: Duration = Duration::from_secs(60);

fn report(app: &AppHandle, previous: &str, phase: &str, replacement: Option<&str>) {
    let _ = app.emit("codex-recovery", json!({
        "previous": previous, "phase": phase, "replacement": replacement
    }));
}

pub(super) fn schedule(app: AppHandle, previous: String) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(GRACE).await;
        let Some(state) = app.try_state::<RuntimeState>() else { return };
        // Reject recovery during model refresh or a credential change. Holding
        // admission and the slot through startup also fences simultaneous RPCs.
        let Ok(_admission) = state.lifecycle.begin_rpc_call("runtime/recover") else { return };
        let mut slot = state.server.lock().await;
        let Some(server) = slot.as_ref().cloned() else { return };
        if server.instance != previous || server.is_alive()
            || !server.supervised.swap(false, Ordering::AcqRel) { return; }
        {
            let mut last = state.last_recovery.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            if last.is_some_and(|when| when.elapsed() < COOLDOWN) {
                report(&app, &previous, "paused", None);
                return;
            }
            *last = Some(Instant::now());
        }
        report(&app, &previous, "reconnecting", None);
        // Retain the previous handle on uncertain cutoff, exactly as for
        // ordinary demand-driven startup. A failed initialize is never armed.
        if server.shutdown().await.is_err() {
            report(&app, &previous, "failed", None);
            return;
        }
        *slot = None;
        match spawn_server(&app, &state, &mut slot).await {
            Ok(server) if server.is_alive() => report(&app, &previous, "reconnected", Some(&server.instance)),
            _ => report(&app, &previous, "failed", None),
        }
    });
}
