//! The tray: Open, the count of things that need the user (from `watch.rs`), and Quit that asks
//! first while work is running (lifecycle.md §10.2). Also what closing the window does (M3.23):
//! hide to the tray, or quit the app and the engine, asking first while agents work.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tauri::image::Image;
use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

use tauri::{AppHandle, Manager, WebviewWindow, Wry};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogBuilder, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

use crate::chrome;
use crate::engine::Engine;
use crate::engine_http;
use crate::paths::log_line;
use crate::revive;
use crate::updater;
use crate::watch::Watch;

const WAIT: &str = "Wait for running work";
const STOP: &str = "Stop it";
const LEAVE: &str = "Leave it running";
const LEAVE_THEM: &str = "Leave them running";
const STOP_AND_QUIT: &str = "Stop them and quit";
const CANCEL: &str = "Cancel";

/// Where the icon is, in this system's words.
const TRAY: &str = if cfg!(windows) { "tray" } else { "menu bar" };

/// A close is being decided (its dialog may be open): a second click on X does nothing.
static CLOSING: AtomicBool = AtomicBool::new(false);

/// What `set_count` updates.
struct TrayState {
    count: MenuItem<Wry>,
    icon: Option<Image<'static>>,
    shown: AtomicUsize,
}

/// `update` is the updater's entry, for a build that has a feed.
pub fn install(app: &AppHandle, update: Option<MenuItem<Wry>>) -> tauri::Result<()> {
    let name = app.package_info().name.clone();
    let show = MenuItem::with_id(app, "show", format!("Open {name}"), true, None::<&str>)?;
    let count = MenuItem::with_id(app, "count", "Nothing waits for you", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let mut items: Vec<&dyn IsMenuItem<Wry>> = vec![&show, &count, &separator];
    if let Some(update) = &update {
        items.push(update);
    }
    items.push(&quit_item);
    let menu = Menu::with_items(app, &items)?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip(&name)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" | "count" => show_main(app),
            "update" => updater::ask(app),
            "quit" => quit_app(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    let icon = app.default_window_icon().map(|i| i.clone().to_owned());
    if let Some(icon) = &icon {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    app.manage(TrayState {
        count,
        icon,
        shown: AtomicUsize::new(0),
    });
    Ok(())
}

/// A question or a word to the user. On a Mac it's a sheet on the window: without one, macOS has another
/// process show it, with no icon and not in front of the app it's about.
// quirk: PLATFORM-108
pub fn message(app: &AppHandle, text: impl Into<String>) -> MessageDialogBuilder<Wry> {
    let message = app.dialog().message(text);
    #[cfg(target_os = "macos")]
    if let Some(window) = app.get_webview_window("main") {
        return message.parent(&window);
    }
    message
}

/// Whether the user is looking at the window. Asked of the OS each time: Tauri's `Focused`
/// events go missing while WebView2 holds the focus.
pub fn window_in_front(app: &AppHandle) -> bool {
    let Some(w) = app.get_webview_window("main") else {
        return false;
    };
    if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(true) {
        return false;
    }
    is_foreground(&w)
}

#[cfg(windows)]
fn is_foreground(w: &WebviewWindow) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    // SAFETY: no arguments; the handle is only compared.
    let front = unsafe { GetForegroundWindow() } as usize;
    w.hwnd().is_ok_and(|h| h.0 as usize == front)
}

#[cfg(not(windows))]
fn is_foreground(w: &WebviewWindow) -> bool {
    w.is_focused().unwrap_or(false)
}

/// The count in the tooltip and the menu, and a dot on the tray and taskbar icons when it's > 0.
pub fn set_count(app: &AppHandle, n: usize) {
    let name = &app.package_info().name;
    let state = app.state::<TrayState>();
    if state.shown.swap(n, Ordering::Relaxed) == n {
        return;
    }
    let text = match n {
        0 => "Nothing waits for you".to_string(),
        1 => "1 thing waits for you".to_string(),
        n => format!("{n} things wait for you"),
    };
    let _ = state.count.set_text(&text);
    let dotted = state
        .icon
        .as_ref()
        .map(|i| if n > 0 { with_dot(i) } else { i.clone() });
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(if n > 0 {
            format!("{name}: {text}")
        } else {
            name.clone()
        }));
        let _ = tray.set_icon(dotted.clone());
    }
    mark_window(app);
}

