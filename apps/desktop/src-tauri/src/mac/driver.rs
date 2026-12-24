//! Drives the page for a test on a Mac, where nothing like WebView2's debugging port exists. Built only
//! with the `qa-driver` feature, which no release has, and quiet unless its folder is there: `MYTHRA_QA_DIR`,
//! or `<data root>-qa`, which an app that has updated itself finds again.
//!
//! The test writes `<n>.js` into that folder, the body of an async function; its answer comes back as
//! `<n>.out`. `<n>.shot` gives `<n>.png`, a picture of the page, and `<n>.window` one of the whole window.
//! `<n>.menu`, holding "x y" from the window's bottom left, right-clicks there: what the menu would show
//! goes to `menu.out`, and no menu opens. `<n>.press` holds a button's label, and presses it if one of the
//! app's sheets has it: the answer is what the sheet says, or nothing.
//!
//! `<n>.command` holds a letter to press with ⌘, after "ctrl " with ⌃ too, as the keyboard would.
//!
//! For `pnpm perf` (input.rs): `<n>.keys` holds the ms between two keys and the text to type, `<n>.wheel`
//! "x y ms", x and y from the page's top left, and the deltas to scroll by for that long each. Both are
//! done when `<n>.out` is there. `<n>.pids` gives the processes of the page. After `<n>.covered` it's also drawn
//! at full speed while another window covers it.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use block2::RcBlock;
use objc2::runtime::AnyObject;
use objc2::{AnyThread, MainThreadMarker, Message, msg_send};
use objc2_app_kit::{
    NSApplication, NSBitmapImageFileType, NSBitmapImageRep, NSButton, NSEvent,
    NSEventModifierFlags, NSEventType, NSImage, NSTextField, NSView,
};
use objc2_core_foundation::{
    CFRetained, CFRunLoop, CGPoint, CGRect, CGSize, kCFRunLoopCommonModes,
};
use objc2_core_graphics::CGImage;
use objc2_foundation::{NSDictionary, NSError, NSString};
use objc2_web_kit::{WKContentWorld, WKWebView};
use tauri::{AppHandle, Manager};

use super::input;
use crate::chrome::MAIN;
use crate::engine::Engine;
use crate::paths::beside;

static FOLDER: OnceLock<Option<PathBuf>> = OnceLock::new();

fn find(home: &Path) -> Option<PathBuf> {
    let given = std::env::var_os("MYTHRA_QA_DIR").map(PathBuf::from);
    given.or_else(|| Some(beside(home, "qa")).filter(|dir| dir.is_dir()))
}

fn folder() -> Option<&'static PathBuf> {
    FOLDER.get()?.as_ref()
}

/// `init.js` runs before the page's own scripts. What's asked later counts as the user's gesture in
/// WebKit, so this is the way to see what the page does without one.
pub fn init_script(app: &AppHandle) -> String {
    FOLDER
        .get_or_init(|| find(&app.state::<Engine>().home))
        .as_ref()
        .and_then(|dir| fs::read_to_string(dir.join("init.js")).ok())
        .unwrap_or_default()
}

