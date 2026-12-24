//! The Mac's menu bar. Tauri's own has a Quit that ends the app at once, without asking about the
//! agents at work, and a Close Window that only knows AppKit's. The editing items must be here: on a
//! Mac, ⌘C, ⌘V and the rest reach a text field through the menu bar. An item's key goes to the page
//! first, so none may be one of keyboard.md's.
// quirk: PLATFORM-101

use tauri::menu::{AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem as Own, Submenu};
use tauri::{AppHandle, Wry};

use crate::tray;

const QUIT: &str = "app-quit";
const CLOSE: &str = "app-close";

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let name = &app.package_info().name;
    let line = || Own::separator(app);
    let about = AboutMetadata {
        name: Some(name.clone()),
        version: Some(app.package_info().version.to_string()),
        ..Default::default()
    };
    let quit = MenuItem::with_id(app, QUIT, format!("Quit {name}"), true, Some("Cmd+Q"))?;
    let close = MenuItem::with_id(app, CLOSE, "Close Window", true, Some("Cmd+W"))?;
    let app_menu = Submenu::with_items(
        app,
        name,
        true,
        &[
            &Own::about(app, None, Some(about))?,
            &line()?,
            &Own::services(app, None)?,
            &line()?,
            &Own::hide(app, None)?,
            &Own::hide_others(app, None)?,
            &Own::show_all(app, None)?,
            &line()?,
            &quit,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &Own::undo(app, None)?,
            &Own::redo(app, None)?,
            &line()?,
            &Own::cut(app, None)?,
            &Own::copy(app, None)?,
            &Own::paste(app, None)?,
            &Own::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &Own::minimize(app, None)?,
            &Own::maximize(app, None)?,
            &Own::fullscreen(app, None)?,
            &line()?,
            &close,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit, &window])
}

pub fn chosen(app: &AppHandle, event: MenuEvent) {
    match event.id.as_ref() {
        QUIT => tray::quit_from_menu(app),
        CLOSE => tray::window_close_requested(app),
        _ => {}
    }
}
