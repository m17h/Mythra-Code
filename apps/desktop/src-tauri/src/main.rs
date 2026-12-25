//! Mythra Code desktop shell. Thin on purpose (PLAN.md §2): a window (with an app-drawn frame on
//! Windows), a tray with counts, notifications, open-in-editor/terminal, single-instance, and
//! attach-or-start for the engine, which lives in its own process and outlives this one.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod attention;
mod bootstrap;
#[cfg(windows)]
mod browser;
mod chrome;
mod engine;
mod engine_http;
#[cfg(windows)]
mod erase;
mod frame_host;
mod front;
#[cfg(windows)]
mod held;
mod installer;
#[cfg(target_os = "macos")]
mod mac;
mod mode;
mod notify;
mod open;
mod paths;
mod pick;
mod process;
mod revive;
mod save;
#[cfg(windows)]
mod snap;
mod tray;
mod updater;
mod waiting;
mod watch;

use tauri::{Manager, RunEvent, WindowEvent};

use crate::engine::Engine;
use crate::watch::Watch;

fn main() {
    // Setup runs a copy of this binary to drain the engine before it replaces any file (M7.3).
    if let Some(code) = installer::from_args() {
        std::process::exit(code);
    }
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(mac::menu::build)
        .on_menu_event(mac::menu::chosen)
        // The page's process ended; the window and the app are fine.
        .on_web_content_process_terminate(|page| revive::crashed(page.app_handle(), false));
    builder
        // First, so a second launch only focuses the running window. With `--update` it's the tray's
        // update entry from outside the app; the update drill uses that.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if argv.iter().any(|arg| arg == "--update") {
                updater::ask(app);
            } else {
                tray::show_main(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        // Agent visuals load their sandboxed frame from this scheme's fixed host page.
        .register_uri_scheme_protocol(frame_host::SCHEME, |_ctx, request| {
            frame_host::respond(request.method(), request.uri().path())
        })
        .invoke_handler(tauri::generate_handler![
            engine::engine_connection,
            waiting::shell_engine_wait,
            waiting::shell_stop_last_engine,
            watch::shell_set_active_thread,
            notify::shell_take_navigation,
            open::shell_open_in_editor,
            open::shell_open_terminal,
            open::shell_reveal_path,
            open::shell_open_url,
            open::shell_allow_foreground,
            pick::shell_pick_folder,
            save::shell_save_page,
            save::shell_open_page,
            updater::shell_updates,
            updater::shell_check_for_updates,
            updater::shell_update,
            chrome::shell_window_state,
            chrome::shell_window_show,
            chrome::shell_window_minimize,
            chrome::shell_window_toggle_maximize,
            chrome::shell_window_close,
            chrome::shell_window_start_drag,
            chrome::shell_window_caption,
            mode::shell_window_mode,
        ])
        // Closing the window quits the app and the engine, or hides it to the tray when the user
        // chose that in Settings (M3.23). Either way the shell decides, so the close is held here.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                tray::window_close_requested(window.app_handle());
            }
            chrome::window_event(window, event);
        })
        // Dictation (M3.10): the app's own page records with the microphone, so WebView2 doesn't
        // put its "localhost wants to use your microphone" prompt in front of it. Windows' own
        // privacy switch still applies. Anything else gets WebView2's default.
        .on_permission_request(|webview, kind| {
            use tauri::webview::{PermissionKind, PermissionResponse};
            let own = webview.url().is_ok_and(|url| own_page(&url));
            if matches!(kind, PermissionKind::Microphone) && own {
                PermissionResponse::Allow
            } else {
                PermissionResponse::Default
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let engine = Engine::from_app(&handle)?;
            paths::log_line(
                &engine.home,
                &format!("shell {} starting", app.package_info().version),
            );
            app.manage(engine);
            app.manage(Watch::new());
            chrome::create_main_window(&handle)?;
            front::follow(&handle);
            #[cfg(target_os = "macos")]
            {
                notify::listen(&handle);
                mac::quit::ask_first(&handle);
            }
            #[cfg(all(target_os = "macos", feature = "qa-driver"))]
            mac::driver::start(handle.clone());
            tray::install(&handle, updater::install(&handle)?)?;
            installer::listen_for_setup(handle.clone());
            updater::start(handle.clone());
            // Attach or start in the background so the window shows at once; the webview's first
            // engine_connection call waits for it.
            std::thread::spawn(move || {
                let _ = handle.state::<Engine>().ensure();
                watch::start(handle);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while starting the Mythra Code shell")
        .run(|_app, event| {
            // A click on the Dock icon while no window is open.
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen { .. } = event {
                return tray::show_main(_app);
            }
            // Without a code, the last window went away. Only a crashed one does that (revive.rs), and
            // the app goes on without it: the user quits it, from the window or the tray.
            if let RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                api.prevent_exit();
            }
        });
}

/// The app's own frontend: the bundled page (`tauri://localhost` on macOS,
/// `http://tauri.localhost` on Windows), or the Vite dev server in a debug build.
fn own_page(url: &tauri::Url) -> bool {
    let dev = cfg!(debug_assertions) && url.port() == Some(5173);
    matches!(
        (url.scheme(), url.host_str(), url.port()),
        ("tauri", Some("localhost"), None) | ("http" | "https", Some("tauri.localhost"), None)
    ) || (dev && url.scheme() == "http" && url.host_str() == Some("localhost"))
}
