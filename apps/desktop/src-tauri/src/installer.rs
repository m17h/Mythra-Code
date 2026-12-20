//! Setup's helper (M7.3, lifecycle.md §10.3). The NSIS hooks (`nsis/hooks.nsh`) run a copy of the
//! shell binary with one of these flags before any file is replaced or removed:
//!
//!   --installer-status <identifier>
//!       Exit code: how many runs the engine is working on (0 also when no engine runs; at most
//!       200), or 201 when an engine is alive but `/health` doesn't answer.
//!   --installer-drain <identifier> <wait|stop> <seconds> <exe>...
//!       Asks the running shell to quit, drains the engine, waits for its verified exit within
//!       <seconds>, then for every <exe> (the shell first) to come free. Exit code 0 when done,
//!       20 the shell is still running, 21 the engine doesn't answer, 22 it's still working at the
//!       limit, 23 a file is still in use, 64 usage.
//!
//! Nothing is ever killed here (I-E6): the shell is asked to quit through a named event it
//! listens on, and the engine through `/admin/drain`.

use std::path::{Path, PathBuf};
use std::thread::sleep;
use std::time::{Duration, Instant};

use crate::engine_http::{self, read_engine_json};
use crate::paths::{data_root, log_line};
use crate::process;

const SHELL_WAIT: Duration = Duration::from_secs(20);
const FILES_WAIT: Duration = Duration::from_secs(15);
const HEALTH_WAIT: Duration = Duration::from_secs(5);
// Exit codes; hooks.nsh maps each to a message.
const UNRESPONSIVE: i32 = 201;
const SHELL_OPEN: i32 = 20;
const NOT_ANSWERING: i32 = 21;
const STILL_WORKING: i32 = 22;
const IN_USE: i32 = 23;

/// `Some(exit code)` when the process was started as setup's helper.
pub fn from_args() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        Some("--installer-status") if args.len() == 2 => status(&home(&args[1])?),
        Some("--installer-drain") if args.len() >= 5 => {
            let mode = args[2].as_str();
            let secs = args[3].parse::<u64>().ok();
            match (mode, secs) {
                ("wait" | "stop", Some(secs)) => {
                    let files: Vec<PathBuf> = args[4..].iter().map(PathBuf::from).collect();
                    let limit = Duration::from_secs(secs);
                    drain(&args[1], &home(&args[1])?, mode, limit, &files)
                }
                _ => 64,
            }
        }
        Some(flag) if flag.starts_with("--installer-") => 64,
        _ => return None,
    };
    Some(code)
}

fn home(identifier: &str) -> Option<PathBuf> {
    std::env::home_dir().map(|h| data_root(identifier, &h))
}

fn say(home: &Path, msg: &str) {
    println!("{msg}");
    log_line(home, &format!("setup: {msg}"));
}

fn status(home: &Path) -> i32 {
    let Some(info) = read_engine_json(home) else {
        return 0;
    };
    if !process::engine_alive(info.pid, &info.process_started_at, &info.exe_path) {
        return 0;
    }
    if !answers(&info) {
        say(
            home,
            &format!("the engine (pid {}) isn't answering", info.pid),
        );
        return UNRESPONSIVE;
    }
    // Asked whatever the engine's state: a draining engine still reports what it waits for.
    engine_http::status(&info).map_or(UNRESPONSIVE, |s| s.active_work.min(200) as i32)
}

fn answers(info: &engine_http::EngineJson) -> bool {
    let deadline = Instant::now() + HEALTH_WAIT;
    loop {
        match engine_http::health(info, Duration::from_secs(1)) {
            Ok(_) => return true,
            Err(_) if Instant::now() < deadline => sleep(Duration::from_millis(200)),
            Err(_) => return false,
        }
    }
}

