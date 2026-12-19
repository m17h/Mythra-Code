//! Windows: Job Objects, the detach trampoline and the protected DACL. Recipes from 0001 §2.4-2.7.

use std::ffi::{OsStr, OsString};
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio, exit};
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_SUCCESS, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, LocalFree,
    SetHandleInformation, WAIT_OBJECT_0,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    SE_FILE_OBJECT, SetNamedSecurityInfoW,
};
use windows_sys::Win32::Security::{
    ACL, DACL_SECURITY_INFORMATION, GetSecurityDescriptorDacl, GetTokenInformation,
    PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows_sys::Win32::System::Console::{
    GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectExtendedLimitInformation, SetInformationJobObject,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, INFINITE, OpenProcess, OpenProcessToken, PROCESS_SYNCHRONIZE,
    WaitForMultipleObjects,
};

const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const ERROR_ACCESS_DENIED: i32 = 5;

fn die(msg: &str) -> ! {
    eprintln!(
        "mythra-spawn: {msg} (os error {})",
        std::io::Error::last_os_error()
    );
    exit(70)
}

/// Run `cmd` inside a fresh kill-on-close Job Object that only this helper holds a handle to.
///
/// The helper joins the job *before* spawning, so the program and every descendant are born inside
/// it: there is no window in which a child can escape, and no suspended start to get wrong.
/// quirk: PLATFORM-003
/// When the helper exits for any reason (program exit, TerminateProcess from the engine, crash,
/// the parent dying) the handle closes and Windows kills the whole tree, including descendants that
/// still hold the program's stdout open.
/// quirk: PLATFORM-001
pub fn run_contained(parent_pid: Option<u32>, raw_args: bool, cmd: &[OsString]) -> ! {
    unsafe {
        // Open the parent now, while it's certainly alive (it is waiting on us), so a recycled PID
        // can never be mistaken for it later.
        // quirk: PLATFORM-002
        let parent: HANDLE = match parent_pid {
            Some(pid) => {
                let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
                if h.is_null() {
                    die("OpenProcess(parent)")
                }
                h
            }
            None => null_mut(),
        };
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            die("CreateJobObjectW")
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        // No JOB_OBJECT_LIMIT_BREAKAWAY_OK: a provider grandchild can't escape the job.
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
        let size = size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            size,
        );
        if ok == 0 {
            die("SetInformationJobObject")
        }
        // Nested jobs work on Windows 8+, so this succeeds even when the engine is in a job. If it
        // fails we refuse to run uncontained.
        if AssignProcessToJobObject(job, GetCurrentProcess()) == 0 {
            die("AssignProcessToJobObject(self)")
        }

        let mut child = match command(raw_args, cmd).spawn() {
            Ok(c) => c,
            Err(e) => {
                eprintln!("mythra-spawn: spawn {:?}: {e}", cmd[0]);
                exit(71)
            }
        };
        let mut handles: Vec<HANDLE> = vec![child.as_raw_handle() as HANDLE];
        if !parent.is_null() {
            handles.push(parent)
        }
        let r = WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, INFINITE);
        if r == WAIT_OBJECT_0 {
            let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(1);
            exit(code) // exiting closes the job, which also reaps what the program left behind
        }
        exit(75) // the parent (the engine) died: exiting closes the job and kills the tree
    }
}

/// The program with its arguments. With `raw_args` each argument is appended to lpCommandLine
/// as-is (one space before each), so `cmd.exe /d /s /c "<line>"` reaches cmd's own parser exactly as
/// the user typed it; the usual MSVC quoting would turn the outer quotes into `\"`, which cmd keeps.
/// quirk: PLATFORM-008
fn command(raw_args: bool, cmd: &[OsString]) -> Command {
    let mut c = Command::new(&cmd[0]);
    if raw_args {
        for a in &cmd[1..] {
            c.raw_arg(a);
        }
    } else {
        c.args(&cmd[1..]);
    }
    c
}

