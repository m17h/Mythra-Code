//! Attach to the engine or start it (lifecycle.md §10.2, 0001 §2.6).
//!
//! An OS file lock on `<home>/bootstrap.lock` is held across read → probe → spawn → healthy, so
//! shells launched at the same instant give one engine. It's released when this returns, or when
//! the shell dies, so a crashed shell never wedges the next one.

use std::cmp::Ordering;
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

use crate::engine_http::{self, EngineJson, cmp_version, read_engine_json};
use crate::paths::{Sidecars, log_line};
use crate::process::{self, Owned};
use crate::waiting::{self, EngineWait, Host, LEAVING};

/// The engine's exit code when another engine holds the singleton (lifecycle.md E2).
const EXIT_LOCKED: i64 = 3;
const LOCK_WAIT: Duration = Duration::from_secs(15);
const START_WAIT: Duration = Duration::from_secs(10);

enum Probe {
    /// B2 (or B4: a newer engine is used as is; `hello` negotiates the protocol).
    Attach(EngineJson),
    /// B3: an older engine. Drain it, wait for its verified exit, then start ours.
    Replace(EngineJson),
    /// Already draining or stopping: wait for it to go.
    WaitExit(EngineJson),
    /// B7: alive and verified, but `/health` never answered.
    Unresponsive(EngineJson),
    /// B5: no engine.json, or its PID is gone or isn't the engine any more.
    Nothing,
}

pub fn attach_or_start(
    home: &Path,
    sidecars: &Sidecars,
    version: &str,
    host: &Host,
) -> Result<EngineJson, String> {
    let started = Instant::now();
    std::fs::create_dir_all(home).map_err(|e| format!("create {}: {e}", home.display()))?;
    let _lock = take_lock(&home.join("bootstrap.lock"), host)?;
    for _round in 0..3 {
        match probe(home, version, host) {
            Probe::Attach(info) => {
                log_line(
                    home,
                    &format!(
                        "attached to engine pid {} in {:?}",
                        info.pid,
                        started.elapsed()
                    ),
                );
                return Ok(info);
            }
            Probe::Replace(info) => {
                log_line(
                    home,
                    &format!("engine {} is older than {version}: draining", info.version),
                );
                engine_http::drain(&info, "wait")?;
                wait_exit(&info, host)?;
            }
            Probe::WaitExit(info) => wait_exit(&info, host)?,
            Probe::Unresponsive(info) => {
                (host.say)(Some(EngineWait::NotAnswering));
                return Err(format!("Engine not responding (pid {}).", info.pid));
            }
            Probe::Nothing => {}
        }
        // Also after a wait: an engine started now would outlive the app that's quitting.
        if (host.leaving)() {
            return Err(LEAVING.into());
        }
        (host.say)(None);
        match spawn_and_wait(home, sidecars)? {
            Some(info) => {
                log_line(
                    home,
                    &format!("started engine pid {} in {:?}", info.pid, started.elapsed()),
                );
                return Ok(info);
            }
            None => log_line(home, "engine lost the singleton race; probing again"), // B6
        }
    }
    Err("could not start or attach to the engine".into())
}

fn take_lock(path: &Path, host: &Host) -> Result<File, String> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| format!("open {}: {e}", path.display()))?;
    let deadline = Instant::now() + LOCK_WAIT;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(std::fs::TryLockError::WouldBlock)
                if Instant::now() < deadline && !(host.leaving)() =>
            {
                sleep(Duration::from_millis(20))
            }
            Err(e) => return Err(format!("bootstrap lock: {e}")),
        }
    }
}

