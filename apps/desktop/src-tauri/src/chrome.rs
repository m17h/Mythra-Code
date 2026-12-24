//! The main window's frame (layout.md › Platform). On Windows the shell draws no title bar: the web
//! view draws the caption buttons in `--caption-zone`, drags the window from its top bars, and calls
//! the commands below (`SHELL_COMMANDS.window*` in packages/protocol/src/shell.ts). Windows 11's
//! Snap Layouts get a target of their own over the maximize button (snap.rs). On macOS the title bar
//! is see-through and the page runs under it: the system's own three buttons sit in the page's top
//! bar, which leaves `--lights-zone` free. The platform differences live here and in snap.rs.

use std::sync::mpsc::{Sender, channel};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent,
};

use crate::engine::Engine;
#[cfg(windows)]
use crate::mode::BROWSER_ARGS;
use crate::mode::Mode;
use crate::paths::{log_line, window_files};
use crate::tray;
use crate::watch::Watch;

pub const MAIN: &str = "main";
/// `SHELL_EVENTS.window`.
const WINDOW_EVENT: &str = "mythra:window";

/// Runs before any page script: the frame is the web view's to draw (`SHELL_CHROME_GLOBAL`).
#[cfg(windows)]
const APP_CHROME: &str = r#"Object.defineProperty(globalThis,"__MYTHRA_CHROME__",{value:"app"});"#;
#[cfg(target_os = "macos")]
const APP_CHROME: &str = r#"Object.defineProperty(globalThis,"__MYTHRA_CHROME__",{value:"mac"});"#;

/// `ShellWindowState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    /// The window is open, minimized or not. False once it went to the tray.
    pub shown: bool,
    /// The user has the window in front of them (front.rs).
    pub in_front: bool,
    pub maximized: bool,
    /// macOS takes its three buttons away then.
    pub fullscreen: bool,
    pub maximize_hover: bool,
    pub maximize_pressed: bool,
}

static STATE: Mutex<WindowState> = Mutex::new(WindowState {
    shown: true,
    in_front: false,
    maximized: false,
    fullscreen: false,
    maximize_hover: false,
    maximize_pressed: false,
});

/// Wakes the thread that sends the state to the web view. Sending from one thread keeps the
/// events in order, and never from inside a window procedure (snap.rs changes the state there).
static EMIT: OnceLock<Sender<()>> = OnceLock::new();

/// `ShellCaptionRect`: an app-drawn caption button, in CSS px from the window's top-right corner.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct CaptionRect {
    pub right: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

impl CaptionRect {
    /// The protocol's bounds; anything else from the web view is ignored.
    fn valid(&self) -> bool {
        let within = |v: f64, max: f64| v.is_finite() && (0.0..=max).contains(&v);
        within(self.right, 4096.0)
            && within(self.top, 4096.0)
            && within(self.width, 512.0)
            && within(self.height, 512.0)
            && self.width > 0.0
            && self.height > 0.0
    }
}

/// Builds the main window from tauri.conf.json, where it has `create: false` so that this module
/// decides its frame. After a crash it's made again (revive.rs).
pub fn create_main_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    // The thread a crashed page showed isn't on screen until the new one says so.
    app.state::<Watch>().shows(None, false);
    #[cfg(windows)]
    let window = {
        let home = app.state::<Engine>().home.clone();
        let log = |what: &str| log_line(&home, &format!("window: {what}"));
        // A try that fails has already made the window around the web view, so later ones stay hidden.
        crate::held::when_free(
            |again| {
                let window = window_builder(app)?.visible(!again).build()?;
                if again {
                    window.show()?;
                }
                Ok::<_, tauri::Error>(window)
            },
            log,
        )?
    };
    #[cfg(not(windows))]
    let window = window_builder(app)?.build()?;
    #[cfg(windows)]
    {
        crate::revive::watch(&window);
        let home = app.state::<Engine>().home.clone();
        crate::browser::tame(&window, move |what| log_line(&home, what));
    }
    #[cfg(target_os = "macos")]
    {
        let home = app.state::<Engine>().home.clone();
        crate::mac::web_view::tame(&window, move |what| log_line(&home, what));
    }
    start_emitter(app.clone());
    Ok(window)
}

