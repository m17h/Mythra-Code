//! Native notifications. Clicking one focuses the window and sends `mythra:navigate` to the web
//! view (packages/protocol/src/shell.ts). Windows uses WinRT toasts directly: the Tauri
//! notification plugin has no click callback on desktop.

use tauri::{AppHandle, Emitter, Manager};

use crate::attention::{Navigate, Toast};
use crate::engine::Engine;
use crate::paths::log_line;
use crate::tray::show_main;

pub const NAVIGATE: &str = "mythra:navigate";

pub fn navigate(app: &AppHandle, target: &Navigate) {
    let home = &app.state::<Engine>().home;
    log_line(
        home,
        &format!(
            "notification clicked: {:?} {}",
            target.reason, target.desk_entry_id
        ),
    );
    show_main(app);
    let _ = app.emit_to("main", NAVIGATE, target);
}

#[cfg(windows)]
pub fn show(app: &AppHandle, toast: Toast) -> Result<(), String> {
    use tauri_winrt_notification::Toast as WinToast;
    // Windows shows a toast only for a registered AppUserModelID. The installer registers the
    // bundle identifier on the Start menu shortcut; an uninstalled dev build borrows PowerShell's.
    let app_id = if cfg!(debug_assertions) {
        WinToast::POWERSHELL_APP_ID.to_string()
    } else {
        app.config().identifier.clone()
    };
    let target = toast.target.clone();
    let app = app.clone();
    WinToast::new(&app_id)
        .title(&toast.title)
        .text1(&toast.label)
        .text2(&toast.detail)
        .on_activated(move |_action| {
            navigate(&app, &target);
            Ok(())
        })
        .show()
        .map_err(|e| e.to_string())
}

/// macOS waits for the Mac milestone (PLAN.md §7); the count still shows in the tray.
#[cfg(not(windows))]
pub fn show(_app: &AppHandle, _toast: Toast) -> Result<(), String> {
    Err("notifications are not built for this platform yet".into())
}