/// The window's share of the count: the dot on its taskbar button.
pub fn mark_window(app: &AppHandle) {
    let state = app.state::<TrayState>();
    let n = state.shown.load(Ordering::Relaxed);
    if let Some(w) = app.get_webview_window("main") {
        #[cfg(windows)]
        let _ = w.set_overlay_icon(state.icon.as_ref().filter(|_| n > 0).map(|i| dot_only(i)));
        #[cfg(not(windows))]
        let _ = w.set_badge_count((n > 0).then_some(n as i64));
    }
}

/// The app icon with a red dot in its top-right quarter.
fn with_dot(icon: &Image<'_>) -> Image<'static> {
    paint_dot(icon.rgba().to_vec(), icon.width(), icon.height())
}

/// Just the dot, for the taskbar overlay (Windows draws it over the button's corner).
#[cfg(windows)]
fn dot_only(icon: &Image<'_>) -> Image<'static> {
    let (w, h) = (icon.width(), icon.height());
    paint_dot(vec![0; (w * h * 4) as usize], w, h)
}

fn paint_dot(mut rgba: Vec<u8>, w: u32, h: u32) -> Image<'static> {
    let r = w.min(h) as f32 * 0.24;
    let (cx, cy) = (w as f32 - r - 0.5, r + 0.5);
    for y in 0..h {
        for x in 0..w {
            let d = ((x as f32 - cx).powi(2) + (y as f32 - cy).powi(2)).sqrt();
            if d <= r {
                let i = ((y * w + x) * 4) as usize;
                let white = d > r - (r * 0.22).max(1.0);
                rgba[i..i + 4].copy_from_slice(if white {
                    &[255, 255, 255, 255]
                } else {
                    &[220, 38, 38, 255]
                });
            }
        }
    }
    Image::new_owned(rgba, w, h)
}

/// Takes the window away. The app stays in the tray, and the engine and its agents don't notice.
fn hide_main(app: &AppHandle) {
    chrome::update(|s| s.shown = false);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
}

pub fn show_main(app: &AppHandle) {
    chrome::update(|s| s.shown = true);
    let Some(w) = app.get_webview_window("main") else {
        return revive::reopen(app);
    };
    let _ = w.unminimize();
    let _ = w.show();
    // Windows made a new taskbar button for it, without the dot.
    // quirk: PLATFORM-110
    mark_window(app);
    let _ = w.set_focus();
}

/// The window's close button. "Keep running in the tray" hides the window. "Quit" (the default)
/// closes the app and stops the engine: at once when nothing runs. While agents work, the user
/// decides about them first (`CloseChoice`).
pub fn window_close_requested(app: &AppHandle) {
    if app.state::<Watch>().settings().close_to_tray {
        return hide_main(app);
    }
    if CLOSING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    // The status call and the dialog block, so never on the main thread.
    std::thread::spawn(move || {
        close_window(&app);
        CLOSING.store(false, Ordering::SeqCst);
    });
}

/// Quit in the Mac's menu bar, where people end an app: what closing the window with "Quit" does,
/// whatever Settings says about closing.
#[cfg(target_os = "macos")]
pub fn quit_from_menu(app: &AppHandle) {
    if CLOSING.swap(true, Ordering::SeqCst) {
        return;
    }
    show_main(app);
    let app = app.clone();
    std::thread::spawn(move || {
        close_window(&app);
        CLOSING.store(false, Ordering::SeqCst);
    });
}

fn close_window(app: &AppHandle) {
    let engine = app.state::<Engine>();
    // No engine: there's nothing to stop. The last session's may still be finishing its work, as the
    // user told it to, and goes on without us.
    let Some(info) = engine.when_quitting() else {
        return app.exit(0);
    };
    let active = engine_http::status(&info).map_or(0, |s| s.active_work);
    let mode = if active > 0 {
        let answer = ask_about_agents(app, active);
        log_line(
            &engine.home,
            &format!("window close with {active} active: {answer:?}"),
        );
        match close_choice(&answer) {
            CloseChoice::Leave => return hide_main(app),
            CloseChoice::Cancel => return,
            CloseChoice::Stop => "stop",
        }
    } else {
        // Nothing runs: the engine exits at once. Work that starts meanwhile still finishes.
        "wait"
    };
    engine.hold(true);
    if let Err(e) = engine_http::drain(&info, mode) {
        log_line(&engine.home, &format!("close: drain({mode}) failed: {e}"));
    }
    app.exit(0);
}

fn ask_about_agents(app: &AppHandle, active: u32) -> MessageDialogResult {
    let name = &app.package_info().name;
    let working = if active == 1 {
        "1 agent or command is".to_string()
    } else {
        format!("{active} agents or commands are")
    };
    // Enter picks the first label, Escape and the close button the last: both must be harmless.
    // quirk: PLATFORM-022
    message(
        app,
        format!(
            "{working} still working.\n\n{LEAVE_THEM}: only the window closes. Open it again from \
             the {TRAY} icon, or by starting {name} again.\n\n{STOP_AND_QUIT}: they show as \
             interrupted the next time you open {name}."
        ),
    )
    .title(format!("Close {name}"))
    .kind(MessageDialogKind::Warning)
    .buttons(MessageDialogButtons::YesNoCancelCustom(
        LEAVE_THEM.into(),
        STOP_AND_QUIT.into(),
        CANCEL.into(),
    ))
    .blocking_show_with_result()
}

/// What closing the window does to the agents at work.
#[derive(Debug, PartialEq, Eq)]
enum CloseChoice {
    /// The window goes to the tray, as with "Keep running in the tray"; nothing stops.
    Leave,
    /// The engine stops them and exits, and the app quits. They show as interrupted next time.
    Stop,
    Cancel,
}

/// Only the button that says so stops anything: an answer that isn't one of ours is Cancel.
fn close_choice(answer: &MessageDialogResult) -> CloseChoice {
    match answer {
        MessageDialogResult::Custom(label) if label == LEAVE_THEM => CloseChoice::Leave,
        MessageDialogResult::Custom(label) if label == STOP_AND_QUIT => CloseChoice::Stop,
        _ => CloseChoice::Cancel,
    }
}

/// Quitting the shell never stops the engine by itself. With work running, the user chooses:
/// drain and let it finish, stop it, or leave it running.
fn quit_app(app: &AppHandle) {
    let app = app.clone();
    // The dialog blocks, so never on the main thread.
    std::thread::spawn(move || {
        let engine = app.state::<Engine>();
        let info = engine.when_quitting();
        let active = info
            .as_ref()
            .and_then(|i| engine_http::status(i).ok())
            .map_or(0, |s| s.active_work);
        if let (Some(info), true) = (info, active > 0) {
            show_main(&app);
            let runs = if active == 1 {
                "1 run is".to_string()
            } else {
                format!("{active} runs are")
            };
            // Escape and the close button pick the last label, so it must be the harmless one.
            // quirk: PLATFORM-022
            let choice = message(&app, format!(
                    "{runs} still working.\n\nWait: no new work starts, the engine finishes what's \
                     running and then exits.\nStop: running work is stopped now.\nLeave it running: \
                     only this window closes."
                ))
                .title(format!("Quit {}", app.package_info().name))
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::YesNoCancelCustom(WAIT.into(), STOP.into(), LEAVE.into()))
                .blocking_show_with_result();
            let mode = match &choice {
                MessageDialogResult::Custom(label) if label == WAIT => Some("wait"),
                MessageDialogResult::Custom(label) if label == STOP => Some("stop"),
                _ => None,
            };
            log_line(
                &engine.home,
                &format!("tray quit with {active} active: {choice:?}"),
            );
            if let Some(mode) = mode {
                engine.hold(true);
                if let Err(e) = engine_http::drain(&info, mode) {
                    log_line(&engine.home, &format!("drain({mode}) failed: {e}"));
                }
            }
        }
        app.exit(0);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Escape, the dialog's close button and its errors come back as Cancel, and rfd's own words
    /// ("Ok", "Yes") must never pass for "stop the agents".
    #[test]
    fn only_its_own_button_stops_the_agents() {
        let custom = |label: &str| close_choice(&MessageDialogResult::Custom(label.into()));
        assert_eq!(custom(STOP_AND_QUIT), CloseChoice::Stop);
        assert_eq!(custom(LEAVE_THEM), CloseChoice::Leave);
        assert_eq!(custom(CANCEL), CloseChoice::Cancel);
        assert_eq!(custom("anything else"), CloseChoice::Cancel);
        for answer in [
            MessageDialogResult::Ok,
            MessageDialogResult::Yes,
            MessageDialogResult::No,
            MessageDialogResult::Cancel,
        ] {
            assert_eq!(close_choice(&answer), CloseChoice::Cancel);
        }
    }
}
