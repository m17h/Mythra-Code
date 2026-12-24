//! Quit from the Dock icon, or from another program. AppKit ends the app at once then, and tao has no
//! say in it: nobody would be asked about the agents at work, and the engine would go on without an app.
//! This adds `applicationShouldTerminate:` to tao's delegate, so it's the menu bar's Quit instead.
// quirk: PLATFORM-101

use std::sync::OnceLock;

use objc2::ffi::class_addMethod;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{MainThreadMarker, msg_send, sel};
use objc2_app_kit::NSApplication;
use objc2_foundation::NSAppleEventManager;
use tauri::AppHandle;

use crate::tray;

const CANCEL: usize = 0;
const NOW: usize = 1;
/// `kAEQuitReason`: there when the Mac logs out, restarts or shuts down.
const REASON: u32 = u32::from_be_bytes(*b"why?");

static APP: OnceLock<AppHandle> = OnceLock::new();

/// On the main thread, once the app has its delegate.
pub fn ask_first(app: &AppHandle) {
    let Some(ours) = MainThreadMarker::new().map(NSApplication::sharedApplication) else {
        return;
    };
    let Some(delegate) = ours.delegate() else {
        return;
    };
    let _ = APP.set(app.clone());
    let object: &AnyObject = (*delegate).as_ref();
    // SAFETY: the function has the signature the type string gives: an NSUInteger, self, _cmd, an object.
    unsafe {
        let method: unsafe extern "C-unwind" fn(&AnyObject, Sel, &NSApplication) -> usize =
            should_terminate;
        let method: Imp = std::mem::transmute(method);
        let class = std::ptr::from_ref::<AnyClass>(object.class()).cast_mut();
        class_addMethod(
            class,
            sel!(applicationShouldTerminate:),
            method,
            c"Q@:@".as_ptr(),
        );
    }
    // AppKit looks at what a delegate can do when it's set.
    ours.setDelegate(Some(&delegate));
}

unsafe extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: &NSApplication) -> usize {
    let event = NSAppleEventManager::sharedAppleEventManager().currentAppleEvent();
    let ending = event.is_some_and(|e| {
        // SAFETY: it takes a four-letter code, and answers with an object or nil.
        let why: Option<Retained<AnyObject>> =
            unsafe { msg_send![&*e, attributeDescriptorForKeyword: REASON] };
        why.is_some()
    });
    match APP.get() {
        // The Mac waits for nobody here, and what was cut short shows as interrupted next time.
        Some(app) if !ending => {
            tray::quit_from_menu(app);
            CANCEL
        }
        _ => NOW,
    }
}
