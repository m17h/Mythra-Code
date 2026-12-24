//! Setup's helper (M7.3, lifecycle.md §10.3). The NSIS hooks (`nsis/hooks.nsh`) run a copy of the
//! shell binary with these flags, in this order, before setup writes or removes a file:
//!
//!   --installer-status <identifier>
//!       Exit code: how many runs the engine is working on (0 also when no engine runs; at most
//!       200), or 201 when an engine is alive but `/health` doesn't answer.
//!   --installer-drain <identifier> <wait|stop> <seconds> <shell exe>
//!       Asks the running shell to quit, drains the engine and waits for its verified exit within
//!       <seconds>. Exit code 0 when done, 20 the shell is still running, 21 the engine doesn't
//!       answer, 22 it's still working at the limit.
//!   --installer-clear <identifier> <path>...
//!       Takes the old program files away, all or none of them. Exit code 0 when done, 23 when
//!       one of them stays in use.
//!
//! The uninstaller has one more, for the user's data and only when they ask: `erase.rs`.
//!
//! 64 is wrong usage.
//!
//! Mythra Work runs the first two on a Mac as well, before it updates or removes the app.
//!
//! Nothing is ever killed here (I-E6): the shell is asked to quit through a named event it
//! listens on (a distributed notification on a Mac, `mac/setup.rs`), and the engine through
//! `/admin/drain`. The updater stops the engine the same way before it hands over to setup
//! (`updater.rs`).

use std::fs::OpenOptions;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::thread::sleep;
use std::time::{Duration, Instant};

use crate::engine_http::{self, read_engine_json};
use crate::paths::{data_root, log_line};
use crate::process;

const SHELL_WAIT: Duration = Duration::from_secs(20);
const FILES_WAIT: Duration = Duration::from_secs(15);
const DELETE_WAIT: Duration = Duration::from_secs(5);
const HEALTH_WAIT: Duration = Duration::from_secs(5);
/// Old program files on their way out: `<this><pid>` in the program folder.
const OLD: &str = "mythra-old-";
// Exit codes; hooks.nsh maps each to a message.
const UNRESPONSIVE: i32 = 201;
const SHELL_OPEN: i32 = 20;
const NOT_ANSWERING: i32 = 21;
pub const STILL_WORKING: i32 = 22;
const IN_USE: i32 = 23;

/// `Some(exit code)` when the process was started as setup's helper.
pub fn from_args() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        Some("--installer-status") if args.len() == 2 => status(&home(&args[1])?),
        Some("--installer-drain") if args.len() == 5 => {
            let mode = args[2].as_str();
            match (mode, args[3].parse()) {
                ("wait" | "stop", Ok(secs)) => {
                    let (limit, exe) = (Duration::from_secs(secs), Path::new(&args[4]));
                    drain(&args[1], &home(&args[1])?, mode, limit, exe)
                }
                _ => 64,
            }
        }
        Some("--installer-clear") if args.len() >= 3 => {
            let paths: Vec<PathBuf> = args[2..].iter().map(PathBuf::from).collect();
            match clear(&paths, FILES_WAIT) {
                Ok(()) => 0,
                Err(path) => {
                    let msg = format!("{} is still in use", path.display());
                    say(&home(&args[1])?, &msg);
                    IN_USE
                }
            }
        }
        #[cfg(windows)]
        Some("--installer-erase") if args.len() == 2 => crate::erase::run(&args[1]),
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
    log_line(home, &format!("install: {msg}"));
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

fn drain(identifier: &str, home: &Path, mode: &str, limit: Duration, shell: &Path) -> i32 {
    // The shell goes first: it holds its own exe, and it would start a new engine as soon as this
    // one exits.
    let asked = signal_shell_quit(identifier);
    let deadline = Instant::now() + SHELL_WAIT;
    // On a Mac a running program can be replaced, so its file says nothing.
    while (cfg!(windows) && in_use(shell)) || asked.iter().any(|p| p.exit_code().is_none()) {
        if Instant::now() >= deadline {
            say(home, "the app is still open");
            return SHELL_OPEN;
        }
        sleep(Duration::from_millis(100));
    }
    drain_engine(home, mode, limit).err().unwrap_or(0)
}

