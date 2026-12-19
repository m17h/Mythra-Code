//! The tray: Show, and Quit that asks first while work is running (lifecycle.md §10.2).

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

use crate::engine::Engine;
use crate::engine_http;
use crate::paths::log_line;

const WAIT: &str = "Wait for running work";
const STOP: &str = "Stop it";
const LEAVE: &str = "Leave it running";

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let name = app.package_info().name.clone();
    let show = MenuItem::with_id(app, "show", format!("Show {name}"), true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&show, &PredefinedMenuItem::separator(app)?, &quit_item],
    )?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip(&name)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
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
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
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
