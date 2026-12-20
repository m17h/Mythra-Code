//! The native folder picker for the web view (`shell_pick_folder` in
//! packages/protocol/src/shell.ts): "Browse…" in Add project. The dialog plugin's own commands
//! stay unexposed (no `dialog:*` permission), so the web view can open this one dialog and
//! nothing else, and it only ever learns the folder the user picked.

use tauri::WebviewWindow;
use tauri_plugin_dialog::DialogExt;

/// Longest title the picker shows; the web view's text is cut there.
const MAX_TITLE: usize = 200;

#[tauri::command]
pub async fn shell_pick_folder(window: WebviewWindow, title: Option<String>) -> Option<String> {
    let title: String = title
        .unwrap_or_else(|| "Choose a folder".into())
        .chars()
        .take(MAX_TITLE)
        .collect();
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .pick_folder(move |picked| {
            let _ = tx.try_send(picked);
        });
    let picked = rx.recv().await.flatten()?;
    picked.into_path().ok().map(|p| p.display().to_string())
}
