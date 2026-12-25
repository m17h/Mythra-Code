//! Light or dark: the app's own choice (Settings › Appearance), never the system's (decisions/0017,
//! decision 6). The page keeps the setting. It tells the shell when it starts and when it changes, so
//! that the window's own parts follow it, and the shell keeps a copy, so that the next window is
//! already in it before there's a page.

use std::path::{Path, PathBuf};

use serde::Deserialize;
use tauri::window::Color;
use tauri::{Manager, Theme, WebviewWindow};

use crate::engine::Engine;
use crate::paths::log_line;

/// What Windows would change in the page, switched off: with its "Animation effects" off, WebView2
/// reports reduced motion and stops scrolling smoothly. Its language is the app's own too: the spelling
/// checker and the right-click menu follow it (PLATFORM-045). The first argument is wry's own default,
/// which setting any replaces. The last one lets Web Audio play without a click, but keeps the
/// gesture requirement for media elements and sandboxed frames. See the WebView2 probe in PLATFORM-098.
// quirk: PLATFORM-098
#[cfg(windows)]
pub const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
     --force-prefers-no-reduced-motion --enable-smooth-scrolling --lang=en-US \
     --autoplay-policy=user-gesture-required";

/// `ShellWindowMode`'s mode. The default is the page's own (`DEFAULT_APPEARANCE`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Light,
    Dark,
}

impl Mode {
    /// The one the page last said, or the default before it ever did.
    pub fn saved(home: &Path) -> Mode {
        match std::fs::read_to_string(file(home)) {
            Ok(text) if text.trim() == "dark" => Mode::Dark,
            _ => Mode::default(),
        }
    }

    pub fn theme(self) -> Theme {
        match self {
            Mode::Light => Theme::Light,
            Mode::Dark => Theme::Dark,
        }
    }

    /// `--bg-content`: what the window shows until the page paints.
    pub fn background(self) -> Color {
        match self {
            Mode::Light => Color(0xff, 0xff, 0xff, 0xff),
            Mode::Dark => Color(0x1c, 0x1d, 0x1f, 0xff),
        }
    }

    fn save(self, home: &Path) -> std::io::Result<()> {
        if Mode::saved(home) == self {
            return Ok(());
        }
        std::fs::create_dir_all(home)?;
        let name = match self {
            Mode::Light => "light",
            Mode::Dark => "dark",
        };
        std::fs::write(file(home), name)
    }
}

fn file(home: &Path) -> PathBuf {
    home.join("window-mode")
}

#[tauri::command]
pub fn shell_window_mode(window: WebviewWindow, mode: Mode) {
    let _ = window.set_theme(Some(mode.theme()));
    let _ = window.set_background_color(Some(mode.background()));
    let home = &window.state::<Engine>().home;
    if let Err(e) = mode.save(home) {
        log_line(home, &format!("window: its mode wasn't saved: {e}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_protocol_fixture() {
        #[derive(Deserialize)]
        struct Args {
            mode: Mode,
        }
        let fixture = include_str!("../../../../packages/protocol/fixtures/v1/shell/mode.json");
        let args: Args = serde_json::from_str(fixture).unwrap();
        assert_eq!(args.mode, Mode::Light);
    }

    #[test]
    fn a_new_install_opens_light_and_a_saved_mode_stays() {
        let home = std::env::temp_dir().join(format!("mythra-mode-{}", std::process::id()));
        assert_eq!(Mode::saved(&home), Mode::Light);
        for mode in [Mode::Dark, Mode::Light] {
            mode.save(&home).unwrap();
            assert_eq!(Mode::saved(&home), mode);
        }
        std::fs::remove_dir_all(&home).unwrap();
    }
}
