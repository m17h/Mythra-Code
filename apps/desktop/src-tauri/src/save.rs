//! Share a thread (`shell_save_page` and `shell_open_page` in packages/protocol/src/shell.ts): the
//! native Save dialog for the web page the web view made, and opening that page in the browser. Like
//! the folder picker, the web view can't write anywhere the user didn't pick here, and the only
//! pages it can open are the ones saved here since the app started.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::open::{ShellError, fail, open_default};

static SAVED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// A name the file systems we run on accept, whatever the web view sent.
fn file_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .filter(|c| !c.is_control() && !r#"<>:"/\|?*"#.contains(*c))
        .take(120)
        .collect();
    let stem = clean
        .strip_suffix(".html")
        .unwrap_or(&clean)
        .trim_matches([' ', '.']);
    format!("{}.html", if stem.is_empty() { "Thread" } else { stem })
}

/// The path the user picked, always ending in .html (or .htm), so it opens as a page.
fn as_page(path: PathBuf) -> PathBuf {
    let page = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"));
    if page {
        return path;
    }
    let mut name = path.into_os_string();
    name.push(".html");
    name.into()
}

#[tauri::command]
pub async fn shell_save_page(
    window: WebviewWindow,
    name: String,
    html: String,
) -> Result<Option<String>, ShellError> {
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let mut dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Save this thread")
        .add_filter("Web page", &["html", "htm"])
        .set_file_name(file_name(&name));
    if let Ok(downloads) = window.path().download_dir() {
        dialog = dialog.set_directory(downloads);
    }
    dialog.save_file(move |picked| {
        let _ = tx.try_send(picked);
    });
    let Some(path) = rx.recv().await.flatten().and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    let named = as_page(path.clone());
    // The dialog asked before replacing the name it showed, not the one with .html added.
    if named != path && named.exists() {
        return Err(fail(
            "saveFailed",
            format!("{} is already there", named.display()),
        ));
    }
    std::fs::write(&named, html)
        .map_err(|e| fail("saveFailed", format!("{}: {e}", named.display())))?;
    let shown = named.display().to_string();
    SAVED.lock().unwrap_or_else(|e| e.into_inner()).push(named);
    Ok(Some(shown))
}

#[tauri::command]
pub async fn shell_open_page(path: String) -> Result<(), ShellError> {
    let path = Path::new(&path);
    let ours = SAVED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .any(|p| p == path);
    if !ours {
        return Err(fail("invalidPath", "only a page saved here opens"));
    }
    if !path.exists() {
        return Err(fail("notFound", "the file isn't there any more"));
    }
    open_default(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_a_page_whatever_the_title_holds() {
        assert_eq!(file_name("Fix a/b: \"c\"?.html"), "Fix ab c.html");
        assert_eq!(file_name("..\\..\\evil.exe"), "evil.exe.html");
        assert_eq!(file_name(" . "), "Thread.html");
        assert_eq!(as_page("a.HTM".into()), PathBuf::from("a.HTM"));
        assert_eq!(as_page("v1.2".into()), PathBuf::from("v1.2.html"));
    }
}
