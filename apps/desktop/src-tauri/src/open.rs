//! Open a path in the user's editor, a terminal at a folder, or the file manager, and a web link in
//! the default browser (`shell_open_*` in packages/protocol/src/shell.ts). Paths come from the engine. They must be
//! absolute and exist, and they reach a program only as one argument or as its working directory,
//! never inside a shell command line. All platform differences live in this file.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::watch::Watch;

/// `ShellError` in packages/protocol/src/shell.ts.
#[derive(Debug, Serialize, PartialEq)]
pub struct ShellError {
    code: &'static str,
    message: String,
}

pub fn fail(code: &'static str, message: impl Into<String>) -> ShellError {
    ShellError {
        code,
        message: message.into(),
    }
}

/// How an editor's command line takes a position.
#[derive(Clone, Copy)]
enum Goto {
    /// `-g path:line:col` (VS Code and its forks).
    Flag,
    /// `path:line:col`.
    Suffix,
    None,
}

/// Looked for on PATH, in this order, when `settings.editor.command` is unset.
const EDITORS: &[(&str, Goto)] = &[
    ("code", Goto::Flag),
    ("cursor", Goto::Flag),
    ("windsurf", Goto::Flag),
    ("codium", Goto::Flag),
    ("zed", Goto::Suffix),
    ("subl", Goto::Suffix),
];

/// An absolute, existing path, plus a position split off a `path:line[:col]` suffix.
fn resolve(raw: &str) -> Result<(PathBuf, Option<u32>, Option<u32>), ShellError> {
    if raw.chars().any(|c| c.is_control() || c == '"') {
        return Err(fail(
            "invalidPath",
            "the path contains a quote or control character",
        ));
    }
    if !Path::new(raw).is_absolute() {
        return Err(fail(
            "notAbsolute",
            format!("{raw} is not an absolute path"),
        ));
    }
    let (base, line, col) = if Path::new(raw).exists() {
        (raw, None, None)
    } else {
        split_position(raw)
    };
    let path = PathBuf::from(base);
    if !path.exists() {
        return Err(fail("notFound", format!("{base} does not exist")));
    }
    Ok((path, line, col))
}

fn split_position(raw: &str) -> (&str, Option<u32>, Option<u32>) {
    let num = |s: &str| {
        (!s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
            .then(|| s.parse().ok())
            .flatten()
    };
    let Some((rest, last)) = raw.rsplit_once(':') else {
        return (raw, None, None);
    };
    let Some(n) = num(last) else {
        return (raw, None, None);
    };
    match rest
        .rsplit_once(':')
        .and_then(|(base, mid)| num(mid).map(|m| (base, m)))
    {
        Some((base, line)) => (base, Some(line), Some(n)),
        None => (rest, Some(n), None),
    }
}

/// A program on PATH (with PATHEXT-style extensions on Windows), or an absolute path to one.
fn which(name: &str) -> Option<PathBuf> {
    let p = Path::new(name);
    // App Execution Aliases (wt.exe) are reparse points that `is_file` rejects.
    let present = |c: &Path| c.symlink_metadata().is_ok_and(|m| !m.is_dir());
    if p.is_absolute() {
        return present(p).then(|| p.to_path_buf());
    }
    if p.components().count() != 1 {
        return None;
    }
    let exts: &[&str] = if cfg!(windows) && p.extension().is_none() {
        &[".exe", ".cmd", ".bat"]
    } else {
        &[""]
    };
    std::env::split_paths(&std::env::var_os("PATH")?).find_map(|dir| {
        exts.iter()
            .map(|ext| dir.join(format!("{name}{ext}")))
            .find(|c| present(c))
    })
}

/// An editor's command where its own app keeps it. A Mac app started from the Dock has a short PATH, and
/// most people never install the command.
#[cfg(target_os = "macos")]
fn in_app(name: &str) -> Option<PathBuf> {
    let inside = match name {
        "code" => "Visual Studio Code.app/Contents/Resources/app/bin/code",
        "cursor" => "Cursor.app/Contents/Resources/app/bin/cursor",
        "windsurf" => "Windsurf.app/Contents/Resources/app/bin/windsurf",
        "codium" => "VSCodium.app/Contents/Resources/app/bin/codium",
        "zed" => "Zed.app/Contents/MacOS/cli",
        "subl" => "Sublime Text.app/Contents/SharedSupport/bin/subl",
        _ => return None,
    };
    let own = std::env::var_os("HOME").map(|home| Path::new(&home).join("Applications"));
    let folders = [Some(PathBuf::from("/Applications")), own];
    let mut there = folders.into_iter().flatten().map(|f| f.join(inside));
    there.find(|p| p.is_file())
}

#[cfg(not(target_os = "macos"))]
fn in_app(_name: &str) -> Option<PathBuf> {
    None
}

fn find_editor(name: &str) -> Option<PathBuf> {
    which(name).or_else(|| in_app(name))
}

/// Lets a program that isn't in front bring its window there: the editor or browser about to be
/// started, or the copy of it that already runs. Windows takes this only from the program the user is
/// in, and it holds until their next click or key press elsewhere. macOS's `open` activates by itself.
// quirk: PLATFORM-047
fn allow_foreground() {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};
        // SAFETY: takes no pointers. It fails when this app isn't in front; the window then opens
        // wherever Windows puts it.
        unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    }
}

