//! Drives the page for a test on a Mac, where nothing like WebView2's debugging port exists. Built only
//! with the `qa-driver` feature, which no release has, and quiet unless `MYTHRA_QA_DIR` is set.
//!
//! The test writes `<n>.js` into that folder, the body of an async function; its answer comes back as
//! `<n>.out`. `<n>.shot` gives `<n>.png`, a picture of the page, and `<n>.window` one of the whole window.
//! `<n>.menu`, holding "x y" from the window's bottom left, right-clicks there: what the menu would show
//! goes to `menu.out`, and no menu opens.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use block2::RcBlock;
use objc2::runtime::AnyObject;
use objc2::{AnyThread, MainThreadMarker};
use objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSEvent, NSEventModifierFlags, NSEventType, NSImage,
};
use objc2_core_foundation::{CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::CGImage;
use objc2_foundation::{NSDictionary, NSError, NSString};
use objc2_web_kit::{WKContentWorld, WKWebView};
use tauri::{AppHandle, Manager};

use crate::chrome::MAIN;

fn folder() -> Option<PathBuf> {
    std::env::var_os("MYTHRA_QA_DIR").map(PathBuf::from)
}

/// `init.js` runs before the page's own scripts. What's asked later counts as the user's gesture in
/// WebKit, so this is the way to see what the page does without one.
pub fn init_script() -> String {
    folder()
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
    if !matches!(kind, "js" | "shot" | "window" | "menu") || file.ends_with("init.js") {
        return;
    }
    let Ok(text) = fs::read_to_string(file) else {
        return;
    };
    let _ = fs::remove_file(file);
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
            _ => evaluate(view, &text, file.with_extension("out")),
        }
    });
}

/// Written under another name first, so the test never reads half a file.
fn finish(to: &Path, bytes: &[u8]) {
    let part = to.with_extension("part");
    let _ = fs::write(&part, bytes).and_then(|()| fs::rename(&part, to));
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
