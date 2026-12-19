//! macOS (and other Unix): process groups instead of Job Objects. Compiled, not yet exercised; the
//! Mac plan items (M0.9, M1.9 Mac) prove it.

use std::ffi::{OsStr, OsString};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio, exit};
use std::thread::sleep;
use std::time::Duration;

/// Run `cmd` as the leader of a new process group. When it exits, or the parent dies, the whole
/// group gets SIGKILL. Unlike a Job Object, a descendant can leave the group with `setsid`.
/// quirk: PLATFORM-001
/// `raw_args` never reaches here as true: `parse` rejects `--raw-args` off Windows.
pub fn run_contained(parent_pid: Option<u32>, _raw_args: bool, cmd: &[OsString]) -> ! {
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
    let pgid = child.id() as libc::pid_t;
    let original_parent = unsafe { libc::getppid() };
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                kill_group(pgid);
                exit(status.code().unwrap_or(1))
            }
            Ok(None) => {}
            Err(_) => {
                kill_group(pgid);
                exit(70)
            }
        }
        // We are the parent's direct child, so a re-parented helper means the parent died; this
        // never signals a PID we didn't start.
        // quirk: PLATFORM-002
        let parent_gone = match parent_pid {
            Some(_) => (unsafe { libc::getppid() }) != original_parent,
            None => false,
        };
        if parent_gone {
            kill_group(pgid);
            let _ = child.wait();
            exit(75)
        }
        sleep(Duration::from_millis(100));
    }
}

fn kill_group(pgid: libc::pid_t) {
    unsafe {
        libc::kill(-pgid, libc::SIGKILL);
    }
}

/// The engine trampoline: a new session (no controlling terminal, own process group), null stdio.
pub fn detach_and_exit(cmd: &[OsString]) -> ! {
    let mut c = Command::new(&cmd[0]);
    c.args(&cmd[1..])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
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
