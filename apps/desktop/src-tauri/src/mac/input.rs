//! Keys and the wheel for `pnpm perf`, as events of the window's own: they take the way a real one takes
//! through AppKit and WebKit from there on, and carry the time they were made. The user's own keyboard
//! and pointer aren't touched, and nothing goes to another app.

use std::time::{Duration, Instant};

use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSEvent, NSEventModifierFlags, NSEventType, NSScreen};
use objc2_core_foundation::CGPoint;
use objc2_core_graphics::{CGEvent, CGScrollEventUnit};
use objc2_foundation::{NSProcessInfo, NSString};
use objc2_web_kit::WKWebView;
use tauri::{AppHandle, Manager};

use crate::chrome::MAIN;

/// A mouse's wheel at a steady 9,000 px a second.
const WHEEL_EVERY: Duration = Duration::from_millis(16);

/// Runs `work` on the main thread with the live web view.
fn with_view(app: &AppHandle, work: impl FnOnce(&WKWebView) + Send + 'static) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.with_webview(move |webview| {
            // SAFETY: Tauri runs this on the main thread, with the live web view.
            work(unsafe { &*webview.inner().cast() });
        });
    }
}

fn send_key(view: &WKWebView, kind: NSEventType, key: &str) {
    let Some(window) = view.window() else { return };
    let text = NSString::from_str(key);
    let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
        kind,
        CGPoint::ZERO,
        NSEventModifierFlags::empty(),
        NSProcessInfo::processInfo().systemUptime(),
        window.windowNumber(),
        None,
        &text,
        &text,
        false,
        if key == " " { 49 } else { 0 },
    );
    if let Some(event) = event {
        window.makeFirstResponder(Some(view));
        window.sendEvent(&event);
    }
}

/// "<letter>" or "ctrl <letter>", with ⌘: to the app, which asks the page and then its menu bar.
pub fn command(key: &str) {
    let Some(app) = MainThreadMarker::new().map(NSApplication::sharedApplication) else {
        return;
    };
    let (flags, key) = match key.strip_prefix("ctrl ") {
        Some(key) => (
            NSEventModifierFlags::Command | NSEventModifierFlags::Control,
            key,
        ),
        None => (NSEventModifierFlags::Command, key),
    };
    let code = match key {
        "q" => 12,
        "w" => 13,
        "f" => 3,
        _ => 0,
    };
    let text = NSString::from_str(key);
    let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
        NSEventType::KeyDown,
        CGPoint::ZERO,
        flags,
        NSProcessInfo::processInfo().systemUptime(),
        app.keyWindow().map_or(0, |w| w.windowNumber()),
        None,
        &text,
        &text,
        false,
        code,
    );
    if let Some(event) = event {
        app.sendEvent(&event);
    }
}

/// "<ms between two> <text>"
pub fn keys(app: &AppHandle, what: &str, done: impl FnOnce() + Send + 'static) {
    let Some((gap, text)) = what.split_once(' ') else {
        return done();
    };
    let gap = Duration::from_millis(gap.parse().unwrap_or(60));
    let (app, text) = (app.clone(), text.to_string());
    std::thread::spawn(move || {
        for key in text.chars().map(String::from) {
            with_view(&app, move |view| {
                send_key(view, NSEventType::KeyDown, &key);
                send_key(view, NSEventType::KeyUp, &key);
            });
            std::thread::sleep(gap);
        }
        done();
    });
}

fn turn_wheel(view: &WKWebView, x: f64, y: f64, delta: i32) {
    let Some(main) = MainThreadMarker::new() else {
        return;
    };
    let event = CGEvent::new_scroll_wheel_event2(None, CGScrollEventUnit::Pixel, 1, delta, 0, 0);
    let screen = NSScreen::screens(main).firstObject();
    let (Some(event), Some(screen)) = (event, screen) else {
        return;
    };
    // Such an event has no window, so AppKit gives its place on the screen where WebKit wants the one in
    // the window. From the top here, from the bottom there.
    let from_bottom = view.bounds().size.height - y;
    let place = CGPoint::new(x, screen.frame().size.height - from_bottom);
    CGEvent::set_location(Some(&event), place);
    if let Some(event) = NSEvent::eventWithCGEvent(&event) {
        view.scrollWheel(&event);
    }
}

/// "<x> <y> <ms> <delta>...", a delta below 0 being up the page.
pub fn wheel(app: &AppHandle, what: &str, done: impl FnOnce() + Send + 'static) {
    let numbers: Vec<f64> = what.split_whitespace().flat_map(str::parse).collect();
    let [x, y, ms, ref deltas @ ..] = numbers[..] else {
        return done();
    };
    let (app, deltas) = (app.clone(), deltas.to_vec());
    std::thread::spawn(move || {
        for delta in deltas {
            let end = Instant::now() + Duration::from_millis(ms as u64);
            while Instant::now() < end {
                with_view(&app, move |view| turn_wheel(view, x, y, -delta as i32));
                std::thread::sleep(WHEEL_EVERY);
            }
        }
        done();
    });
}