/// Drains the engine, if one runs, and waits for its verified exit. `Err` is the exit code above
/// that says why it's still there: `NOT_ANSWERING` or `STILL_WORKING`.
pub fn drain_engine(home: &Path, mode: &str, limit: Duration) -> Result<(), i32> {
    let live = read_engine_json(home)
        .filter(|i| process::engine_alive(i.pid, &i.process_started_at, &i.exe_path));
    let Some(info) = live else {
        return Ok(());
    };
    if !answers(&info) {
        say(
            home,
            &format!("the engine (pid {}) isn't answering", info.pid),
        );
        return Err(NOT_ANSWERING);
    }
    // A draining engine takes a second drain too: stop upgrades a wait (lifecycle.md E8).
    if let Err(e) = engine_http::drain(&info, mode) {
        log_line(home, &format!("install: drain({mode}): {e}"));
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
            return Err(STILL_WORKING);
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
    Ok(())
}

/// Whether something runs the file, or holds it open in a way that keeps others from writing it.
fn in_use(path: &Path) -> bool {
    match OpenOptions::new().write(true).open(path) {
        Ok(_) => false,
        Err(e) => e.kind() != ErrorKind::NotFound,
    }
}

/// Moves the old program files into a folder beside them and deletes it, so setup writes new files
/// where nothing is. Waiting until the old ones are free isn't enough. For a while after an app
/// exits, Defender and Windows' app inventory open its files again and again, a fraction of a second
/// at a time, and setup stops halfway on an error box when it meets one that's open. And an update
/// never runs the old uninstaller, so what the new version doesn't have would stay.
///
/// A file that stays in use past `limit` is the error; the others are then back in their place.
// quirk: PLATFORM-025, PLATFORM-041
fn clear(paths: &[PathBuf], limit: Duration) -> Result<(), PathBuf> {
    // A folder must hold the engine to be ours: people can install into a folder of their own.
    let ours = |p: &&PathBuf| p.is_file() || p.join("engine.mjs").is_file();
    let old: Vec<&PathBuf> = paths.iter().filter(ours).collect();
    let Some(dir) = paths[0].parent().filter(|_| !old.is_empty()) else {
        return Ok(());
    };
    let aside = dir.join(format!("{OLD}{}", std::process::id()));
    let moved = |p: &Path| aside.join(p.file_name().unwrap_or_default());
    let _ = std::fs::create_dir(&aside);
    let deadline = Instant::now() + limit;
    for (done, path) in old.iter().enumerate() {
        if !rename_when_free(path, &moved(path), deadline) {
            let deadline = Instant::now() + FILES_WAIT;
            for path in &old[..done] {
                rename_when_free(&moved(path), path, deadline);
            }
            let _ = std::fs::remove_dir(&aside);
            return Err(path.to_path_buf());
        }
    }
    // Also what an earlier setup had to leave. What's still open now goes the next time.
    let left = || {
        let entries = std::fs::read_dir(dir).into_iter().flatten().flatten();
        entries
            .filter(|e| e.file_name().to_string_lossy().starts_with(OLD))
            .filter(|e| std::fs::remove_dir_all(e.path()).is_err())
            .count()
    };
    let deadline = Instant::now() + DELETE_WAIT;
    while left() > 0 && Instant::now() < deadline {
        sleep(Duration::from_millis(50));
    }
    Ok(())
}

/// Renames a file or folder as soon as nothing uses it, or gives up at the deadline.
fn rename_when_free(from: &Path, to: &Path, deadline: Instant) -> bool {
    loop {
        // Windows would rename a running exe. It refuses a folder while a file in it is open.
        if (from.is_dir() || !in_use(from)) && std::fs::rename(from, to).is_ok() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        sleep(Duration::from_millis(20));
    }
}

#[cfg(windows)]
fn event_name(identifier: &str) -> Vec<u16> {
    format!("Local\\{identifier}.quit-for-setup")
        .encode_utf16()
        .chain(Some(0))
        .collect()
}

/// Signals the running shell's quit event, if a shell is running. Its file says when it has gone.
#[cfg(windows)]
fn signal_shell_quit(identifier: &str) -> [process::Owned; 0] {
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
    []
}

#[cfg(target_os = "macos")]
use crate::mac::setup::{listen_for_setup as listen, signal_shell_quit};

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

/// On the main thread.
#[cfg(target_os = "macos")]
pub fn listen_for_setup(app: tauri::AppHandle) {
    listen(app);
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::windows::fs::OpenOptionsExt;

    const SHARE_READ: u32 = 1;

    /// A program folder with an app, an engine and someone else's file.
    fn program(name: &str) -> (PathBuf, Vec<PathBuf>) {
        let dir = std::env::temp_dir().join(format!("mythra-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("engine")).unwrap();
        for file in ["app.exe", "node.exe", "engine/engine.mjs", "notes.txt"] {
            fs::write(dir.join(file), file).unwrap();
        }
        let paths = ["app.exe", "node.exe", "engine", "missing.exe"].map(|f| dir.join(f));
        (dir, paths.to_vec())
    }

    fn names(dir: &Path) -> Vec<String> {
        let entries = fs::read_dir(dir).unwrap().flatten();
        let mut names: Vec<String> = entries
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn reader(path: &Path) -> std::io::Result<fs::File> {
        OpenOptions::new()
            .read(true)
            .share_mode(SHARE_READ)
            .open(path)
    }

    /// Setup writes its files as soon as the app has quit; a running exe must never pass for that.
    #[test]
    fn a_running_exe_is_in_use_and_a_missing_file_is_free() {
        let me = std::env::current_exe().unwrap();
        assert!(in_use(&me));
        assert!(!in_use(&me.with_file_name("no-such-file.exe")));
    }

    #[test]
    fn old_files_go_although_a_scanner_keeps_opening_them() {
        let (dir, paths) = program("scanned");
        fs::create_dir(dir.join("mythra-old-1")).unwrap();
        let (exe, script) = (paths[0].clone(), paths[2].join("engine.mjs"));
        let scanner = std::thread::spawn(move || {
            while exe.exists() || script.exists() {
                let open = (reader(&exe), reader(&script));
                sleep(Duration::from_millis(60));
                drop(open);
                sleep(Duration::from_millis(30));
            }
        });
        assert_eq!(clear(&paths, FILES_WAIT), Ok(()));
        scanner.join().unwrap();
        assert_eq!(names(&dir), ["notes.txt"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_that_stays_in_use_puts_the_others_back() {
        let (dir, paths) = program("held");
        let before = names(&dir);
        let open = reader(&paths[1]).unwrap();
        assert_eq!(clear(&paths, Duration::ZERO), Err(paths[1].clone()));
        assert_eq!(names(&dir), before);
        assert_eq!(fs::read_to_string(&paths[0]).unwrap(), "app.exe");
        drop(open);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_folder_without_the_engine_in_it_is_not_ours() {
        let (dir, paths) = program("other");
        fs::rename(paths[2].join("engine.mjs"), paths[2].join("mine.txt")).unwrap();
        assert_eq!(clear(&paths, FILES_WAIT), Ok(()));
        assert_eq!(names(&dir), ["engine", "notes.txt"]);
        fs::remove_dir_all(&dir).unwrap();
    }
}
