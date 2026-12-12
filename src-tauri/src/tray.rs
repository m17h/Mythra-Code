//! Optional status icon in the macOS menu bar / Windows notification area.
//! Off by default. It shows how many threads are working or waiting for
//! approval. A separate opt-in keeps the existing window alive on Close.
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, Wry,
};

const TRAY_ID: &str = "mythra-status";
/// Native escape hatch for an unreadable custom theme: native menus are never
/// styled by app CSS. The webview listens and switches to the default theme.
pub(crate) const CUSTOM_THEME_RESET_EVENT: &str = "custom-theme-reset";

#[derive(Default)]
pub(crate) struct TrayState {
    status_item: Mutex<Option<MenuItem<Wry>>>,
    keep_running: AtomicBool,
    quitting: AtomicBool,
}

impl TrayState {
    pub(super) fn quitting(&self) -> bool {
        self.quitting.load(Ordering::Acquire)
    }

    pub(super) fn request_quit(&self, value: bool) {
        self.quitting.store(value, Ordering::Release);
    }

    pub(super) fn hide_on_close(&self, app: &AppHandle) -> bool {
        if self.quitting.swap(false, Ordering::AcqRel)
            || !self.keep_running.load(Ordering::Acquire)
            || app.tray_by_id(TRAY_ID).is_none()
        {
            return false;
        }
        app.get_webview_window("main").is_some_and(|window| window.hide().is_ok())
    }
}

pub(super) fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit_to("main", "mythra://show-workspace", ());
    }
}

/// Explicitly release the desktop client. The native status icon must
/// already be available as a way back, even if the preference changed
/// while the confirmation was open. Ordinary Close keeps its old behavior.
#[tauri::command]
pub(crate) fn tray_background(
    window: tauri::WebviewWindow,
    state: State<'_, TrayState>,
) -> Result<(), String> {
    if window.label() != "main" || state.quitting()
        || !state.keep_running.load(Ordering::Acquire)
        || window.app_handle().tray_by_id(TRAY_ID).is_none()
    {
        return Err("Enable the status icon and Keep running on close before working in the background.".into());
    }
    window.hide().map_err(|error| error.to_string())
}

fn status_text(working: u32, approvals: u32) -> String {
    let working_text = match working {
        0 => "No threads working".to_string(),
        1 => "1 thread working".to_string(),
        count => format!("{count} threads working"),
    };
    match approvals {
        0 => working_text,
        1 => format!("{working_text} · 1 waiting for approval"),
        count => format!("{working_text} · {count} waiting for approval"),
    }
}

#[tauri::command]
pub(crate) fn tray_configure(app: AppHandle, state: State<'_, TrayState>, enabled: bool, keep_running: Option<bool>) -> Result<(), String> {
    let mut status_item = state.status_item.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let background = enabled && keep_running.unwrap_or(false);
    if !background && state.keep_running.swap(false, Ordering::AcqRel)
        && app.get_webview_window("main").is_some_and(|window| !window.is_visible().unwrap_or(true))
    {
        show_main_window(&app);
    }
    if !enabled {
        status_item.take();
        let _ = app.remove_tray_by_id(TRAY_ID);
        return Ok(());
    }
    if status_item.is_some() && app.tray_by_id(TRAY_ID).is_some() {
        state.keep_running.store(background, Ordering::Release);
        return Ok(());
    }
    let status = MenuItem::with_id(&app, "tray-status", status_text(0, 0), false, None::<&str>)
        .map_err(|error| error.to_string())?;
    let separator = PredefinedMenuItem::separator(&app).map_err(|error| error.to_string())?;
    let show = MenuItem::with_id(&app, "tray-show", "Show Mythra Code", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let reset_theme = MenuItem::with_id(&app, "tray-reset-theme", "Use default theme", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let quit = MenuItem::with_id(&app, "tray-quit", "Quit Mythra Code", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let menu = Menu::with_items(&app, &[&status, &separator, &show, &reset_theme, &quit]).map_err(|error| error.to_string())?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Mythra Code")
        .menu(&menu)
        .on_menu_event(|app, event| {
            match event.id().as_ref() {
                "tray-show" => show_main_window(app),
                "tray-quit" => {
                    show_main_window(app);
                    app.exit(0);
                }
                "tray-reset-theme" => {
                    show_main_window(app);
                    let _ = app.emit(CUSTOM_THEME_RESET_EVENT, ());
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            // Windows: a left click opens the app; the menu stays on the right
            // button. macOS shows the menu on click, which includes Show.
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                if !cfg!(target_os = "macos") {
                    show_main_window(tray.app_handle());
                }
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    if !cfg!(target_os = "macos") {
        builder = builder.show_menu_on_left_click(false);
    }
    builder.build(&app).map_err(|error| error.to_string())?;
    *status_item = Some(status);
    state.keep_running.store(background, Ordering::Release);
    Ok(())
}

#[tauri::command]
pub(crate) fn tray_status(app: AppHandle, state: State<'_, TrayState>, working: u32, approvals: u32, machine: Option<String>) -> Result<(), String> {
    let status_item = state.status_item.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(item) = status_item.as_ref() else {
        return Ok(());
    };
    let mut text = status_text(working, approvals);
    // Device names come from the network: keep this to one short plain line.
    if let Some(name) = machine.map(|name| name.chars().filter(|c| !c.is_control()).take(64).collect::<String>()).filter(|name| !name.is_empty()) {
        text = format!("{name} · {text}");
    }
    item.set_text(&text).map_err(|error| error.to_string())?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(format!("Mythra Code · {text}")));
    }
    Ok(())
}
