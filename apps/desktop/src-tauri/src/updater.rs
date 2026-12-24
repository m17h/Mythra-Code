//! App updates (lifecycle.md §10.3). Only a build with a feed in its config has them: the release and
//! the staging kit's builds. Dev builds and betas have none (PLAN.md §4).
//!
//! The feed is checked one second after the app opens, every six hours after that, and whenever the
//! user asks: "Check for updates" is in the tray and in Settings › Updates. A new version shows in
//! both and as one toast, and nothing is downloaded until the user says so. Then: download (the
//! plugin checks the signature, and the version signed with it), ask about running work, drain the
//! engine and wait for its verified exit, and hand over to the installer, which opens the new version.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{sleep, spawn};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::async_runtime::block_on;
use tauri::menu::MenuItem;
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_dialog::{MessageDialogButtons, MessageDialogKind, MessageDialogResult};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::engine::Engine;
use crate::paths::log_line;
use crate::watch::Watch;
use crate::{engine_http, installer, notify, tray};

const FIRST_CHECK: Duration = Duration::from_secs(1);
const RECHECK: Duration = Duration::from_secs(6 * 60 * 60);
const CHECK_LIMIT: Duration = Duration::from_secs(30);
const SETTINGS_LIMIT: Duration = Duration::from_secs(30);
const DOWNLOAD_LIMIT: Duration = Duration::from_secs(10 * 60);
// The limits setup uses for the same drain (nsis/hooks.nsh).
const WAIT_LIMIT: Duration = Duration::from_secs(600);
const STOP_LIMIT: Duration = Duration::from_secs(90);

const CHECK: &str = "Check for updates…";
const UPDATE: &str = "Update and restart";
const LATER: &str = "Not now";
const WAIT: &str = "Wait, then update";
const STOP: &str = "Stop them and update";
const CANCEL: &str = "Cancel";

struct Updater {
    /// The tray entry: `CHECK`, or "Update to <version>…" once there is one.
    item: MenuItem<Wry>,
    /// The user is being asked, or an update is under way: asking again does nothing.
    busy: AtomicBool,
    /// The newer version the last check found.
    found: Mutex<Option<String>>,
    /// The version the last toast was about, so each is announced once.
    announced: Mutex<Option<String>>,
}

/// `ShellUpdates` (packages/protocol/src/shell.ts), for Settings.
#[derive(Debug, Serialize)]
pub struct Updates {
    /// This build's version.
    current: String,
    available: Option<String>,
}

/// Registers the plugin and returns the tray entry, or `None` for a build without a feed.
pub fn install(app: &AppHandle) -> tauri::Result<Option<MenuItem<Wry>>> {
    if !app.config().plugins.0.contains_key("updater") {
        return Ok(None);
    }
    app.plugin(tauri_plugin_updater::Builder::new().build())?;
    let item = MenuItem::with_id(app, "update", CHECK, true, None::<&str>)?;
    app.manage(Updater {
        item: item.clone(),
        busy: AtomicBool::new(false),
        found: Mutex::default(),
        announced: Mutex::default(),
    });
    Ok(Some(item))
}

/// The background checks.
pub fn start(app: AppHandle) {
    if app.try_state::<Updater>().is_none() {
        return;
    }
    spawn(move || {
        let check = || {
            if let Ok(Some(update)) = block_on(look(&app)) {
                announce(&app, &update.version);
            }
        };
        sleep(FIRST_CHECK);
        check();
        // The setup that just updated this app is long done by then.
        sleep(Duration::from_secs(60));
        sweep_downloads(&app);
        loop {
            sleep(RECHECK);
            check();
        }
    });
}

/// `None` in a build without a feed: Settings then has no update row.
#[tauri::command]
pub fn shell_updates(app: AppHandle) -> Option<Updates> {
    let state = app.try_state::<Updater>()?;
    let available = state
        .found
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone();
    Some(Updates {
        current: app.package_info().version.to_string(),
        available,
    })
}

/// Settings' "Check for updates". The error is for the user.
#[tauri::command]
pub async fn shell_check_for_updates(app: AppHandle) -> Result<Option<Updates>, String> {
    if app.try_state::<Updater>().is_some() {
        look(&app).await?;
    }
    Ok(shell_updates(app))
}

/// Settings' "Update to <version>…".
#[tauri::command]
pub fn shell_update(app: AppHandle) {
    ask(&app);
}