fn drain(identifier: &str, home: &Path, mode: &str, limit: Duration, files: &[PathBuf]) -> i32 {
    // The shell goes first: it holds its own exe, and it would start a new engine as soon as this
    // one exits.
    signal_shell_quit(identifier);
    if !wait_free(&files[..1], SHELL_WAIT) {
        say(home, "the app is still open");
        return SHELL_OPEN;
    }
    let live = read_engine_json(home)
        .filter(|i| process::engine_alive(i.pid, &i.process_started_at, &i.exe_path));
    if let Some(info) = live {
        if !answers(&info) {
            say(
                home,
                &format!("the engine (pid {}) isn't answering", info.pid),
            );
            return NOT_ANSWERING;
        }
        // A draining engine takes a second drain too: stop upgrades a wait (lifecycle.md E8).
        if let Err(e) = engine_http::drain(&info, mode) {
            log_line(home, &format!("setup: drain({mode}): {e}"));
        }
        say(
            home,
            &format!("asked the engine (pid {}) to {mode}", info.pid),
        );
        let started = Instant::now();
        let mut said = Instant::now();
        while process::engine_alive(info.pid, &info.process_started_at, &info.exe_path) {
            if started.elapsed() >= limit {
                say(
                    home,
                    &format!("the engine is still working after {limit:?}"),
                );
                return STILL_WORKING;
            }
            if said.elapsed() >= Duration::from_secs(10) {
                said = Instant::now();
                let n = engine_http::status(&info).map_or(0, |s| s.active_work);
                say(
                    home,
                    &format!(
                        "still waiting: {n} running ({}s)",
                        started.elapsed().as_secs()
                    ),
                );
            }
            sleep(Duration::from_millis(100));
        }
        say(home, "the engine has exited");
    }
    // Defender and process rundown can hold an exe for a moment after its process exits.
    // quirk: PLATFORM-025
    if !wait_free(files, FILES_WAIT) {
        say(home, "program files are still in use");
        return IN_USE;
    }
    0
}

/// Waits until each file can be opened for writing (a running exe can't), or doesn't exist.
fn wait_free(files: &[PathBuf], limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    let in_use = |p: &PathBuf| match std::fs::OpenOptions::new().write(true).open(p) {
        Ok(_) => false,
        Err(e) => e.kind() != std::io::ErrorKind::NotFound,
    };
    while files.iter().any(in_use) {
        if Instant::now() >= deadline {
            return false;
        }
        sleep(Duration::from_millis(100));
    }
    true
}

#[cfg(windows)]
fn event_name(identifier: &str) -> Vec<u16> {
    format!("Local\\{identifier}.quit-for-setup")
        .encode_utf16()
        .chain(Some(0))
        .collect()
}

/// Signals the running shell's quit event, if a shell is running.
#[cfg(windows)]
fn signal_shell_quit(identifier: &str) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{EVENT_MODIFY_STATE, OpenEventW, SetEvent};
    let name = event_name(identifier);
    // SAFETY: a NUL-terminated name; the handle is closed right after.
    unsafe {
        let h = OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr());
        if !h.is_null() {
            SetEvent(h);
            CloseHandle(h);
        }
    }
}

#[cfg(not(windows))]
fn signal_shell_quit(_identifier: &str) {}

/// The shell's side: quit when setup signals the event. Closing the window only hides it, so
/// without this setup could only ask the user to quit from the tray.
#[cfg(windows)]
pub fn listen_for_setup(app: tauri::AppHandle) {
    use windows_sys::Win32::System::Threading::{CreateEventW, INFINITE, WaitForSingleObject};
    let name = event_name(&app.config().identifier);
    // SAFETY: a NUL-terminated name; an auto-reset event that this process keeps open until exit.
    let h = unsafe { CreateEventW(std::ptr::null(), 0, 0, name.as_ptr()) } as usize;
    if h == 0 {
        return;
    }
    std::thread::spawn(move || {
        // SAFETY: the handle stays open for the life of the process.
        unsafe { WaitForSingleObject(h as _, INFINITE) };
        if let Some(engine) = tauri::Manager::try_state::<crate::engine::Engine>(&app) {
            log_line(&engine.home, "setup asked the shell to quit");
        }
        app.exit(0);
    });
}

#[cfg(not(windows))]
pub fn listen_for_setup(_app: tauri::AppHandle) {}

#[cfg(test)]
mod tests {
    use super::*;

    /// Setup replaces files only once this says they're free; a running exe must never pass.
    #[cfg(windows)]
    #[test]
    fn a_running_exe_is_in_use_and_a_missing_file_is_free() {
        let me = std::env::current_exe().unwrap();
        assert!(!wait_free(std::slice::from_ref(&me), Duration::ZERO));
        let missing = me.with_file_name("no-such-file.exe");
        assert!(wait_free(&[missing], Duration::ZERO));
    }
}
