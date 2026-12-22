//! Native notifications. Clicking one opens the window on what it's about: the page takes the target
//! with `shell_take_navigation` (packages/protocol/src/shell.ts). Windows uses WinRT toasts directly:
//! the Tauri notification plugin has no click callback on desktop.

use std::sync::{Mutex, MutexGuard};

use tauri::{AppHandle, Emitter, Manager};

use crate::attention::{Navigate, Toast};
use crate::chrome::MAIN;
use crate::engine::Engine;
use crate::paths::log_line;
use crate::tray::show_main;

/// `SHELL_EVENTS.navigate`.
const NAVIGATE: &str = "mythra:navigate";

/// The notification clicked last, until the page takes it. It's kept here rather than sent along,
/// because the page may still have to load, or the window to be made again (revive.rs).
static CLICKED: Mutex<Option<Navigate>> = Mutex::new(None);

fn clicked() -> MutexGuard<'static, Option<Navigate>> {
    CLICKED.lock().unwrap_or_else(|p| p.into_inner())
}

/// What the notification the user clicked is about, once. The page asks when it starts and each time
/// it hears `mythra:navigate`.
#[tauri::command]
pub fn shell_take_navigation() -> Option<Navigate> {
    clicked().take()
}

fn navigate(app: &AppHandle, target: Navigate) {
    let home = &app.state::<Engine>().home;
    log_line(
        home,
        &format!(
            "notification clicked: {:?} {}",
            target.reason, target.desk_entry_id
        ),
    );
    *clicked() = Some(target);
    // Before the window opens, which the page hears too: it goes there then, not to the Inbox.
    let _ = app.emit_to(MAIN, NAVIGATE, ());
    show_main(app);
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
    let handle = app.clone();
    let target = toast.target;
    new_toast(app)
        .title(&toast.title)
        .text1(toast.label)
        .text2(&toast.detail)
        .on_activated(move |_action| {
            navigate(&handle, target.clone());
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::attention::Reason;

    /// The page asks whenever it starts, so a click it was given must not come back with a reload.
    #[test]
    fn a_click_waits_for_the_page_and_is_handed_out_once() {
        let about = |thread: &str| Navigate {
            project_id: "prj_1".into(),
            thread_id: thread.into(),
            reason: Reason::NeedsYou,
            desk_entry_id: "request:r1".into(),
            receipt_id: None,
        };
        assert_eq!(shell_take_navigation(), None);
        *clicked() = Some(about("thr_1"));
        *clicked() = Some(about("thr_2"));
        assert_eq!(shell_take_navigation(), Some(about("thr_2")));
        assert_eq!(shell_take_navigation(), None);
    }
}
