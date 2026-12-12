//! A local development page is untrusted. Render it in a separate, disposable
//! browser process, never in a webview with the app's origin, cookies or IPC.
//! There is no debugger socket, script bridge, browser extension or shell.

use std::{
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use tokio::{io::AsyncReadExt, sync::Semaphore, time::timeout};

static SLOT: Semaphore = Semaphore::const_new(1);
const MAX_PNG: u64 = 8 * 1024 * 1024;
const MAX_LOG: usize = 128 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    png: String,
    console: Vec<String>,
}

fn page_address(raw: &str) -> Result<tauri::Url, String> {
    let invalid = "Enter a local HTTP or HTTPS address with a port above 1023, without credentials, query or fragment.";
    if raw.len() > 2048 || raw.chars().any(char::is_control) {
        return Err(invalid.into());
    }
    let url = tauri::Url::parse(raw).map_err(|_| invalid)?;
    if !matches!(url.scheme(), "http" | "https")
        || !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        || !url.port().is_some_and(|port| port > 1023)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid.into());
    }
    Ok(url)
}

// Never look in the project working directory or resolve a program from PATH.
fn browser() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let roots = [Some(PathBuf::from("/Applications")), std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Applications"))];
    #[cfg(target_os = "macos")]
    let names = [
        "Google Chrome.app/Contents/MacOS/Google Chrome",
        "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "Chromium.app/Contents/MacOS/Chromium",
    ];
    #[cfg(windows)]
    let roots = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].map(|key| std::env::var_os(key).map(PathBuf::from));
    #[cfg(windows)]
    let names = [r"Google\Chrome\Application\chrome.exe", r"Microsoft\Edge\Application\msedge.exe", r"Chromium\Application\chrome.exe"];
    #[cfg(not(any(windows, target_os = "macos")))]
    let roots = [Some(PathBuf::from("/usr/bin"))];
    #[cfg(not(any(windows, target_os = "macos")))]
    let names = ["google-chrome", "chromium", "microsoft-edge"];
    roots.into_iter().flatten().filter(|root| root.is_absolute())
        .flat_map(|root| names.into_iter().map(move |name| root.join(name)))
        .find(|path| path.is_file())
}

struct Scratch(PathBuf);

impl Scratch {
    fn create() -> Result<Self, String> {
        let path = std::env::temp_dir().join(format!("mythra-page-{}", uuid::Uuid::new_v4()));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&path).map_err(|_| "Could not create a temporary browser profile.")?;
        Ok(Self(path))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn path_flag(flag: &str, path: &Path) -> OsString {
    let mut value = OsString::from(flag);
    value.push(path);
    value
}

// Chromium's stderr also contains unrelated operating-system and profile
// diagnostics. Show only bounded page console entries, as untrusted plain text.
// These never become model context or app logs.
async fn read_console(mut stderr: tokio::process::ChildStderr) -> Vec<String> {
    let mut bytes = Vec::new();
    let mut chunk = [0; 4096];
    while let Ok(n) = stderr.read(&mut chunk).await {
        if n == 0 { break; }
        // Keep draining after the limit so noisy pages cannot block the child.
        bytes.extend_from_slice(&chunk[..n.min(MAX_LOG - bytes.len())]);
    }
    String::from_utf8_lossy(&bytes)
        .lines()
        .filter_map(|line| {
            let (_, event) = line.split_once(":CONSOLE")?;
            // Chromium has used both CONSOLE(12) and CONSOLE:12.
            let (number, payload) = event.split_once("] ")?;
            let line_number = number.strip_prefix(':')
                .or_else(|| number.strip_prefix('(')?.strip_suffix(')'))?;
            line_number.parse::<u32>().ok()?;
            let (text, _) = payload.rsplit_once(", source: ")?;
            Some(text)
        })
        .map(|text| text.chars().filter(|c| !c.is_control()).take(400).collect())
        .take(16)
        .collect()
}

#[tauri::command]
pub(crate) async fn capture_project_preview(webview: tauri::Webview, url: String, narrow: bool) -> Result<Preview, String> {
    if webview.label() != "main" {
        return Err("Only the main window can request a project preview.".into());
    }
    let url = page_address(&url)?;
    let _slot = SLOT.try_acquire().map_err(|_| "A preview is already loading. Try again in a moment.")?;
    let executable = browser().ok_or("To capture a preview, install Chrome, Edge or Chromium in its standard location.")?;
    let scratch = Scratch::create()?;
    let screenshot = scratch.0.join("preview.png");
    let mut command = crate::process_launch::background_command(executable);
    // The browser does not need the app's provider or operator environment.
    command.env_clear();
    for key in [
        "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "WINDIR",
        "ProgramFiles", "ProgramFiles(x86)", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    command.current_dir(&scratch.0)
        .args([
            "--headless", "--no-first-run", "--no-default-browser-check",
            "--disable-extensions", "--disable-sync", "--disable-background-networking",
            "--disable-component-update", "--disable-breakpad", "--log-level=0",
            "--enable-logging=stderr", "--hide-scrollbars", "--force-device-scale-factor=1",
            "--virtual-time-budget=2000",
            if narrow { "--window-size=390,844" } else { "--window-size=1440,960" },
        ])
        .arg(path_flag("--user-data-dir=", &scratch.0.join("profile")))
        .arg(path_flag("--screenshot=", &screenshot))
        .arg(url.as_str())
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);

    let mut child = crate::app_exit::spawn_child(|| command.spawn())
        .map_err(|_| "Could not start the preview browser.")?;
    let stderr = child.stderr.take().ok_or("Could not read browser messages.")?;
    let mut logs = tokio::spawn(read_console(stderr));
    let status = match timeout(Duration::from_secs(22), child.wait()).await {
        Ok(Ok(status)) => status,
        _ => {
            logs.abort();
            if let Some(pid) = child.id() {
                let _ = crate::kill_process_tree(pid);
            }
            let _ = child.start_kill();
            let _ = timeout(Duration::from_secs(2), child.wait()).await;
            return Err("The browser did not finish. Check the address and server, then try again.".into());
        }
    };
    let console = match timeout(Duration::from_millis(500), &mut logs).await {
        Ok(Ok(entries)) => entries,
        _ => { logs.abort(); Vec::new() }
    };
    let failed = "No preview was captured. Check that the server is running and the browser can open this page.";
    if !status.success() { return Err(failed.into()); }
    let file = tokio::fs::File::open(&screenshot).await.map_err(|_| failed)?;
    let mut bytes = Vec::new();
    file.take(MAX_PNG + 1).read_to_end(&mut bytes).await.map_err(|_| failed)?;
    if bytes.len() > MAX_PNG as usize || bytes.len() < 24 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(failed.into());
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    if !(1..=2048).contains(&width) || !(1..=2048).contains(&height) {
        return Err("Unexpected browser capture size.".into());
    }
    Ok(Preview { png: STANDARD.encode(bytes), console })
}
