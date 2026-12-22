//! The tray: Open, the count of things that need the user (from `watch.rs`), and Quit that asks
//! first while work is running (lifecycle.md §10.2). Also what closing the window does (M3.23):
//! hide to the tray, or quit the app and the engine, asking once while agents work.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tauri::image::Image;
use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

use tauri::{AppHandle, Manager, WebviewWindow, Wry};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

use crate::engine::Engine;
use crate::engine_http;
use crate::paths::log_line;
use crate::revive;
use crate::updater;
use crate::watch::Watch;

const WAIT: &str = "Wait for running work";
const STOP: &str = "Stop it";
const LEAVE: &str = "Leave it running";
const STOP_AND_QUIT: &str = "Stop them and quit";
const CANCEL: &str = "Cancel";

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
    let count = MenuItem::with_id(app, "count", "Nothing needs you", true, None::<&str>)?;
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
        0 => "Nothing needs you".to_string(),
        1 => "1 thing needs you".to_string(),
        n => format!("{n} things need you"),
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

pub fn show_main(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else {
        return revive::reopen(app);
    };
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
}

/// The window's close button. "Keep running in the tray" hides the window as before; "Quit" (the
/// default) closes the app and asks the engine to stop: at once when nothing runs, or after one
/// dialog ("Stop them and quit" / "Cancel") while agents work. Stopped runs show as interrupted
/// the next time, as after any stop.
pub fn window_close_requested(app: &AppHandle) {
    if app.state::<Watch>().settings().close_to_tray {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.hide();
        }
        return;
    }
    if CLOSING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    // The status call and the dialog block, so never on the main thread.
    std::thread::spawn(move || {
        let quit = confirm_close_quit(&app);
        CLOSING.store(false, Ordering::SeqCst);
        if quit {
            app.exit(0);
        }
    });
}

/// Whether to quit, after asking the engine to stop. False: the user chose Cancel.
fn confirm_close_quit(app: &AppHandle) -> bool {
    let engine = app.state::<Engine>();
    // No engine known: there's nothing to stop.
    let Some(info) = engine.cached() else {
        return true;
    };
    let active = engine_http::status(&info).map_or(0, |s| s.active_work);
    let mode = if active > 0 {
        let working = if active == 1 {
            "1 agent or command is".to_string()
        } else {
            format!("{active} agents or commands are")
        };
        // Escape and the close button pick the last label, so it must be the harmless one.
        // quirk: PLATFORM-022
        let choice = app
            .dialog()
            .message(format!(
                "{working} still working.\n\nQuitting stops them; they show as interrupted the \
                 next time you open {name}.",
                name = app.package_info().name
            ))
            .title(format!("Quit {}", app.package_info().name))
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                STOP_AND_QUIT.into(),
                CANCEL.into(),
            ))
            .blocking_show_with_result();
        log_line(
            &engine.home,
            &format!("window close with {active} active: {choice:?}"),
        );
        if !matches!(&choice, MessageDialogResult::Custom(label) if label == STOP_AND_QUIT) {
            return false;
        }
        "stop"
    } else {
        // Nothing runs: the engine exits at once. Work that starts meanwhile still finishes.
        "wait"
    };
    if let Err(e) = engine_http::drain(&info, mode) {
        log_line(&engine.home, &format!("close: drain({mode}) failed: {e}"));
    }
    true
}

/// Quitting the shell never stops the engine by itself. With work running, the user chooses:
/// drain and let it finish, stop it, or leave it running.
fn quit_app(app: &AppHandle) {
    let app = app.clone();
    // The dialog blocks, so never on the main thread.
    std::thread::spawn(move || {
        let engine = app.state::<Engine>();
        let info = engine.cached();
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
            let choice = app
                .dialog()
                .message(format!(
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
                if let Err(e) = engine_http::drain(&info, mode) {
                    log_line(&engine.home, &format!("drain({mode}) failed: {e}"));
                }
            }
        }
        app.exit(0);
    });
}