fn probe(home: &Path, version: &str, host: &Host) -> Probe {
    let Some(info) = read_engine_json(home) else {
        return Probe::Nothing;
    };
    // PID first: a dead loopback port takes ~2 s to refuse on Windows.
    if !process::engine_alive(info.pid, &info.process_started_at, &info.exe_path) {
        return Probe::Nothing;
    }
    let deadline = Instant::now() + START_WAIT;
    let health = loop {
        match engine_http::health(&info, Duration::from_secs(1)) {
            Ok(h) => break h,
            Err(_) if Instant::now() < deadline && !(host.leaving)() => {
                sleep(Duration::from_millis(100))
            }
            Err(_) => return Probe::Unresponsive(info),
        }
    };
    if health.state != "ready" {
        return Probe::WaitExit(info);
    }
    match cmp_version(&health.version, version) {
        Ordering::Less => Probe::Replace(info),
        _ => Probe::Attach(info),
    }
}

fn wait_exit(info: &EngineJson, host: &Host) -> Result<(), String> {
    let started = Instant::now();
    host.last.wait_for(Some(info.clone()));
    let result = waiting::until_gone(
        || process::engine_alive(info.pid, &info.process_started_at, &info.exe_path),
        || engine_http::status(info).ok(),
        host,
        || started.elapsed(),
        sleep,
    );
    host.last.wait_for(None);
    result
}

/// B5: start the engine through the trampoline, then poll `engine.json` and `/health` every
/// 10 ms. `None` means it exited LOCKED (B6).
fn spawn_and_wait(home: &Path, s: &Sidecars) -> Result<Option<EngineJson>, String> {
    for p in [&s.spawn, &s.node, &s.script] {
        if !p.exists() {
            return Err(format!("missing {}", p.display()));
        }
    }
    process::prepare_for_spawn();
    let mut cmd = Command::new(&s.spawn);
    cmd.args(["--detach", "--"]).arg(&s.node).arg(&s.script);
    // The engine runs on our own Node; the user's loader injection must not reach it.
    // quirk: PLATFORM-023
    for var in [
        "NODE_OPTIONS",
        "NODE_PATH",
        "NODE_REPL_EXTERNAL_MODULE",
        "MYTHRA_SPAWN",
    ] {
        cmd.env_remove(var);
    }
    // A neutral cwd: the profile folder would be locked while the engine runs.
    cmd.env("MYTHRA_HOME", home).current_dir(&s.dir);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(process::CREATE_NO_WINDOW);
    }
    let out = cmd.output().map_err(|e| format!("mythra-spawn: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if !out.status.success() {
        return Err(format!(
            "mythra-spawn failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let mut words = stdout.split_whitespace();
    let pid: u32 = words
        .next()
        .and_then(|w| w.parse().ok())
        .ok_or("mythra-spawn printed no PID")?;
    if words.next() == Some("no-breakaway") {
        log_line(
            home,
            "warning: launched inside a job that forbids breakaway; the engine shares its fate",
        );
    }
    let owned = Owned::open(pid);

    let deadline = Instant::now() + START_WAIT;
    while Instant::now() < deadline {
        if let Some(info) = read_engine_json(home).filter(|i| i.pid == pid) {
            if engine_http::health(&info, Duration::from_millis(500)).is_ok() {
                return Ok(Some(info));
            }
        }
        match owned.as_ref().map(Owned::exit_code) {
            None => return Ok(None), // gone before we could open it: probe again
            Some(Some(EXIT_LOCKED)) => return Ok(None),
            // macOS doesn't say how it ended. An engine that lost the race leaves another one running.
            // quirk: PLATFORM-100
            Some(Some(process::EXIT_UNKNOWN))
                if read_engine_json(home).is_some_and(|i| {
                    process::engine_alive(i.pid, &i.process_started_at, &i.exe_path)
                }) =>
            {
                return Ok(None);
            }
            Some(Some(code)) => {
                let log = home.join("logs").join("engine.log");
                return Err(format!(
                    "the engine exited with code {code}; see {}",
                    log.display()
                ));
            }
            Some(None) => {}
        }
        sleep(Duration::from_millis(10));
    }
    Err(format!(
        "the engine (pid {pid}) did not answer within {START_WAIT:?}"
    ))
}

/// Strip a `\\?\` prefix: resource paths come back verbatim, and tools downstream choke on them.
/// quirk: PLATFORM-009
pub fn plain_path(p: PathBuf) -> PathBuf {
    match p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => p,
    }
}
