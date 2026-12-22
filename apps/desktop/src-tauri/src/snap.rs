//! Windows 11's Snap Layouts on the app-drawn maximize button. The flyout opens when the window
//! under the pointer answers WM_NCHITTEST with HTMAXBUTTON, but WebView2 takes the mouse, so the
//! page can't. A transparent child window of ours lies exactly over the button the web view drew
//! (it says where, `shell_window_caption`): it answers HTMAXBUTTON, maximizes or restores on a
//! click, and reports hover and press, which the web view draws (`ShellWindowState`).
// quirk: PLATFORM-030

use std::sync::Mutex;
use std::sync::Once;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{PhysicalSize, WebviewWindow, Window};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, TrackMouseEvent,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, FindWindowExW, GA_ROOT, GetAncestor, GetWindowRect,
    HTMAXBUTTON, HTNOWHERE, HWND_TOP, IsZoomed, LWA_ALPHA, PostMessageW, RegisterClassExW,
    SC_MAXIMIZE, SC_RESTORE, SW_HIDE, SWP_NOACTIVATE, SWP_SHOWWINDOW, SetLayeredWindowAttributes,
    SetWindowPos, ShowWindow, WM_NCDESTROY, WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN,
    WM_NCLBUTTONUP, WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WM_NCRBUTTONDBLCLK, WM_NCRBUTTONDOWN,
    WM_NCRBUTTONUP, WM_SYSCOMMAND, WNDCLASSEXW, WS_CHILD, WS_CLIPSIBLINGS, WS_EX_LAYERED,
    WS_EX_NOREDIRECTIONBITMAP,
};
use windows_sys::w;

use crate::chrome::{CaptionRect, update};

/// The target and the button it covers. HWNDs aren't Send, so it's kept as a number; only the
/// main thread (commands, window events, the window procedure) touches it.
struct Target {
    hwnd: isize,
    rect: Option<CaptionRect>,
}

static TARGET: Mutex<Option<Target>> = Mutex::new(None);
/// Asked for WM_NCMOUSELEAVE since the pointer came in.
static TRACKING: AtomicBool = AtomicBool::new(false);

/// The web view drew the maximize button at `rect`, or took the buttons away (`None`).
pub fn place(window: &WebviewWindow, rect: Option<CaptionRect>) {
    let Ok(parent) = window.hwnd() else { return };
    let parent = parent.0 as HWND;
    let hwnd = {
        let mut target = TARGET.lock().unwrap_or_else(|p| p.into_inner());
        let hwnd = match target.as_ref() {
            Some(t) => t.hwnd as HWND,
            None if rect.is_some() => match create(parent) {
                Some(h) => h,
                None => return,
            },
            None => return,
        };
        *target = Some(Target {
            hwnd: hwnd as isize,
            rect,
        });
        hwnd
    };
    let size = window.inner_size().unwrap_or_default();
    let scale = window.scale_factor().unwrap_or(1.0);
    put(hwnd, parent, rect.and_then(|r| bounds(size, scale, &r)));
}

/// The window was resized or moved to another monitor: the button moved with its right edge.
pub fn follow(window: &Window) {
    let (hwnd, rect) = {
        let target = TARGET.lock().unwrap_or_else(|p| p.into_inner());
        match target.as_ref() {
            Some(Target {
                hwnd,
                rect: Some(rect),
            }) => (*hwnd as HWND, *rect),
            _ => return,
        }
    };
    let Ok(parent) = window.hwnd() else { return };
    let size = window.inner_size().unwrap_or_default();
    let scale = window.scale_factor().unwrap_or(1.0);
    // Minimized (no client area): leave it where it was.
    if let Some(b) = bounds(size, scale, &rect) {
        put(hwnd, parent.0 as HWND, Some(b));
    }
}

/// The target's place in the window's client pixels: the button's CSS rect, anchored to the
/// top-right corner, at the window's scale. `None` while the window has no client area.
fn bounds(client: PhysicalSize<u32>, scale: f64, r: &CaptionRect) -> Option<(i32, i32, i32, i32)> {
    let px = |v: f64| (v * scale).round() as i32;
    let width = px(r.width);
    let x = client.width as i32 - px(r.right) - width;
    (client.width > 0 && client.height > 0 && x >= 0).then_some((x, px(r.top), width, px(r.height)))
}

/// The target's window class, registered on first use.
fn class() -> *const u16 {
    static REGISTER: Once = Once::new();
    let class = w!("MythraSnapTarget");
    // SAFETY: registers a class whose procedure is `target_proc`; it lives as long as the process.
    REGISTER.call_once(|| unsafe {
        let wc = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            style: 0,
            lpfnWndProc: Some(target_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: GetModuleHandleW(std::ptr::null()),
            hIcon: std::ptr::null_mut(),
            hCursor: std::ptr::null_mut(),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: class,
            hIconSm: std::ptr::null_mut(),
        };
        RegisterClassExW(&wc);
    });
    class
}

fn create(parent: HWND) -> Option<HWND> {
    // SAFETY: plain Win32 calls on the main thread, which owns `parent`.
    unsafe {
        // Layered with no redirection bitmap: it has nothing to draw, so the button the web view
        // drew shows through, yet at full alpha it still gets the pointer. Windows allows layered
        // child windows only to apps whose manifest declares Windows 8 or later (build.rs).
        let hwnd = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_NOREDIRECTIONBITMAP,
            class(),
            std::ptr::null(),
            WS_CHILD | WS_CLIPSIBLINGS,
            0,
            0,
            0,
            0,
            parent,
            std::ptr::null_mut(),
            GetModuleHandleW(std::ptr::null()),
            std::ptr::null(),
        );
        if hwnd.is_null() {
            return None;
        }
        SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
        Some(hwnd)
    }
}

