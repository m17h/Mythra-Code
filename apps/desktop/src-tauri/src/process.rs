//! The shell's only platform-specific code: verifying an engine PID, and spawn hygiene.
//! No process is ever killed from here (I-E6).

/// Milliseconds of slack between the OS creation time and the engine's `processStartedAt`.
const START_SLACK_MS: i64 = 5_000;

/// The process ended, and the system doesn't say how.
pub const EXIT_UNKNOWN: i64 = -1;

/// Parse `YYYY-MM-DDTHH:MM:SS(.mmm)Z` into Unix milliseconds.
pub fn parse_iso_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[10] != b'T' || !s.ends_with('Z') {
        return None;
    }
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let (hh, mm, ss) = (n(11..13)?, n(14..16)?, n(17..19)?);
    let ms = if b[19] == b'.' {
        n(20..23).unwrap_or(0)
    } else {
        0
    };
    // Days from civil (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 24 + hh) * 60 + mm) * 60_000 + ss * 1000 + ms)
}

fn same_path(a: &str, b: &str) -> bool {
    let norm = |p: &str| {
        p.trim_start_matches(r"\\?\")
            .replace('/', "\\")
            .to_lowercase()
    };
    norm(a) == norm(b)
}

#[cfg(windows)]
mod imp {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::{
        CloseHandle, FILETIME, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE,
        SetHandleInformation, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::System::Console::{
        GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_SYNCHRONIZE, QueryFullProcessImageNameW, WaitForSingleObject,
    };

    pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    /// A handle to a process, opened by PID right after we learned it, so the PID can't be reused
    /// under us while we hold it.
    pub struct Owned(HANDLE);
    unsafe impl Send for Owned {}

    impl Owned {
        pub fn open(pid: u32) -> Option<Owned> {
            let access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE;
            let h = unsafe { OpenProcess(access, 0, pid) };
            if h.is_null() { None } else { Some(Owned(h)) }
        }
        fn alive(&self) -> bool {
            unsafe { WaitForSingleObject(self.0, 0) == WAIT_TIMEOUT }
        }
        /// None while it runs.
        pub fn exit_code(&self) -> Option<i64> {
            if self.alive() {
                return None;
            }
            let mut code = 0u32;
            let ok = unsafe { GetExitCodeProcess(self.0, &mut code) };
            Some(if ok == 0 {
                super::EXIT_UNKNOWN
            } else {
                code as i64
            })
        }
        pub(crate) fn created_ms(&self) -> Option<i64> {
            let z = FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            };
            let (mut c, mut e, mut k, mut u) = (z, z, z, z);
            if unsafe { GetProcessTimes(self.0, &mut c, &mut e, &mut k, &mut u) } == 0 {
                return None;
            }
            let t = ((c.dwHighDateTime as i64) << 32) | c.dwLowDateTime as i64;
            Some((t - 116_444_736_000_000_000) / 10_000)
        }
        fn image(&self) -> Option<String> {
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = unsafe { QueryFullProcessImageNameW(self.0, 0, buf.as_mut_ptr(), &mut len) };
            if ok == 0 {
                return None;
            }
            let s = std::ffi::OsString::from_wide(&buf[..len as usize]);
            Some(s.to_string_lossy().into_owned())
        }
    }

    impl Drop for Owned {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    /// The PID is alive, was created when `engine.json` says, and runs the image it names.
    /// quirk: PLATFORM-002
    pub fn is_same_process(pid: u32, started_ms: i64, exe_path: &str) -> bool {
        let Some(p) = Owned::open(pid) else {
            return false;
        };
        p.alive()
            && p.created_ms()
                .is_some_and(|c| (c - started_ms).abs() <= super::START_SLACK_MS)
            && p.image().is_some_and(|i| super::same_path(&i, exe_path))
    }

    /// Rust's Command passes bInheritHandles=TRUE, so our own std handles (a pipe from whoever
    /// launched us) would leak into the trampoline and the engine (0001 §2.4).
    pub fn prepare_for_spawn() {
        unsafe {
            for id in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
                let h = GetStdHandle(id);
                if !h.is_null() && h != INVALID_HANDLE_VALUE {
                    SetHandleInformation(h, HANDLE_FLAG_INHERIT, 0);
                }
            }
        }
    }
}

#[cfg(unix)]
mod imp {
    use std::mem::{size_of, zeroed};

    /// A process, known by its PID and when it started: a reused PID has a later start.
    pub struct Owned {
        pid: u32,
        created_ms: i64,
    }

    impl Owned {
        pub fn open(pid: u32) -> Option<Owned> {
            created_ms(pid).map(|created_ms| Owned { pid, created_ms })
        }
        /// None while it runs. macOS tells only a parent the code, and the engine isn't our child.
        pub fn exit_code(&self) -> Option<i64> {
            let runs = created_ms(self.pid) == Some(self.created_ms);
            if runs {
                None
            } else {
                Some(super::EXIT_UNKNOWN)
            }
        }
        #[cfg(test)]
        pub(crate) fn created_ms(&self) -> Option<i64> {
            Some(self.created_ms)
        }
    }

    /// None when it's gone, or is waiting for its parent to notice that it ended.
    fn created_ms(pid: u32) -> Option<i64> {
        // SAFETY: the kernel fills at most `size` bytes of a plain struct we own.
        let info = unsafe {
            let mut info: libc::proc_bsdinfo = zeroed();
            let size = size_of::<libc::proc_bsdinfo>() as libc::c_int;
            let into = (&raw mut info).cast();
            let got = libc::proc_pidinfo(pid as _, libc::PROC_PIDTBSDINFO, 0, into, size);
            if got != size || info.pbi_status == libc::SZOMB {
                return None;
            }
            info
        };
        Some(info.pbi_start_tvsec as i64 * 1000 + info.pbi_start_tvusec as i64 / 1000)
    }

    fn image(pid: u32) -> Option<String> {
        let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        // SAFETY: the kernel writes at most the size it's given.
        let len =
            unsafe { libc::proc_pidpath(pid as _, buf.as_mut_ptr().cast(), buf.len() as u32) };
        let len = usize::try_from(len).ok().filter(|n| *n > 0)?;
        String::from_utf8(buf[..len].to_vec()).ok()
    }

    /// The PID is alive, was created when `engine.json` says, and runs the image it names.
    /// quirk: PLATFORM-002
    pub fn is_same_process(pid: u32, started_ms: i64, exe_path: &str) -> bool {
        // The kernel's path has no links in it (/tmp is one to /private/tmp).
        let real = std::fs::canonicalize(exe_path);
        let real = real.map_or_else(|_| exe_path.into(), |p| p.to_string_lossy().into_owned());
        created_ms(pid).is_some_and(|c| (c - started_ms).abs() <= super::START_SLACK_MS)
            && image(pid).is_some_and(|i| super::same_path(&i, &real))
    }

    /// Rust opens every descriptor of its own close-on-exec, so nothing leaks.
    pub fn prepare_for_spawn() {}
}

pub use imp::*;

/// `engine.json`'s PID, checked before any connection: a dead loopback port takes about 2 s to
/// refuse on Windows, and a reused PID must never be mistaken for the engine.
pub fn engine_alive(pid: u32, started_at: &str, exe_path: &str) -> bool {
    match parse_iso_ms(started_at) {
        Some(ms) => is_same_process(pid, ms, exe_path),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_engine_timestamps() {
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_iso_ms("2000-02-29T12:00:00Z"), Some(951_825_600_000));
        assert_eq!(
            parse_iso_ms("2026-12-19T20:56:21.539Z"),
            Some(1_797_713_781_539)
        );
        assert_eq!(parse_iso_ms("yesterday"), None);
    }

    #[test]
    fn compares_exe_paths_like_windows_does() {
        assert!(same_path(
            r"\\?\C:\Users\A\mythra-node.exe",
            r"c:\users\a\MYTHRA-NODE.exe"
        ));
        assert!(!same_path(r"C:\a\node.exe", r"C:\b\node.exe"));
    }

    #[test]
    fn verifies_a_pid_by_start_time_and_image() {
        let me = std::process::id();
        let exe = std::env::current_exe()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let created = Owned::open(me).unwrap().created_ms().unwrap();
        assert!(is_same_process(me, created, &exe));
        assert!(
            !is_same_process(me, created - 60_000, &exe),
            "a reused PID starts later"
        );
        let other = if cfg!(windows) {
            r"C:\Windows\notepad.exe"
        } else {
            "/bin/sh"
        };
        assert!(!is_same_process(me, created, other));
    }
}
