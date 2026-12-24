//! macOS: what a Job Object does on Windows. The program leads a process group of its own, and the
//! helper follows every process it starts (tree.rs), because an agent's shells and tools leave that
//! group: Claude Code starts each command in a session of its own.

use std::ffi::{OsStr, OsString};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::{Command, ExitStatus, Stdio, exit};

use crate::tree::{Event, Tree, Watch};

/// Run `cmd` as the leader of a new process group. When it exits, when the parent dies or when this
/// helper is asked to end, the whole tree gets SIGKILL.
/// quirk: PLATFORM-001, PLATFORM-099
/// `raw_args` never reaches here as true: `parse` rejects `--raw-args` off Windows.
pub fn run_contained(parent_pid: Option<u32>, _raw_args: bool, cmd: &[OsString]) -> ! {
    // Before the program starts, so that no request to end is missed.
    let watch = match Watch::new(parent_pid.map(|pid| pid as libc::pid_t)) {
        Ok(w) => w,
        Err(e) => {
            eprintln!("mythra-spawn: watch: {e}");
            exit(70)
        }
    };
    let mut child = match Command::new(&cmd[0])
        .args(&cmd[1..])
        .process_group(0)
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            eprintln!("mythra-spawn: spawn {:?}: {e}", cmd[0]);
            exit(71)
        }
    };
    let mut tree = Tree::new(&watch, child.id() as libc::pid_t);
    loop {
        // `child` is reaped only here, so its PID, and with it the group's, is still ours below.
        let ended = match watch.next() {
            Event::Forked(pid) => {
                tree.look_below(pid);
                None
            }
            Event::ProgramMayHaveExited => None,
            Event::ParentGone => Some(75),
            Event::AskedToEnd(signal) => Some(128 + signal),
        };
        if let Some(code) = ended {
            tree.kill();
            let _ = child.wait();
            exit(code)
        }
        if tree.program_exited() {
            // The rest goes while the program is a zombie: its PID can't be anyone else's yet.
            tree.kill();
            exit(child.wait().map_or(70, code_of))
        }
    }
}

/// The program's exit code, or a shell's way of saying which signal ended it.
fn code_of(status: ExitStatus) -> i32 {
    status
        .code()
        .unwrap_or_else(|| 128 + status.signal().unwrap_or(0))
}

/// The engine trampoline: a new session (no controlling terminal, own process group), null stdio.
pub fn detach_and_exit(cmd: &[OsString]) -> ! {
    let mut c = Command::new(&cmd[0]);
    c.args(&cmd[1..])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // SAFETY: `setsid` is async-signal-safe, which is all that may run between fork and exec.
    unsafe {
        c.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    match c.spawn() {
        Ok(child) => {
            println!("{} breakaway", child.id());
            exit(0)
        }
        Err(e) => {
            eprintln!("mythra-spawn: detach spawn failed: {e}");
            exit(71)
        }
    }
}

pub fn secure_dir(dir: &OsStr) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("create: {e}"))?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())
}
