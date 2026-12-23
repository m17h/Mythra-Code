//! Tells the web view whether the user has the window in front of them (`ShellWindowState.inFront`).
//! WebView2 can't: it calls a minimized or hidden window visible and keeps drawing it, and gives a
//! window that opened behind another program the focus.
// quirk: PLATFORM-048

use std::sync::OnceLock;
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::time::Duration;

use tauri::AppHandle;

use crate::{chrome, tray};

/// Wakes the thread that asks the OS. Asking there keeps it out of window procedures and hooks.
static ASK: OnceLock<Sender<()>> = OnceLock::new();

/// Windows can announce the change a moment before `GetForegroundWindow` agrees, and then says nothing
/// more. So it's asked again this long after the last announcement, and after that answer.
const AGAIN: [Duration; 2] = [Duration::from_millis(100), Duration::from_millis(500)];

/// Something changed that may have brought the window forward or put it behind.
pub fn check() {
    if let Some(tx) = ASK.get() {
        let _ = tx.send(());
    }
}

/// Call once, on the main thread: Windows calls the hook through that thread's message loop.
pub fn follow(app: &AppHandle) {
    let (tx, rx) = channel::<()>();
    if ASK.set(tx).is_err() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let mut again = AGAIN.iter();
        loop {
            let news = match again.next() {
                Some(wait) => rx.recv_timeout(*wait),
                None => rx.recv().map_err(RecvTimeoutError::from),
            };
            match news {
                Ok(()) => again = AGAIN.iter(),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            let front = tray::window_in_front(&app);
            chrome::update(|s| s.in_front = front);
        }
    });
    #[cfg(windows)]
    hook();
    check();
}

/// Every change of the foreground window, whichever program's it is. The window's own focus events
/// aren't enough: one that opened behind has had its "focused" already when the user gets to it.
#[cfg(windows)]
fn hook() {
    use windows_sys::Win32::UI::Accessibility::SetWinEventHook;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT,
    };
    // SAFETY: `changed` is a static function with the signature Windows asks for. The hook lasts as
    // long as the process.
    unsafe {
        SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            std::ptr::null_mut(),
            Some(changed),
            0,
            0,
            WINEVENT_OUTOFCONTEXT,
        );
    }
}

#[cfg(windows)]
unsafe extern "system" fn changed(
    _hook: windows_sys::Win32::UI::Accessibility::HWINEVENTHOOK,
    _event: u32,
    _window: windows_sys::Win32::Foundation::HWND,
    _object: i32,
    _child: i32,
    _thread: u32,
    _time: u32,
) {
    check();
}