/// The engine trampoline (0001 §2.4).
///
/// `CREATE_NO_WINDOW`, never `DETACHED_PROCESS`: the engine gets a hidden console that every
/// console grandchild inherits, so nothing can flash even when a library forgets `windowsHide`.
/// quirk: PLATFORM-004
pub fn detach_and_exit(cmd: &[OsString]) -> ! {
    // Rust's Command passes bInheritHandles=TRUE, so every inheritable handle leaks into the child,
    // including our stdout pipe from the shell: the engine would hold it open and the shell's read
    // would never see EOF.
    clear_std_handle_inheritance();
    let mk = |flags: u32| {
        let mut c = Command::new(&cmd[0]);
        c.args(&cmd[1..])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(flags);
        c
    };
    let base = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
    // A launcher job that forbids breakaway answers ERROR_ACCESS_DENIED; the engine then stays in
    // that job, and the shell logs it.
    let r = match mk(base | CREATE_BREAKAWAY_FROM_JOB).spawn() {
        Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED) => {
            mk(base).spawn().map(|c| (c.id(), "no-breakaway"))
        }
        r => r.map(|c| (c.id(), "breakaway")),
    };
    match r {
        Ok((pid, how)) => {
            println!("{pid} {how}");
            exit(0)
        }
        Err(e) => {
            eprintln!("mythra-spawn: detach spawn failed: {e}");
            exit(71)
        }
    }
}

/// Make our std handles non-inheritable (0001 §2.4, "clear handle inheritance").
pub fn clear_std_handle_inheritance() {
    unsafe {
        for id in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            let h = GetStdHandle(id);
            if !h.is_null() && h != INVALID_HANDLE_VALUE {
                SetHandleInformation(h, HANDLE_FLAG_INHERIT, 0);
            }
        }
    }
}

/// Protected DACL `D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;<user SID>)` on `dir` (0001 §2.7). Inheritance
/// from the parent is cut, so an inherited `CodexSandboxUsers` ACE goes away, and existing files
/// below get the new inheritable entries.
pub fn secure_dir(dir: &OsStr) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("create: {e}"))?;
    let sid = current_user_sid()?;
    let sddl = wide(OsStr::new(&format!(
        "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;{sid})"
    )));
    let path = wide(dir);
    unsafe {
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut sd,
            null_mut(),
        ) == 0
        {
            return Err(format!("SDDL: {}", std::io::Error::last_os_error()));
        }
        let (mut present, mut defaulted) = (0, 0);
        let mut dacl: *mut ACL = null_mut();
        let got = GetSecurityDescriptorDacl(sd, &mut present, &mut dacl, &mut defaulted);
        let r = if got == 0 || present == 0 {
            Err(format!("no DACL: {}", std::io::Error::last_os_error()))
        } else {
            let code = SetNamedSecurityInfoW(
                path.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                dacl,
                null(),
            );
            if code == ERROR_SUCCESS {
                Ok(())
            } else {
                Err(format!(
                    "SetNamedSecurityInfoW: {}",
                    std::io::Error::from_raw_os_error(code as i32)
                ))
            }
        };
        LocalFree(sd as _);
        r
    }
}

fn current_user_sid() -> Result<String, String> {
    unsafe {
        let mut token: HANDLE = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(format!(
                "OpenProcessToken: {}",
                std::io::Error::last_os_error()
            ));
        }
        // TOKEN_USER plus the SID it points into; 256 bytes is ample, u64s keep it aligned.
        let mut buf = [0u64; 32];
        let mut len = 0u32;
        let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), 256, &mut len);
        CloseHandle(token);
        if ok == 0 {
            return Err(format!(
                "GetTokenInformation: {}",
                std::io::Error::last_os_error()
            ));
        }
        let user = &*(buf.as_ptr() as *const TOKEN_USER);
        let mut text: *mut u16 = null_mut();
        if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 {
            return Err(format!(
                "ConvertSidToStringSidW: {}",
                std::io::Error::last_os_error()
            ));
        }
        let mut n = 0;
        while *text.add(n) != 0 {
            n += 1;
        }
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, n));
        LocalFree(text as _);
        Ok(sid)
    }
}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}
