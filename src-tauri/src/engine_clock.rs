//! A single native wake-up source for schedules, workflows and health recovery.
//! No provider activity or scheduling policy is encoded in the tick.
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub(super) fn start(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let Some(main) = handle.get_webview_window("main") else { break };
            let _ = main.emit_to("main", "mythra://engine-tick", ());
        }
    });
}

// The renderer and its replacement race for the same boundary. Only the
// winner may enter the next step. No command, output, path or credential is
// stored here. A full app restart, expiry or a poisoned lock fails closed.
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

struct WorkflowBoundary {
    created: Instant,
    step: u32,
    renderer: String,
    digest: Option<String>,
}

#[tauri::command]
pub(crate) fn workflow_step_boundary(
    webview: tauri::Webview,
    action: String,
    run_id: String,
    step: u32,
    renderer: String,
    digest: String,
) -> Result<bool, String> {
    static BOUNDARIES: OnceLock<Mutex<HashMap<String, WorkflowBoundary>>> = OnceLock::new();
    if webview.label() != "main" || run_id.len() != 36 || renderer.len() != 36 || step == 0
        || (action != "cancel" && action != "pending"
            && (digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit())))
    {
        return Err("Invalid workflow boundary identity.".into());
    }
    let mut rows = BOUNDARIES.get_or_init(Default::default).lock()
        .map_err(|_| "Workflow recovery is unavailable.")?;
    rows.retain(|_, row| row.created.elapsed() < Duration::from_secs(300));
    match action.as_str() {
        "pending" => Ok(rows.get(&run_id).is_some_and(|row| {
            row.step == step && row.renderer != renderer && row.digest.is_some()
        })),
        "offer" | "cancel" => {
            if let Some(row) = rows.get(&run_id) {
                // A delayed offer must not resurrect a consumed or cancelled
                // step. Cancellation arriving before the offer leaves a mark.
                if row.step > step || (action == "offer" && (row.step == step || row.digest.is_some())) {
                    return Ok(false);
                }
            } else if rows.len() >= 2048 {
                return Err("Workflow recovery capacity reached.".into());
            }
            rows.insert(run_id, WorkflowBoundary {
                created: Instant::now(), step, renderer,
                digest: (action == "offer").then_some(digest),
            });
            Ok(true)
        }
        "advance" | "resume" => {
            let Some(row) = rows.get_mut(&run_id) else { return Ok(false) };
            if row.step != step || (row.renderer == renderer) != (action == "advance")
                || row.digest.as_ref() != Some(&digest)
            {
                return Ok(false);
            }
            row.digest = None;
            Ok(true)
        }
        _ => Err("Unknown workflow boundary action.".into()),
    }
}