/// The engine is about to open something for the user (apps/web/src/data/foreground.ts).
#[tauri::command]
pub fn shell_allow_foreground() {
    allow_foreground();
}

/// Starts a program and reaps it in the background. `console`: give it its own console window
/// (a shell); otherwise none, so a `.cmd` launcher such as code.cmd doesn't flash one.
fn launch(mut cmd: Command, what: &str, console: bool) -> Result<(), ShellError> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(if console {
            CREATE_NEW_CONSOLE
        } else {
            CREATE_NO_WINDOW
        });
    }
    #[cfg(not(windows))]
    let _ = console;
    allow_foreground();
    let mut child = cmd
        .spawn()
        .map_err(|e| fail("launchFailed", format!("{what}: {e}")))?;
    std::thread::spawn(move || child.wait());
    Ok(())
}

fn settings(app: &AppHandle) -> crate::watch::ShellSettings {
    app.state::<Watch>().settings()
}

#[tauri::command]
pub async fn shell_open_in_editor(
    app: AppHandle,
    path: String,
    line: Option<u32>,
    column: Option<u32>,
) -> Result<(), ShellError> {
    let (path, l, c) = resolve(&path)?;
    let (line, column) = (line.or(l), column.or(c));
    let configured = settings(&app)
        .editor
        .and_then(|e| find_editor(&e).map(|p| (p, goto_for(&e))));
    let found = configured.or_else(|| {
        EDITORS
            .iter()
            .find_map(|(n, g)| find_editor(n).map(|p| (p, *g)))
    });
    let Some((editor, goto)) = found else {
        return open_default(&path);
    };
    let mut cmd = Command::new(&editor);
    let at = match (line, column) {
        (Some(l), Some(c)) => format!("{}:{l}:{c}", path.display()),
        (Some(l), None) => format!("{}:{l}", path.display()),
        _ => String::new(),
    };
    match goto {
        Goto::Flag if !at.is_empty() => cmd.arg("-g").arg(at),
        Goto::Suffix if !at.is_empty() => cmd.arg(at),
        _ => cmd.arg(&path),
    };
    launch(cmd, &editor.display().to_string(), false)
}

fn goto_for(command: &str) -> Goto {
    let stem = Path::new(command)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    EDITORS
        .iter()
        .find(|(n, _)| *n == stem)
        .map_or(Goto::None, |(_, g)| *g)
}

/// The OS's own association for the file (or folder).
pub fn open_default(path: &Path) -> Result<(), ShellError> {
    #[cfg(windows)]
    let cmd = {
        use std::os::windows::process::CommandExt;
        // Always quoted: Explorer splits a bare path at a comma. A Windows path holds no quote.
        let mut cmd = Command::new(system_explorer());
        cmd.raw_arg(format!("\"{}\"", path.display()));
        cmd
    };
    #[cfg(not(windows))]
    let cmd = {
        let mut cmd = Command::new("open");
        cmd.arg(path);
        cmd
    };
    launch(cmd, "the default app", false)
}

#[cfg(windows)]
/// `%SystemRoot%\explorer.exe`, never one found on a search path.
fn system_explorer() -> PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    Path::new(&root).join("explorer.exe")
}

#[tauri::command]
pub async fn shell_open_terminal(app: AppHandle, path: String) -> Result<(), ShellError> {
    let (path, _, _) = resolve(&path)?;
    let dir = if path.is_dir() {
        path
    } else {
        path.parent().map(Path::to_path_buf).unwrap_or(path)
    };
    let shell = settings(&app).terminal.and_then(|s| which(&s));
    // The folder is only ever the working directory: `wt -d .` opens there, and a `;` in a path
    // can't split Windows Terminal's command line.
    let mut console = false;
    let mut cmd = match which("wt") {
        Some(wt) if cfg!(windows) => {
            let mut cmd = Command::new(wt);
            cmd.args(["-d", "."]).args(shell);
            cmd
        }
        _ if cfg!(windows) => {
            let shell = shell
                .or_else(|| which("pwsh"))
                .or_else(|| which("powershell"));
            console = true;
            Command::new(shell.unwrap_or_else(|| "cmd.exe".into()))
        }
        _ => {
            let mut cmd = Command::new("open");
            cmd.args(["-a", "Terminal", "."]);
            cmd
        }
    };
    cmd.current_dir(&dir);
    launch(cmd, "the terminal", console)
}