/// The user asked for it: the tray entry, Settings, the toast, or a second launch with `--update`.
pub fn ask(app: &AppHandle) {
    let Some(state) = app.try_state::<Updater>() else {
        return;
    };
    if state.busy.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    // Dialogs, the download and the drain block, so never on the main thread.
    spawn(move || {
        tray::show_main(&app);
        if let Err(e) = offer(&app) {
            log(&app, &format!("not installed: {e}"));
            progress(&app, ProgressBarStatus::None, None);
            app.state::<Engine>().hold(false);
            tell(&app, &e, MessageDialogKind::Error);
        }
        app.state::<Updater>().busy.store(false, Ordering::SeqCst);
    });
}

/// Offers the update and installs it. `Ok` is the user's no, or no update; a successful install
/// ends this process.
fn offer(app: &AppHandle) -> Result<(), String> {
    let name = &app.package_info().name;
    let current = &app.package_info().version;
    let Some(update) = block_on(look(app))? else {
        let latest = format!("You have the latest version, {current}.");
        tell(app, &latest, MessageDialogKind::Info);
        return Ok(());
    };
    let version = &update.version;
    // Escape and the close button pick the last label, so it must be the harmless one.
    // quirk: PLATFORM-022
    let choice = tray::message(
        app,
        format!(
            "{name} {version} is available. You have {current}.\n\nMythra downloads the update, \
             closes, and opens again. It asks first if agents are working."
        ),
    )
    .title(format!("Update {name}"))
    .kind(MessageDialogKind::Info)
    .buttons(MessageDialogButtons::OkCancelCustom(
        UPDATE.into(),
        LATER.into(),
    ))
    .blocking_show_with_result();
    log(app, &format!("offered {version}: {choice:?}"));
    if !picked(&choice, UPDATE) {
        return Ok(());
    }

    let package = download(app, &update)?;
    let engine = app.state::<Engine>();
    let Some((mode, limit)) = how_to_stop(app, &engine) else {
        progress(app, ProgressBarStatus::None, None);
        return Ok(());
    };
    progress(app, ProgressBarStatus::Indeterminate, None);
    engine.hold(true);
    installer::drain_engine(&engine.home, mode, limit).map_err(|code| match code {
        installer::STILL_WORKING => "The update wasn't installed: agents are still working. No \
             new work starts until they're done. Try again then."
            .to_string(),
        _ => "The update wasn't installed: the engine isn't answering, so it can't be stopped \
              safely. Restarting the computer ends it."
            .to_string(),
    })?;
    log(app, &format!("installing {version}"));
    // On Windows this starts setup and ends this process; setup opens the new version. On macOS
    // the app has been replaced in place when it returns.
    update
        .install(package)
        .map_err(|e| format!("The update couldn't be installed: {e}"))?;
    #[cfg(target_os = "macos")]
    match crate::mac::reopen::after_exit() {
        Ok(()) => {
            app.exit(0);
            return Ok(());
        }
        Err(e) => log(app, &format!("reopening in the background: {e}")),
    }
    app.restart()
}

/// Asks the feed for a newer version, and shows what it says in the tray and in Settings.
async fn look(app: &AppHandle) -> Result<Option<Update>, String> {
    let asked = match app.updater_builder().timeout(CHECK_LIMIT).build() {
        Ok(updater) => updater.check().await,
        Err(e) => Err(e),
    };
    let update = asked.map_err(|e| {
        log(app, &format!("check failed: {e}"));
        "Couldn't check for updates. Check your connection and try again.".to_string()
    })?;
    let state = app.state::<Updater>();
    let found = update.as_ref().map(|u| u.version.clone());
    let text = found
        .as_ref()
        .map_or(CHECK.to_string(), |v| format!("Update to {v}…"));
    let _ = state.item.set_text(text);
    *state.found.lock().unwrap_or_else(|p| p.into_inner()) = found;
    Ok(update)
}

/// The verified package. The taskbar button shows how far it is.
fn download(app: &AppHandle, update: &Update) -> Result<Vec<u8>, String> {
    let mut update = update.clone();
    update.timeout = Some(DOWNLOAD_LIMIT);
    let mut done = 0;
    let on_chunk = |bytes: usize, total: Option<u64>| {
        let before = done;
        done += bytes as u64;
        if let Some(total) = total.filter(|t| *t > 0) {
            let percent = |n: u64| n.saturating_mul(100) / total;
            if percent(done) != percent(before) {
                progress(app, ProgressBarStatus::Normal, Some(percent(done)));
            }
        }
    };
    let package = block_on(update.download(on_chunk, || {})).map_err(|e| {
        log(app, &format!("download failed: {e}"));
        match e {
            Error::Reqwest(_) | Error::Network(_) | Error::Io(_) => {
                "The update couldn't be downloaded. Check your connection and try again."
            }
            // Not signed by this build's key, or signed as another version.
            _ => {
                "The update wasn't installed, because the downloaded file's signature is wrong. \
                 It may be damaged or tampered with. Nothing was changed."
            }
        }
        .to_string()
    })?;
    log(
        app,
        &format!("downloaded {} ({} bytes)", update.version, package.len()),
    );
    Ok(package)
}

