//! Tells the web view whether the user has the window in front of them (`ShellWindowState.inFront`).
//! WebView2 can't: it calls a minimized or hidden window visible and keeps drawing it, and gives a
//! window that opened behind another program the focus.
// quirk: PLATFORM-048

use std::sync::OnceLock;
#[cfg(windows)]
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::time::Duration;

use tauri::AppHandle;
#[cfg(windows)]
use tauri::Manager;

use crate::{chrome, tray};

/// Wakes the thread that asks the OS. Asking there keeps it out of window procedures and hooks.
static ASK: OnceLock<Sender<()>> = OnceLock::new();

/// Windows can announce the change a moment before `GetForegroundWindow` agrees, and then says nothing
/// more. So it's asked again this long after the last announcement, and after that answer.
const AGAIN: [Duration; 2] = [Duration::from_millis(100), Duration::from_millis(500)];

/// It also announces a window that opens behind another program, and is silent when the user gets to it
/// seconds or hours later. So while the last one announced is ours and isn't in front, it's asked this often.
const BEHIND: Duration = Duration::from_millis(250);

/// The window Windows last announced. 0 until it has: ours opened before anything listened.
#[cfg(windows)]
static ANNOUNCED: AtomicUsize = AtomicUsize::new(0);

/// How long until it's asked again without news; `None` waits for news. `asked` counts the answers
/// since the last news, `ours` is whether that announced our window.
fn next_ask(asked: usize, ours: bool, front: bool) -> Option<Duration> {
    let behind = (ours && !front).then_some(BEHIND);
    AGAIN.get(asked).copied().or(behind)
}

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
        let (mut asked, mut front) = (0, false);
        loop {
            let news = match next_ask(asked, announced(&app), front) {
                Some(wait) => rx.recv_timeout(wait),
                None => rx.recv().map_err(RecvTimeoutError::from),
            };
            match news {
                Ok(()) => asked = 0,
                Err(RecvTimeoutError::Timeout) => asked += 1,
                Err(RecvTimeoutError::Disconnected) => return,
            }
            front = tray::window_in_front(&app);
            chrome::update(|s| s.in_front = front);
        }
    });
    #[cfg(windows)]
    hook();
    check();
}

/// Whether the window Windows last announced is ours.
#[cfg(windows)]
fn announced(app: &AppHandle) -> bool {
    let last = ANNOUNCED.load(Ordering::Relaxed);
    let ours = app
        .get_webview_window(chrome::MAIN)
        .and_then(|w| w.hwnd().ok());
    ours.is_some_and(|h| last == 0 || h.0 as usize == last)
}

#[cfg(not(windows))]
fn announced(_app: &AppHandle) -> bool {
    false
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
    window: windows_sys::Win32::Foundation::HWND,
    _object: i32,
    _child: i32,
    _thread: u32,
    _time: u32,
) {
    ANNOUNCED.store(window as usize, Ordering::Relaxed);
    check();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_that_opened_behind_is_asked_about_until_it_is_in_front() {
        // Each piece of news gets its two extra looks, whatever the answers are.
        assert_eq!(next_ask(0, false, true), Some(AGAIN[0]));
        assert_eq!(next_ask(1, false, false), Some(AGAIN[1]));
        // Announced, but still behind: Windows says nothing more when that changes.
        assert_eq!(next_ask(2, true, false), Some(BEHIND));
        assert_eq!(next_ask(9000, true, false), Some(BEHIND));
        // In front, or another program's window was announced: the next change is news.
        assert_eq!(next_ask(2, true, true), None);
        assert_eq!(next_ask(2, false, false), None);
    }
}
