//! Per-process dispatch receipts. A webview restart must not run an app-start
//! recipe twice, or resend a prompt whose updated schedule wasn't saved yet.
//! This holds no commands, project paths, credentials or prompt text.
use serde::Deserialize;
use std::{collections::HashMap, sync::Mutex};
use tauri::State;

const MAX_CLAIMS: usize = 16_384;

#[derive(Clone, Copy, Debug, Deserialize, Hash, Eq, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Trigger {
    Prompt,
    Interval,
    AppStart,
}

struct Receipt {
    due: u64,
    ticket: String,
    prior: Option<u64>,
}

#[derive(Default)]
pub(crate) struct AutomationClaims(Mutex<HashMap<(Trigger, String), Receipt>>);

#[tauri::command]
pub(crate) fn claim_automation(
    webview: tauri::Webview,
    state: State<'_, AutomationClaims>,
    kind: Trigger,
    id: String,
    due: u64,
    ticket: String,
) -> Result<bool, String> {
    if webview.label() != "main" || id.is_empty() || id.len() > 512 || ticket.len() != 36 {
        return Err("Invalid automatic run identity.".into());
    }
    let mut claims = state.inner().0.lock().map_err(|_| "Automatic run history is unavailable.")?;
    let key = (kind, id);
    let prior = claims.get(&key).map(|claim| claim.due);
    if prior.is_some_and(|previous| kind == Trigger::AppStart || due <= previous) {
        return Ok(false);
    }
    if prior.is_none() && claims.len() >= MAX_CLAIMS {
        return Err("Too many automatic tasks in one session. Restart Mythra Code.".into());
    }
    claims.insert(key, Receipt { due, ticket, prior });
    Ok(true)
}

/// An edit or cancellation raced the claim, before any work was sent. Keep
/// the last consumed deadline and never release another request's claim.
#[tauri::command]
pub(crate) fn release_automation(
    webview: tauri::Webview,
    state: State<'_, AutomationClaims>,
    kind: Trigger,
    id: String,
    due: u64,
    ticket: String,
) -> Result<(), String> {
    if webview.label() != "main" || ticket.len() != 36 {
        return Err("Invalid automatic run identity.".into());
    }
    let mut claims = state.inner().0.lock().map_err(|_| "Automatic run history is unavailable.")?;
    let key = (kind, id);
    if let Some(claim) = claims.get_mut(&key) {
        if claim.ticket == ticket && claim.due == due {
            if let Some(previous) = claim.prior.take() {
                claim.due = previous;
                claim.ticket.clear();
            } else {
                claims.remove(&key);
            }
        }
    }
    Ok(())
}