pub fn start(app: AppHandle) {
    let Some(dir) = folder() else {
        return;
    };
    std::thread::spawn(move || {
        loop {
            for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
                run(&app, &entry.path());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });
}

fn run(app: &AppHandle, file: &Path) {
    let kind = file.extension().and_then(|e| e.to_str()).unwrap_or("");
    if !matches!(
        kind,
        "js" | "shot"
            | "window"
            | "menu"
            | "press"
            | "keys"
            | "wheel"
            | "pids"
            | "covered"
            | "command"
    ) || file.ends_with("init.js")
    {
        return;
    }
    let Ok(text) = fs::read_to_string(file) else {
        return;
    };
    let _ = fs::remove_file(file);
    let out = file.with_extension("out");
    match kind {
        "press" => return press(text.trim().to_string(), out),
        "keys" => return input::keys(app, &text, move || finish(&out, b"done")),
        "wheel" => return input::wheel(app, &text, move || finish(&out, b"done")),
        "command" => {
            return on_main(move || {
                input::command(text.trim());
                finish(&out, b"done");
            });
        }
        _ => {}
    }
    let Some(window) = app.get_webview_window(MAIN) else {
        return finish(&file.with_extension("out"), b"error: no window");
    };
    let (file, kind) = (file.to_path_buf(), kind.to_string());
    let _ = window.with_webview(move |webview| {
        // SAFETY: Tauri runs this on the main thread, with the live web view.
        let view: &WKWebView = unsafe { &*webview.inner().cast() };
        match kind.as_str() {
            "shot" => take_shot(view, file.with_extension("png")),
            "window" => match window_picture(view) {
                Some(bytes) => finish(&file.with_extension("png"), &bytes),
                None => finish(&file.with_extension("out"), b"error: no picture"),
            },
            "menu" => right_click(view, &text),
            "pids" => finish(&file.with_extension("out"), pids(view).as_bytes()),
            "covered" => {
                // SAFETY: WebKit's own, not in its headers; it takes a BOOL.
                let _: () = unsafe { msg_send![view, _setWindowOcclusionDetectionEnabled: false] };
                finish(&file.with_extension("out"), b"done");
            }
            _ => evaluate(view, &text, file.with_extension("out")),
        }
    });
}

/// Written under another name first, so the test never reads half a file.
fn finish(to: &Path, bytes: &[u8]) {
    let part = to.with_extension("part");
    let _ = fs::write(&part, bytes).and_then(|()| fs::rename(&part, to));
}

/// The processes that draw the page: its own, the one that has the GPU and the one that has the network.
fn pids(view: &WKWebView) -> String {
    // SAFETY: WebKit's own, not in its headers; each takes nothing and gives a pid_t, or 0.
    let (page, gpu, network): (i32, i32, i32) = unsafe {
        let store = view.configuration().websiteDataStore();
        (
            msg_send![view, _webProcessIdentifier],
            msg_send![view, _gpuProcessIdentifier],
            msg_send![&*store, _networkProcessIdentifier],
        )
    };
    format!("{page} {gpu} {network}")
}

/// On the main thread, also while a sheet or a menu is open, when Tauri's own way there waits.
fn on_main(work: impl Fn() + 'static) {
    let Some(main) = CFRunLoop::main() else {
        return;
    };
    // SAFETY: the mode is a constant of the system's; the block runs once, on the main thread, and holds
    // nothing that belongs to this one.
    unsafe {
        let mode = kCFRunLoopCommonModes.map(|mode| mode.as_ref());
        main.perform_block(mode, Some(&RcBlock::new(work)));
    }
    main.wake_up();
}

fn press(label: String, to: PathBuf) {
    on_main(move || {
        let Some(app) = MainThreadMarker::new().map(NSApplication::sharedApplication) else {
            return;
        };
        let mut said = String::new();
        for sheet in app.windows().iter().filter_map(|w| w.attachedSheet()) {
            let mut views = sheet.contentView().into_iter().collect::<Vec<_>>();
            let (mut texts, mut button) = (Vec::new(), None);
            while let Some(view) = views.pop() {
                views.extend(view.subviews().iter());
                let view: &NSView = &view;
                if let Some(text) = view.downcast_ref::<NSTextField>() {
                    texts.push(text.stringValue().to_string());
                } else if let Some(found) = view.downcast_ref::<NSButton>() {
                    if found.title().to_string() == label {
                        button = Some(found.retain());
                    }
                }
            }
            if let Some(button) = button {
                texts.reverse();
                said = texts.join("\n");
                // SAFETY: a click by the user does this.
                unsafe { button.performClick(None) };
            }
        }
        finish(&to, said.as_bytes());
    });
}

fn evaluate(view: &WKWebView, script: &str, to: PathBuf) {
    let done = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
        // SAFETY: both live for the length of the call.
        let text = match unsafe { (value.as_ref(), error.as_ref()) } {
            (_, Some(e)) => format!("error: {:?}", e.userInfo()),
            (Some(v), None) => match v.downcast_ref::<NSString>() {
                Some(s) => s.to_string(),
                None => format!("{v:?}"),
            },
            (None, None) => String::new(),
        };
        finish(&to, text.as_bytes());
    });
    let Some(main) = MainThreadMarker::new() else {
        return;
    };
    // SAFETY: on the main thread; no arguments are passed to the script.
    unsafe {
        view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
            &NSString::from_str(script),
            None,
            None,
            &WKContentWorld::pageWorld(main),
            Some(&done),
        );
    }
}

fn take_shot(view: &WKWebView, to: PathBuf) {
    let done = RcBlock::new(move |image: *mut NSImage, _error: *mut NSError| {
        // SAFETY: the image lives for the length of the call.
        let png = unsafe { image.as_ref() }.and_then(png);
        match png {
            Some(bytes) => finish(&to, &bytes),
            None => finish(&to.with_extension("out"), b"error: no picture"),
        }
    });
    // SAFETY: on the main thread.
    unsafe { view.takeSnapshotWithConfiguration_completionHandler(None, &done) };
}

/// The app's own window as it is on screen, which needs no permission. macOS 15 took the call out of
/// its headers, not out of the system.
fn window_picture(view: &WKWebView) -> Option<Vec<u8>> {
    type Shoot = unsafe extern "C" fn(CGRect, u32, u32, u32) -> *mut CGImage;
    let number = u32::try_from(view.window()?.windowNumber()).ok()?;
    let nowhere = CGPoint::new(f64::INFINITY, f64::INFINITY);
    // SAFETY: the function has this signature; the picture it gives is ours to release.
    let image = unsafe {
        let shoot = libc::dlsym(libc::RTLD_DEFAULT, c"CGWindowListCreateImage".as_ptr());
        let shoot: Option<Shoot> = std::mem::transmute(shoot);
        // Only this window, without its shadow.
        let image = shoot?(CGRect::new(nowhere, CGSize::ZERO), 8, number, 1);
        CFRetained::from_raw(std::ptr::NonNull::new(image)?)
    };
    encode(&NSBitmapImageRep::initWithCGImage(
        NSBitmapImageRep::alloc(),
        &image,
    ))
}

fn right_click(view: &WKWebView, at: &str) {
    let mut at = at.split_whitespace().filter_map(|n| n.parse().ok());
    let (Some(x), Some(y), Some(window)) = (at.next(), at.next(), view.window()) else {
        return;
    };
    for kind in [NSEventType::RightMouseDown, NSEventType::RightMouseUp] {
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            kind,
            CGPoint::new(x, y),
            NSEventModifierFlags::empty(),
            0.0,
            window.windowNumber(),
            None,
            0,
            1,
            1.0,
        );
        if let Some(event) = event {
            window.sendEvent(&event);
        }
    }
}

/// For web_view.rs: tells what the menu would have shown.
pub fn menu_opened(items: &str) {
    if let Some(dir) = folder() {
        finish(&dir.join("menu.out"), items.as_bytes());
    }
}

fn png(image: &NSImage) -> Option<Vec<u8>> {
    let tiff = image.TIFFRepresentation()?;
    let bitmap = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff)?;
    encode(&bitmap)
}

fn encode(bitmap: &NSBitmapImageRep) -> Option<Vec<u8>> {
    // SAFETY: no properties are passed.
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    Some(png.to_vec())
}