fn put(hwnd: HWND, parent: HWND, bounds: Option<(i32, i32, i32, i32)>) {
    // SAFETY: both windows belong to the main thread, which runs this.
    unsafe {
        let Some((x, y, w, h)) = bounds else {
            ShowWindow(hwnd, SW_HIDE);
            pointer_left();
            return;
        };
        // Under Tauri's strip along the top edge (it resizes the window from there while it isn't
        // maximized), over the web view. Without the strip, on top.
        let strip = FindWindowExW(
            parent,
            std::ptr::null_mut(),
            w!("TAURI_DRAG_RESIZE_BORDERS"),
            std::ptr::null(),
        );
        let after = if strip.is_null() { HWND_TOP } else { strip };
        SetWindowPos(hwnd, after, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
    }
}

fn pointer_left() {
    TRACKING.store(false, Ordering::Relaxed);
    update(|s| {
        s.maximize_hover = false;
        s.maximize_pressed = false;
    });
}

unsafe extern "system" fn target_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    // SAFETY: called by the system with this window's own messages, on the main thread.
    unsafe {
        match msg {
            WM_NCHITTEST => {
                // Accessibility tools can ask about points outside the window.
                let (x, y) = (
                    lparam as u16 as i16 as i32,
                    (lparam >> 16) as u16 as i16 as i32,
                );
                let mut r = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                let inside = GetWindowRect(hwnd, &mut r) != 0
                    && (r.left..r.right).contains(&x)
                    && (r.top..r.bottom).contains(&y);
                return (if inside { HTMAXBUTTON } else { HTNOWHERE }) as LRESULT;
            }
            WM_NCMOUSEMOVE => {
                if !TRACKING.swap(true, Ordering::Relaxed) {
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE | TME_NONCLIENT,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    TrackMouseEvent(&mut track);
                }
                update(|s| s.maximize_hover = true);
                // Default handling too: it is what opens the Snap Layouts flyout.
            }
            WM_NCMOUSELEAVE => pointer_left(),
            // The window closed after a crash (revive.rs): the next one gets a target of its own.
            WM_NCDESTROY => {
                pointer_left();
                *TARGET.lock().unwrap_or_else(|p| p.into_inner()) = None;
            }
            // The button is ours to press; the default handling would treat this window as the one
            // to maximize.
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
                update(|s| s.maximize_pressed = true);
                return 0;
            }
            WM_NCLBUTTONUP => {
                let pressed = update(|s| std::mem::replace(&mut s.maximize_pressed, false));
                if pressed {
                    let root = GetAncestor(hwnd, GA_ROOT);
                    let command = if IsZoomed(root) != 0 {
                        SC_RESTORE
                    } else {
                        SC_MAXIMIZE
                    };
                    PostMessageW(root, WM_SYSCOMMAND, command as WPARAM, 0);
                }
                return 0;
            }
            WM_NCRBUTTONDOWN | WM_NCRBUTTONUP | WM_NCRBUTTONDBLCLK => return 0,
            _ => {}
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DestroyWindow, SendMessageW, WS_OVERLAPPEDWINDOW, WS_VISIBLE,
    };

    const BUTTON: CaptionRect = CaptionRect {
        right: 46.0,
        top: 0.0,
        width: 46.0,
        height: 44.0,
    };

    #[test]
    fn covers_the_maximize_button_at_any_scale() {
        let at = |w, h, scale| bounds(PhysicalSize::new(w, h), scale, &BUTTON);
        assert_eq!(at(1280, 800, 1.0), Some((1188, 0, 46, 44)));
        assert_eq!(at(1920, 1080, 1.5), Some((1782, 0, 69, 66)));
        assert_eq!(at(2560, 1440, 2.0), Some((2376, 0, 92, 88)));
        // Minimized, or narrower than the buttons: nowhere.
        assert_eq!(at(0, 0, 1.0), None);
        assert_eq!(at(60, 40, 1.0), None);
    }

    #[test]
    fn answers_maximize_button_to_hit_tests() {
        // SAFETY: hidden windows of this test's own, destroyed at the end. Not layered: the test
        // binary has no manifest (build.rs gives the app's to the app only).
        unsafe {
            let parent = CreateWindowExW(
                0,
                w!("STATIC"),
                w!("Snap target hit test"),
                WS_OVERLAPPEDWINDOW,
                -2000,
                -2000,
                400,
                300,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            assert!(!parent.is_null());
            let target = CreateWindowExW(
                0,
                class(),
                std::ptr::null(),
                WS_CHILD | WS_VISIBLE,
                300,
                0,
                46,
                44,
                parent,
                std::ptr::null_mut(),
                GetModuleHandleW(std::ptr::null()),
                std::ptr::null(),
            );
            assert!(!target.is_null());
            let mut r = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            assert_ne!(GetWindowRect(target, &mut r), 0);
            let at = |x: i32, y: i32| {
                let point = ((y as u16 as u32) << 16 | x as u16 as u32) as LPARAM;
                SendMessageW(target, WM_NCHITTEST, 0, point)
            };
            assert_eq!(at(r.left + 10, r.top + 10), HTMAXBUTTON as LRESULT);
            assert_eq!(at(r.right - 1, r.bottom - 1), HTMAXBUTTON as LRESULT);
            assert_eq!(at(r.right, r.top), HTNOWHERE as LRESULT);
            DestroyWindow(parent);
        }
    }
}