/// How to drain the engine and for how long, asking when it's working. `None`: the user cancelled.
fn how_to_stop(app: &AppHandle, engine: &Engine) -> Option<(&'static str, Duration)> {
    let active = engine
        .cached()
        .and_then(|info| engine_http::status(&info).ok())
        .map_or(0, |s| s.active_work);
    if active == 0 {
        // Nothing runs, so the engine exits at once. Work that starts meanwhile still finishes.
        return Some(("wait", WAIT_LIMIT));
    }
    let working = if active == 1 {
        "1 agent or command is".to_string()
    } else {
        format!("{active} agents or commands are")
    };
    // quirk: PLATFORM-022
    let choice = tray::message(
        app,
        format!(
            "The update is ready, and {working} still working.\n\nWait: no new work starts, and \
             the update installs when they finish (up to 10 minutes).\nStop: they stop now, and \
             show as interrupted when Mythra opens again."
        ),
    )
    .title(format!("Update {}", app.package_info().name))
    .kind(MessageDialogKind::Warning)
    .buttons(MessageDialogButtons::YesNoCancelCustom(
        WAIT.into(),
        STOP.into(),
        CANCEL.into(),
    ))
    .blocking_show_with_result();
    log(app, &format!("ready with {active} active: {choice:?}"));
    if picked(&choice, WAIT) {
        Some(("wait", WAIT_LIMIT))
    } else if picked(&choice, STOP) {
        Some(("stop", STOP_LIMIT))
    } else {
        None
    }
}

fn picked(choice: &MessageDialogResult, label: &str) -> bool {
    matches!(choice, MessageDialogResult::Custom(picked) if picked == label)
}

/// Found in the background: one toast per version, unless the user turned notifications off.
fn announce(app: &AppHandle, version: &str) {
    let state = app.state::<Updater>();
    let mut announced = state.announced.lock().unwrap_or_else(|p| p.into_inner());
    if announced.as_deref() == Some(version) {
        return;
    }
    *announced = Some(version.to_string());
    log(app, &format!("{version} is available"));
    // The first check can be done before the engine has said what the user's settings are.
    let watch = app.state::<Watch>();
    let deadline = Instant::now() + SETTINGS_LIMIT;
    while !watch.has_settings() && Instant::now() < deadline {
        sleep(Duration::from_millis(200));
    }
    if watch.settings().notifications {
        let title = format!("{} {version} is available", app.package_info().name);
        // Clicking it offers the update, but only while it's on screen: in the notification center a
        // click reaches nobody.
        let text = "Update in Settings or from the tray icon.";
        if let Err(e) = notify::plain(app, &title, text, ask) {
            log(app, &format!("toast failed: {e}"));
        }
    }
}

fn progress(app: &AppHandle, status: ProgressBarStatus, percent: Option<u64>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_progress_bar(ProgressBarState {
            status: Some(status),
            progress: percent,
        });
    }
}

fn tell(app: &AppHandle, text: &str, kind: MessageDialogKind) {
    tray::message(app, text)
        .title(format!("Update {}", app.package_info().name))
        .kind(kind)
        .blocking_show();
}

fn log(app: &AppHandle, msg: &str) {
    log_line(&app.state::<Engine>().home, &format!("update: {msg}"));
}

/// The plugin leaves every installer it downloads in the temp folder.
// quirk: PLATFORM-040
fn sweep_downloads(app: &AppHandle) {
    let prefix = format!("{}-", app.package_info().name);
    let entries = std::fs::read_dir(std::env::temp_dir());
    for entry in entries.into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(&prefix) && name.contains("-updater-") {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updates_match_the_protocol_fixture() {
        let fixture = include_str!("../../../../packages/protocol/fixtures/v1/shell/updates.json");
        let updates = Updates {
            current: "2.0.0".into(),
            available: Some("2.0.1".into()),
        };
        let want: serde_json::Value = serde_json::from_str(fixture).unwrap();
        assert_eq!(serde_json::to_value(updates).unwrap(), want);
    }
}
