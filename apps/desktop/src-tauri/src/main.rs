//! Mythra Code desktop shell. Thin on purpose (PLAN.md §2): a window, a tray, single-instance, and
//! attach-or-start for the engine, which lives in its own process and outlives this one.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bootstrap;
mod engine;
mod engine_http;
mod paths;
mod process;
mod tray;

use tauri::Manager;

use crate::engine::Engine;

fn main() {
    tauri::Builder::default()
        // First, so a second launch only focuses the running window.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            tray::show_main(app)
        }))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![engine::engine_connection])
        .setup(|app| {
            let handle = app.handle().clone();
            let engine = Engine::from_app(&handle)?;
            paths::log_line(
                &engine.home,
                &format!("shell {} starting", app.package_info().version),
            );
            app.manage(engine);
            if let Some(window) = app.get_webview_window("main") {
                window.set_title(&app.package_info().name)?;
            }
            tray::install(&handle)?;
            // Attach or start in the background so the window shows at once; the webview's first
            // engine_connection call waits for it.
            std::thread::spawn(move || {
                let _ = handle.state::<Engine>().ensure();
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the Mythra Code shell");
}
