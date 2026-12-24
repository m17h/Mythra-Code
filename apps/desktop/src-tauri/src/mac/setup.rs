//! The shell's part of `--installer-drain` (installer.rs) on a Mac: quitting when it's asked to by
//! another process of this app. A named event doesn't exist here, and AppKit's own `terminate` would
//! ask the user about agents that the caller has already asked about. Without this the shell would
//! start a new engine as soon as the old one exits, and the drain would have stopped nothing.
// quirk: PLATFORM-107

use std::ptr::NonNull;

use block2::RcBlock;
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::{NSDistributedNotificationCenter, NSNotification, NSString};
use tauri::{AppHandle, Manager};

use crate::engine::Engine;
use crate::paths::log_line;
use crate::process::Owned;

fn name(identifier: &str) -> objc2::rc::Retained<NSString> {
    NSString::from_str(&format!("{identifier}.quit-for-setup"))
}

/// Asks every running shell of this identity to quit. Returns their processes, to wait for.
pub fn signal_shell_quit(identifier: &str) -> Vec<Owned> {
    let id = NSString::from_str(identifier);
    let running = NSRunningApplication::runningApplicationsWithBundleIdentifier(&id);
    let shells = running
        .iter()
        .filter_map(|app| u32::try_from(app.processIdentifier()).ok())
        .filter(|pid| *pid != std::process::id())
        .filter_map(Owned::open)
        .collect();
    // SAFETY: a name and nothing else. At once, because macOS holds back what an app in the
    // background would hear.
    unsafe {
        NSDistributedNotificationCenter::defaultCenter()
            .postNotificationName_object_userInfo_deliverImmediately(
                &name(identifier),
                None,
                None,
                true,
            );
    }
    shells
}

pub fn listen_for_setup(app: AppHandle) {
    let name = name(&app.config().identifier);
    let asked = RcBlock::new(move |_: NonNull<NSNotification>| {
        if let Some(engine) = app.try_state::<Engine>() {
            // The page would ask for a new engine on the way out.
            engine.hold(true);
            log_line(&engine.home, "setup asked the shell to quit");
        }
        app.exit(0);
    });
    let center = NSDistributedNotificationCenter::defaultCenter();
    // SAFETY: the block takes the notification, as the method says.
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(Some(&name), None, None, &asked)
    };
    // It listens for as long as the app runs.
    std::mem::forget(observer);
}