#[tauri::command]
pub async fn shell_reveal_path(path: String) -> Result<(), ShellError> {
    let (path, _, _) = resolve(&path)?;
    #[cfg(windows)]
    let cmd = {
        use std::os::windows::process::CommandExt;
        // Explorer parses `/select,` itself; `resolve` rejected quotes, so this quoting holds.
        let mut cmd = Command::new(system_explorer());
        cmd.raw_arg(format!("/select,\"{}\"", path.display()));
        cmd
    };
    #[cfg(not(windows))]
    let cmd = {
        let mut cmd = Command::new("open");
        cmd.arg("-R").arg(&path);
        cmd
    };
    launch(cmd, "the file manager", false)
}

/// An http(s) URL that reaches the opener as one argument: no whitespace, quotes or control
/// characters, so nothing in it can be read as a switch or split into two arguments.
fn check_url(url: &str) -> Result<&str, ShellError> {
    let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    let scheme = lower.starts_with("http://") || lower.starts_with("https://");
    let clean = !url
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '"' | '<' | '>' | '`'));
    let host = url.split_once("://").map_or("", |(_, rest)| rest);
    if !scheme || !clean || url.len() > 2048 || host.is_empty() {
        return Err(fail("invalidUrl", "only plain http and https links open"));
    }
    Ok(url)
}

#[tauri::command]
pub async fn shell_open_url(url: String) -> Result<(), ShellError> {
    let url = check_url(&url)?;
    #[cfg(windows)]
    let cmd = {
        // The URL protocol handler opens the default browser; explorer.exe would treat a comma in
        // the URL as a switch separator.
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        let mut cmd = Command::new(Path::new(&root).join("System32").join("rundll32.exe"));
        cmd.arg("url.dll,FileProtocolHandler").arg(url);
        cmd
    };
    #[cfg(target_os = "macos")]
    let cmd = {
        let mut cmd = Command::new("open");
        cmd.arg(url);
        cmd
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let cmd = {
        let mut cmd = Command::new("xdg-open");
        cmd.arg(url);
        cmd
    };
    launch(cmd, "the browser", false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_a_position_off_a_path_but_never_the_drive_colon() {
        assert_eq!(
            split_position(r"C:\a\b.rs:12:5"),
            (r"C:\a\b.rs", Some(12), Some(5))
        );
        assert_eq!(
            split_position(r"C:\a\b.rs:12"),
            (r"C:\a\b.rs", Some(12), None)
        );
        assert_eq!(split_position(r"C:\a\b.rs"), (r"C:\a\b.rs", None, None));
        assert_eq!(split_position("/a/b:c"), ("/a/b:c", None, None));
    }

    #[test]
    fn refuses_relative_missing_and_quoted_paths() {
        let here = std::env::current_dir().unwrap();
        let code = |p: &str| resolve(p).err().map(|e| e.code);
        assert_eq!(code("Cargo.toml"), Some("notAbsolute"));
        assert_eq!(code(&format!("{}\"x", here.display())), Some("invalidPath"));
        assert_eq!(
            code(&here.join("no-such-file").display().to_string()),
            Some("notFound")
        );
        let file = here.join("Cargo.toml").display().to_string();
        assert_eq!(resolve(&format!("{file}:3:1")).unwrap().1, Some(3));
    }

    #[test]
    fn opens_only_plain_web_links() {
        let ok = |u: &str| check_url(u).is_ok();
        assert!(ok("http://localhost:5173/"));
        assert!(ok("HTTPS://example.com/a?b=1,2#c"));
        assert!(!ok("file:///C:/Windows/system32/calc.exe"));
        assert!(!ok("javascript:alert(1)"));
        assert!(!ok("http://"));
        assert!(!ok("https://"));
        assert!(!ok("http://a b"));
        assert!(!ok("http://a\"b"));
        assert!(!ok("http://a\nb"));
    }

    #[test]
    fn error_payload_matches_the_protocol_fixture() {
        let fixture = include_str!("../../../../packages/protocol/fixtures/v1/shell/error.json");
        let want: serde_json::Value = serde_json::from_str(fixture).unwrap();
        let got = fail("notFound", r"C:\mw\gone does not exist");
        assert_eq!(serde_json::to_value(got).unwrap(), want);
    }
}
