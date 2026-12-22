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

/// Windows shows a toast only for a registered AppUserModelID. The installer registers the bundle
/// identifier on the Start menu shortcut; an uninstalled dev build borrows PowerShell's.
#[cfg(windows)]
fn new_toast(app: &AppHandle) -> tauri_winrt_notification::Toast {
    use tauri_winrt_notification::Toast as WinToast;
    if cfg!(debug_assertions) {
        WinToast::new(WinToast::POWERSHELL_APP_ID)
    } else {
        WinToast::new(&app.config().identifier)
    }
}

#[cfg(windows)]
pub fn show(app: &AppHandle, toast: Toast) -> Result<(), String> {
    let target = toast.target.clone();
    let clicked = app.clone();
    new_toast(app)
        .title(&toast.title)
        .text1(&toast.label)
        .text2(&toast.detail)
        .on_activated(move |_action| {
            navigate(&clicked, &target);
            Ok(())
        })
        .show()
        .map_err(|e| e.to_string())
}

/// A toast that isn't about a Desk entry.
#[cfg(windows)]
pub fn plain(
    app: &AppHandle,
    title: &str,
    text: &str,
    clicked: fn(&AppHandle),
) -> Result<(), String> {
    let handle = app.clone();
    new_toast(app)
        .title(title)
        .text1(text)
        .on_activated(move |_action| {
            clicked(&handle);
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

#[cfg(not(windows))]
pub fn plain(_: &AppHandle, _: &str, _: &str, _: fn(&AppHandle)) -> Result<(), String> {
    Err("notifications are not built for this platform yet".into())
}