fn window_builder(
    app: &AppHandle,
) -> tauri::Result<WebviewWindowBuilder<'_, tauri::Wry, AppHandle>> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN)
        .cloned()
        .ok_or(tauri::Error::WindowNotFound)?;
    let mode = Mode::saved(&app.state::<Engine>().home);
    let builder = WebviewWindowBuilder::from_config(app, &config)?
        .title(&app.package_info().name)
        // The app's own mode, never the system's, and no flash of the other one before the page paints.
        .theme(Some(mode.theme()))
        .background_color(mode.background())
        // Where agent visuals load their frame from (frame_host.rs), on every platform.
        .initialization_script(crate::frame_host::init_script());
    // No title bar; Tauri keeps the resize borders, and the default `shadow` keeps the system's
    // shadow and Windows 11's rounded corners.
    #[cfg(windows)]
    let builder = builder
        .decorations(false)
        .additional_browser_args(BROWSER_ARGS)
        // A browser's keys do nothing by themselves; browser.rs lets a few through.
        .browser_accelerator_keys(false)
        .initialization_script(APP_CHROME);
    // Not `dataDirectory` in tauri.conf.json: Tauri reads that as a path below `%LOCALAPPDATA%\main`.
    #[cfg(windows)]
    let builder = match window_files(&app.config().identifier, &app.state::<Engine>().home) {
        Some(folder) => builder.data_directory(folder),
        None => builder,
    };
    #[cfg(target_os = "macos")]
    let builder = {
        let builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(15.0, 24.0))
            .initialization_script(APP_CHROME);
        #[cfg(feature = "qa-driver")]
        let builder = builder.initialization_script(crate::mac::driver::init_script(app));
        // By name rather than by folder. macOS has these since 14, the oldest the app runs on is 14.5.
        match window_files(&app.config().identifier, &app.state::<Engine>().home) {
            Some(_) => builder.profile_identifier(*b"mythra-code-2.0w"),
            None => builder,
        }
    };
    Ok(builder)
}

fn start_emitter(app: AppHandle) {
    let (tx, rx) = channel::<()>();
    if EMIT.set(tx).is_err() {
        return;
    }
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            let state = *lock();
            let _ = app.emit_to(MAIN, WINDOW_EVENT, state);
        }
    });
}

fn lock() -> std::sync::MutexGuard<'static, WindowState> {
    STATE.lock().unwrap_or_else(|p| p.into_inner())
}

/// Changes the state; the web view hears about it when it changed.
pub fn update<R>(change: impl FnOnce(&mut WindowState) -> R) -> R {
    let mut state = lock();
    let before = *state;
    let out = change(&mut state);
    if *state != before {
        if let Some(tx) = EMIT.get() {
            let _ = tx.send(());
        }
    }
    out
}

/// Keeps the maximized state and the Snap Layouts target in step with the main window.
pub fn window_event(window: &Window, event: &WindowEvent) {
    if window.label() != MAIN {
        return;
    }
    if let WindowEvent::Focused(_) | WindowEvent::Resized(_) | WindowEvent::Destroyed = event {
        crate::front::check();
    }
    if let WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } = event {
        let maximized = window.is_maximized().unwrap_or(false);
        let fullscreen = window.is_fullscreen().unwrap_or(false);
        update(|s| (s.maximized, s.fullscreen) = (maximized, fullscreen));
        #[cfg(windows)]
        crate::snap::follow(window);
    }
}

#[tauri::command]
pub fn shell_window_state(window: WebviewWindow) -> WindowState {
    let maximized = window.is_maximized().unwrap_or(false);
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let in_front = tray::window_in_front(window.app_handle());
    update(|s| {
        s.maximized = maximized;
        s.fullscreen = fullscreen;
        s.in_front = in_front;
        *s
    })
}

/// The browser is done with a sign-in the app started, so the user comes back here.
#[tauri::command]
pub fn shell_window_show(app: AppHandle) {
    tray::show_main(&app);
}

#[tauri::command]
pub fn shell_window_minimize(window: WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
pub fn shell_window_toggle_maximize(window: WebviewWindow) {
    let _ = if window.is_maximized().unwrap_or(false) {
        window.unmaximize()
    } else {
        window.maximize()
    };
}

/// The app-drawn close button does what the system's close does (M3.23).
#[tauri::command]
pub fn shell_window_close(app: AppHandle) {
    tray::window_close_requested(&app);
}

#[tauri::command]
pub fn shell_window_start_drag(window: WebviewWindow) {
    let _ = window.start_dragging();
}

/// Where the web view drew the maximize button. Sync commands run on the main thread, which owns
/// the window, so snap.rs can create its child window here.
#[tauri::command]
pub fn shell_window_caption(window: WebviewWindow, maximize: Option<CaptionRect>) {
    let maximize = maximize.filter(CaptionRect::valid);
    #[cfg(windows)]
    crate::snap::place(&window, maximize);
    #[cfg(not(windows))]
    let _ = (window, maximize);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_matches_the_protocol_fixture() {
        let fixture = include_str!("../../../../packages/protocol/fixtures/v1/shell/window.json");
        let state = WindowState {
            shown: true,
            in_front: true,
            maximized: true,
            fullscreen: false,
            maximize_hover: true,
            maximize_pressed: false,
        };
        let want: serde_json::Value = serde_json::from_str(fixture).unwrap();
        assert_eq!(serde_json::to_value(state).unwrap(), want);
    }

    #[test]
    fn caption_layout_reads_the_protocol_fixture() {
        #[derive(Deserialize)]
        struct Args {
            maximize: Option<CaptionRect>,
        }
        let fixture = include_str!("../../../../packages/protocol/fixtures/v1/shell/caption.json");
        let args: Args = serde_json::from_str(fixture).unwrap();
        let rect = args.maximize.unwrap();
        assert!(rect.valid());
        assert_eq!((rect.right, rect.width, rect.height), (46.0, 46.0, 44.0));
        let bad = CaptionRect {
            width: f64::NAN,
            ..rect
        };
        assert!(!bad.valid());
    }
}
