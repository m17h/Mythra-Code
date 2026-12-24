//! Opening the app again after it has replaced itself. Tauri's own restart has macOS open it in the
//! background: the user pressed "Update and restart" and saw the window go, and it came back behind
//! whatever else was open.
// quirk: PLATFORM-109

use std::io;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio, id};

/// Waits for `$1` to end, then opens `$2` as a click on it does. Not before: a second launch only wakes
/// the first one.
const REOPEN: &str =
    "while /bin/kill -0 \"$1\" 2>/dev/null; do /bin/sleep 0.1; done; exec /usr/bin/open \"$2\"";

/// Leaves behind what opens this app once this process has ended.
pub fn after_exit() -> io::Result<()> {
    let program = std::env::current_exe()?;
    // <app>/Contents/MacOS/<program>
    let app = program
        .ancestors()
        .nth(3)
        .filter(|app| app.extension().is_some_and(|e| e == "app"))
        .ok_or_else(|| io::Error::other("not in an app"))?;
    Command::new("/bin/sh")
        .args(["-c", REOPEN, "sh", &id().to_string()])
        .arg(app)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // The terminal or program this one was started from ends it otherwise.
        .process_group(0)
        .spawn()
        .map(drop)
}
