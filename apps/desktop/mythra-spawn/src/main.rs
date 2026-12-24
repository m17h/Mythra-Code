//! mythra-spawn: the one place Mythra starts long-lived processes (PLAN.md section 2, 0001 §2.4-2.7).
//!
//!   mythra-spawn --detach -- <program> [args...]
//!       Trampoline for the ENGINE. Starts <program> with a hidden console, its own process group
//!       and (when allowed) outside any job, prints "<pid> breakaway|no-breakaway" and exits at
//!       once, so "End process tree" on the shell can't reach the engine.
//!   mythra-spawn [run] [--parent-pid <pid>] [--raw-args] -- <program> [args...]
//!       For PROVIDERS. Runs <program> and every descendant in a kill-on-close Job Object (on macOS
//!       the helper follows them itself, tree.rs). The tree dies when <program> exits, when this
//!       helper is killed (on macOS: with anything but SIGKILL), or when the parent PID dies.
//!       stdio is inherited.
//!       --raw-args (Windows only): [args...] go into the child's command line exactly as given,
//!       joined by single spaces and never re-quoted, for `cmd.exe /d /s /c "<line>"`. Elsewhere
//!       it is a usage error (exit 64): POSIX has no command line to keep verbatim, and exec runs
//!       shell lines there as `$SHELL -lc <line>`, plain argv.
//!   mythra-spawn --secure-dir <path>
//!       Gives <path> a protected DACL: SYSTEM and the current user only (mode 0700 elsewhere).
//!
//! Exit codes: 64 usage, 70 OS call failed, 71 spawn failed, 75 parent died; otherwise the child's.
//! Nothing is ever killed by image name or by a PID this helper didn't start.

#[cfg(unix)]
mod tree;
#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;
#[cfg(unix)]
use unix as os;
#[cfg(windows)]
use windows as os;

use std::ffi::OsString;
use std::process::exit;

const USAGE: &str = "usage: mythra-spawn --detach -- program [args...]\n       \
    mythra-spawn [run] [--parent-pid PID] [--raw-args] -- program [args...]\n       \
    mythra-spawn --secure-dir PATH";

#[derive(Debug, PartialEq)]
enum Mode {
    Detach(Vec<OsString>),
    Run {
        parent_pid: Option<u32>,
        /// Pass the program's arguments to the OS verbatim (Windows), see `--raw-args`.
        raw_args: bool,
        cmd: Vec<OsString>,
    },
    SecureDir(OsString),
}

fn parse(args: impl IntoIterator<Item = OsString>) -> Result<Mode, String> {
    let mut it = args.into_iter();
    let mut detach = false;
    let mut parent_pid = None;
    let mut raw_args = false;
    let mut cmd = Vec::new();
    while let Some(a) = it.next() {
        match a.to_str() {
            Some("run") if !detach && parent_pid.is_none() && !raw_args => {}
            Some("--detach") => detach = true,
            Some("--raw-args") => raw_args = true,
            Some("--parent-pid") => {
                let v = it.next().and_then(|v| v.to_str()?.parse().ok());
                parent_pid = Some(v.ok_or("--parent-pid needs a number")?);
            }
            Some("--secure-dir") => {
                let dir = it.next().ok_or("--secure-dir needs a path")?;
                return if it.next().is_none() {
                    Ok(Mode::SecureDir(dir))
                } else {
                    Err("too many arguments".into())
                };
            }
            Some("--") => {
                cmd.extend(it.by_ref());
                break;
            }
            _ => return Err(format!("unexpected argument {a:?}")),
        }
    }
    if cmd.is_empty() {
        return Err("no program given".into());
    }
    if detach && parent_pid.is_some() {
        return Err("--detach and --parent-pid don't combine".into());
    }
    if detach && raw_args {
        return Err("--detach and --raw-args don't combine".into());
    }
    if raw_args && !cfg!(windows) {
        return Err("--raw-args is Windows-only; pass the program's argv instead".into());
    }
    Ok(if detach {
        Mode::Detach(cmd)
    } else {
        Mode::Run {
            parent_pid,
            raw_args,
            cmd,
        }
    })
}

fn main() {
    let mode = match parse(std::env::args_os().skip(1)) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("mythra-spawn: {e}\n{USAGE}");
            exit(64)
        }
    };
    match mode {
        Mode::Detach(cmd) => os::detach_and_exit(&cmd),
        Mode::Run {
            parent_pid,
            raw_args,
            cmd,
        } => os::run_contained(parent_pid, raw_args, &cmd),
        Mode::SecureDir(dir) => match os::secure_dir(&dir) {
            Ok(()) => exit(0),
            Err(e) => {
                eprintln!("mythra-spawn: --secure-dir {dir:?}: {e}");
                exit(70)
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(args: &[&str]) -> Result<Mode, String> {
        parse(args.iter().map(OsString::from))
    }

    #[test]
    fn parses_each_mode() {
        assert_eq!(
            p(&["--detach", "--", "node", "e.mjs"]),
            Ok(Mode::Detach(vec!["node".into(), "e.mjs".into()]))
        );
        assert_eq!(
            p(&["run", "--parent-pid", "42", "--", "claude", "--x"]),
            Ok(Mode::Run {
                parent_pid: Some(42),
                raw_args: false,
                cmd: vec!["claude".into(), "--x".into()]
            })
        );
        assert_eq!(
            p(&["--", "codex"]),
            Ok(Mode::Run {
                parent_pid: None,
                raw_args: false,
                cmd: vec!["codex".into()]
            })
        );
        assert_eq!(
            p(&["--secure-dir", "C:\\x"]),
            Ok(Mode::SecureDir("C:\\x".into()))
        );
        // Arguments after "--" belong to the program, even ones that look like ours.
        assert_eq!(
            p(&["--", "a", "--detach"]),
            Ok(Mode::Run {
                parent_pid: None,
                raw_args: false,
                cmd: vec!["a".into(), "--detach".into()]
            })
        );
    }

    #[test]
    fn rejects_bad_usage() {
        assert!(p(&[]).is_err());
        assert!(p(&["--detach"]).is_err());
        assert!(p(&["--parent-pid", "x", "--", "a"]).is_err());
        assert!(p(&["--detach", "--parent-pid", "1", "--", "a"]).is_err());
        assert!(p(&["--bogus", "--", "a"]).is_err());
        assert!(p(&["--detach", "--raw-args", "--", "a"]).is_err());
    }

    /// The exact shape packages/exec's job spawner sends for a user-typed cmd.exe line.
    #[test]
    fn parses_raw_args_from_exec() {
        let r = p(&[
            "run",
            "--parent-pid",
            "7",
            "--raw-args",
            "--",
            "cmd.exe",
            "/d",
            "/s",
            "/c",
            "\"a && b\"",
        ]);
        if cfg!(windows) {
            assert_eq!(
                r,
                Ok(Mode::Run {
                    parent_pid: Some(7),
                    raw_args: true,
                    cmd: vec![
                        "cmd.exe".into(),
                        "/d".into(),
                        "/s".into(),
                        "/c".into(),
                        "\"a && b\"".into()
                    ]
                })
            );
        } else {
            assert!(r.is_err());
        }
    }
}
