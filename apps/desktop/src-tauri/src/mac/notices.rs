//! Notifications through Apple's own API: the Tauri plugin can't say that one was clicked. macOS asks
//! the user once, with the first one, whether the app may show any. Clicks come to one delegate, also
//! for a notification from before the app was started again, so what a click is about travels in the
//! notification's own identifier.

use std::sync::{Mutex, OnceLock};

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{AnyThread, define_class, msg_send};
use objc2_foundation::{NSBundle, NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use tauri::AppHandle;

/// Told the clicked notification's identifier.
type Clicked = fn(&AppHandle, &str);

static CLICKED: OnceLock<(AppHandle, Clicked)> = OnceLock::new();
/// Why the last one wasn't shown, for the log: macOS answers later, on a thread of its own.
static REFUSED: Mutex<Option<String>> = Mutex::new(None);

define_class!(
    #[unsafe(super(NSObject))]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        /// Without this macOS keeps quiet while the app is in front. The shell has already left out
        /// what the user is looking at (attention.rs).
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            done.call((UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::List
                | UNNotificationPresentationOptions::Sound,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            let id = response.notification().request().identifier().to_string();
            if let Some((app, clicked)) = CLICKED.get() {
                clicked(app, &id);
            }
            done.call(());
        }
    }
);

/// None outside an app bundle (`tauri dev`), where asking for the center ends the process.
fn center() -> Option<Retained<UNUserNotificationCenter>> {
    let bundle = NSBundle::mainBundle();
    let packed = bundle.bundlePath().to_string().ends_with(".app");
    (packed && bundle.bundleIdentifier().is_some())
        .then(UNUserNotificationCenter::currentNotificationCenter)
}

/// Call while the app starts: a click may be what started it, and macOS tells that right after.
pub fn listen(app: &AppHandle, clicked: Clicked) {
    let Some(center) = center() else { return };
    if CLICKED.set((app.clone(), clicked)).is_err() {
        return;
    }
    // SAFETY: a plain `init` of our own class.
    let delegate: Retained<Delegate> = unsafe { msg_send![Delegate::alloc(), init] };
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // The center keeps no hold on it, and it's needed as long as the app runs.
    std::mem::forget(delegate);
}

/// `id` replaces an earlier one with the same id. An error is why the one before this wasn't shown.
pub fn show(id: &str, title: &str, label: &str, detail: &str) -> Result<(), String> {
    let center = center().ok_or("notifications need the app bundle")?;
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setSubtitle(&NSString::from_str(label));
    content.setBody(&NSString::from_str(detail));
    content.setSound(Some(&UNNotificationSound::defaultSound()));
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(id),
        &content,
        None,
    );
    let sender = center.clone();
    // macOS asks the user the first time only, and answers from memory after that.
    let allowed = RcBlock::new(move |allowed: Bool, error: *mut NSError| {
        // SAFETY: the error, if there is one, lives for the length of the call.
        let error = unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string());
        *REFUSED.lock().unwrap_or_else(|p| p.into_inner()) = error;
        if allowed.as_bool() {
            sender.addNotificationRequest_withCompletionHandler(&request, None);
        }
    });
    center.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
        &allowed,
    );
    let refused = REFUSED.lock().unwrap_or_else(|p| p.into_inner()).take();
    refused.map_or(Ok(()), Err)
}
