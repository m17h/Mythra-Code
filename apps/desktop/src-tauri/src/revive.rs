//! A crashed window comes back. A program that hooks into WebView2, such as an overlay, can take its
//! browser process down. The window is dead for good then: a reload does nothing, and the buttons
//! that would close it were the web view's. The engine and its agents are processes of their own and
//! don't notice, so the shell puts a new window in its place. When only the page's process ended, a
//! reload is enough, and it keeps the user's place. On a Mac only the page's process can end.
// quirk: PLATFORM-021

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, WebviewWindow, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::chrome::{self, MAIN};
use crate::engine::Engine;
use crate::paths::log_line;
use crate::tray;

/// A window that keeps crashing doesn't come back by itself forever: this often in this long, then the
/// user decides.
const LIMIT: usize = 2;
const WITHIN: Duration = Duration::from_secs(120);

static CAME_BACK: Mutex<Vec<Instant>> = Mutex::new(Vec::new());
/// A new window is being made: asking for it again does nothing.
static OPENING: AtomicBool = AtomicBool::new(false);

/// Listens for the end of the processes behind the window's web view.
#[cfg(windows)]
pub fn watch(window: &WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND as Kind,
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED as BROWSER,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED as PAGE,
    };
    use webview2_com::ProcessFailedEventHandler;

    let app = window.app_handle().clone();
    let _ = window.with_webview(move |webview| {
        let handle = app.clone();
        let ended = ProcessFailedEventHandler::create(Box::new(move |_, event| {
            let Some(event) = event else { return Ok(()) };
            let mut kind = Kind::default();
            // SAFETY: WebView2's own event, for the length of this call.
            unsafe { event.ProcessFailedKind(&mut kind)? };
            // The rest (graphics, audio, the frame of a visual) doesn't take the page along.
            if kind == BROWSER || kind == PAGE {
                crashed(&handle, kind == BROWSER);
            }
            Ok(())
        }));
        // SAFETY: Tauri runs this on the main thread, which owns the web view.
        let listening = unsafe {
            let view = webview.controller().CoreWebView2();
            view.and_then(|view| view.add_ProcessFailed(&ended, &mut 0))
        };
        if let Err(e) = listening {
            log(&app, &format!("not listening for crashes: {e}"));
        }
    });
}

/// `whole`: all of WebView2, not just the page.
pub fn crashed(app: &AppHandle, whole: bool) {
    let app = app.clone();
    // Not from inside WebView2's event: a new window needs the main thread free.
    std::thread::spawn(move || {
        let what = if whole { "the web view" } else { "the page" };
        let again = may_come_back(&mut came_back(), Instant::now());
        let next = if again {
            "bringing it back"
        } else {
            "asking first"
        };
        log(&app, &format!("{what} crashed, {next}"));
        let Some(window) = app.get_webview_window(MAIN) else {
            return;
        };
        if again && !whole {
            let _ = window.reload();
            return;
        }
        // Hidden in the tray: the new window waits until the user asks for it.
        let hidden = !window.is_visible().unwrap_or(true);
        if !close(&window) {
            log(&app, "the crashed window didn't close");
        } else if !hidden && (again || ask(&app)) {
            tray::show_main(&app);
        }
    });
}

/// Closes the window and waits until the next one can have its label.
fn close(window: &WebviewWindow) -> bool {
    let (tx, closed) = channel();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            let _ = tx.send(());
        }
    });
    window.destroy().is_ok() && closed.recv_timeout(Duration::from_secs(10)).is_ok()
}

fn ask(app: &AppHandle) -> bool {
    let name = &app.package_info().name;
    // quirk: PLATFORM-022
    app.dialog()
        .message(format!(
            "The window of {name} keeps crashing, so it was closed. Your agents aren't affected.\n\n\
             Another program that draws over windows, such as a frame rate counter, can cause this."
        ))
        .title(name)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Open it again".into(),
            "Not now".into(),
        ))
        .blocking_show()
}

/// Makes the main window again. The app goes on without one after a crash until someone wants it.
pub fn reopen(app: &AppHandle) {
    if OPENING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    // Tauri can't make a window from the main thread's own events (the tray's clicks).
    std::thread::spawn(move || {
        match chrome::create_main_window(&app) {
            Ok(_) => tray::mark_window(&app),
            Err(e) => log(&app, &format!("couldn't make a new window: {e}")),
        }
        OPENING.store(false, Ordering::SeqCst);
    });
}

fn came_back() -> std::sync::MutexGuard<'static, Vec<Instant>> {
    CAME_BACK.lock().unwrap_or_else(|p| p.into_inner())
}

/// Whether the window may come back by itself `now`, and if so, counts it.
fn may_come_back(before: &mut Vec<Instant>, now: Instant) -> bool {
    before.retain(|at| now.duration_since(*at) < WITHIN);
    let may = before.len() < LIMIT;
    if may {
        before.push(now);
    }
    may
}

fn log(app: &AppHandle, msg: &str) {
    log_line(&app.state::<Engine>().home, &format!("window: {msg}"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_that_keeps_crashing_stops_coming_back_by_itself() {
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        let mut before = Vec::new();
        assert!(may_come_back(&mut before, at(0)));
        assert!(may_come_back(&mut before, at(50)));
        assert!(!may_come_back(&mut before, at(100)));
        // The one that didn't come back isn't counted, and the first is now long enough ago.
        assert!(may_come_back(&mut before, at(121)));
        assert!(!may_come_back(&mut before, at(122)));
    }
}
