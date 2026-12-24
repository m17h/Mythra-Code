//! WKWebView's right-click menu, down to what an app has use for, as browser.rs does for WebView2. wry
//! has no hook for it, so this adds AppKit's own `willOpenMenu:withEvent:` to wry's class.
// quirk: PLATFORM-045

use objc2::ffi::class_addMethod;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{ClassType, msg_send, sel};
use objc2_app_kit::{NSEvent, NSMenu, NSMenuItem};
use objc2_foundation::{NSArray, NSObjectProtocol, ns_string};
use objc2_web_kit::WKWebView;
use tauri::WebviewWindow;

/// The items that stay, by WebKit's own names for them. A list of what stays, so that whatever a later
/// macOS adds stays out. Every anchor in the app leads out of it, so Copy Link is of use on each.
const KEPT: [&str; 3] = [
    "WKMenuItemIdentifierCopy",
    "WKMenuItemIdentifierPaste",
    "WKMenuItemIdentifierCopyLink",
];
/// WebKit names few of its items. The others that stay, by its numbers for them (`ContextMenuItemTag`):
/// cut, copy and paste, a spelling suggestion, and Ignore and Learn Spelling.
const KEPT_TAGS: [isize; 6] = [8, 13, 14, 15, 17, 18];

pub fn tame(window: &WebviewWindow, log: impl Fn(&str) + Send + 'static) {
    let _ = window.with_webview(move |webview| {
        // SAFETY: Tauri runs this on the main thread, with the live web view.
        let view: &AnyObject = unsafe { &*webview.inner().cast() };
        let class = view.class();
        // SAFETY: the function has the signature the type string gives: void, self, _cmd, two objects.
        let added = unsafe {
            let method: unsafe extern "C-unwind" fn(&AnyObject, Sel, &NSMenu, &NSEvent) = will_open;
            let method: Imp = std::mem::transmute(method);
            let class = std::ptr::from_ref::<AnyClass>(class).cast_mut();
            class_addMethod(
                class,
                sel!(willOpenMenu:withEvent:),
                method,
                c"v@:@@".as_ptr(),
            )
        };
        // A window made again after a crash finds the method there.
        let ours = class.instance_method(sel!(willOpenMenu:withEvent:));
        if !added.as_bool() && ours.is_none() {
            log("the web view keeps the browser's menu");
        }
    });
}

unsafe extern "C-unwind" fn will_open(view: &AnyObject, _cmd: Sel, menu: &NSMenu, event: &NSEvent) {
    // SAFETY: what the web view would have done without us, with the same arguments.
    unsafe {
        let _: () =
            msg_send![super(view, WKWebView::class()), willOpenMenu: menu, withEvent: event];
    }
    let items: Vec<Retained<NSMenuItem>> = menu.itemArray().to_vec();
    #[cfg(feature = "qa-driver")]
    let shown = items.clone();
    let keep = kept(
        &items
            .iter()
            .map(|item| Item::read(item))
            .collect::<Vec<_>>(),
    );
    for (item, keep) in items.iter().zip(keep) {
        if !keep {
            menu.removeItem(item);
        }
    }
    #[cfg(feature = "qa-driver")]
    if std::env::var_os("MYTHRA_QA_DIR").is_some() {
        let left = menu.itemArray().to_vec();
        let lines = shown.iter().map(|item| {
            let Item { id, tag, .. } = Item::read(item);
            let stays = if left.contains(item) { "+" } else { "-" };
            format!("{stays} {} {tag} {id:?}\n", item.title())
        });
        crate::mac::driver::menu_opened(&lines.collect::<String>());
        menu.removeAllItems();
    }
    if menu.numberOfItems() == 0 {
        close_soon(menu);
    }
}

/// AppKit opens a menu with nothing in it too: none is seen, and the app waits in it for the next click.
/// It can only be closed once it's open, so this asks for the first moment after that.
fn close_soon(menu: &NSMenu) {
    let modes = NSArray::from_slice(&[ns_string!("kCFRunLoopCommonModes")]);
    // SAFETY: the method takes no argument, and the run loop keeps the menu until it has called it.
    unsafe {
        let _: () = msg_send![
            menu,
            performSelector: sel!(cancelTrackingWithoutAnimation),
            withObject: None::<&AnyObject>,
            afterDelay: 0.0f64,
            inModes: &*modes,
        ];
    }
}

struct Item {
    id: Option<String>,
    tag: isize,
    separator: bool,
    enabled: bool,
}

impl Item {
    fn read(item: &NSMenuItem) -> Item {
        // `identifier` is the item's as an interface element, a protocol of its own in AppKit.
        // SAFETY: every NSMenuItem has it since 10.12.
        let id: Option<Retained<objc2_foundation::NSString>> =
            if item.respondsToSelector(sel!(identifier)) {
                unsafe { msg_send![item, identifier] }
            } else {
                None
            };
        Item {
            id: id.map(|id| id.to_string()),
            tag: item.tag(),
            separator: item.isSeparatorItem(),
            enabled: item.isEnabled(),
        }
    }

    fn useful(&self) -> bool {
        let named = self.id.as_deref().is_some_and(|id| KEPT.contains(&id));
        !self.separator && (named || KEPT_TAGS.contains(&self.tag))
    }
}

/// Which items stay: the useful ones, and a separator only between two of them. None at all when
/// everything left would be greyed out.
fn kept(items: &[Item]) -> Vec<bool> {
    let mut keep = vec![false; items.len()];
    if !items.iter().any(|item| item.enabled && item.useful()) {
        return keep;
    }
    let (mut any, mut separator) = (false, None);
    for (i, item) in items.iter().enumerate() {
        if item.separator {
            separator = any.then_some(i);
        } else if item.useful() {
            if let Some(before) = separator.take() {
                keep[before] = true;
            }
            keep[i] = true;
            any = true;
        }
    }
    keep
}
