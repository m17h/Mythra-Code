//! macOS has no Job Object, so the helper keeps the list of the program's descendants itself. The
//! kernel says when one of them forks (kqueue, `NOTE_FORK`), and the helper then looks at its children.
//! Nothing is polled.
//!
//! What it can't see: a process that forks and exits before the helper has looked, whose child also
//! starts a session of its own. That is a program making itself a daemon on purpose.
// quirk: PLATFORM-099

use std::io;
use std::mem::{size_of, zeroed};
use std::ptr::{null, null_mut};

use libc::{c_int, pid_t};

/// The signals that ask this helper to end. SIGKILL can't be heard: then the tree stays.
const END: [c_int; 3] = [libc::SIGTERM, libc::SIGINT, libc::SIGHUP];

pub enum Event {
    /// This process has started another one.
    Forked(pid_t),
    ProgramMayHaveExited,
    ParentGone,
    AskedToEnd(c_int),
}

pub struct Watch {
    queue: c_int,
    parent: Option<pid_t>,
}

extern "C" fn heard(_signal: c_int) {}

impl Watch {
    pub fn new(parent: Option<pid_t>) -> io::Result<Watch> {
        // SAFETY: plain calls; `heard` does nothing. A handler, not SIG_IGN, which the program would
        // inherit; a handler goes back to the default when it starts.
        let queue = unsafe {
            for signal in END {
                libc::signal(signal, heard as *const () as libc::sighandler_t);
            }
            libc::kqueue()
        };
        if queue < 0 {
            return Err(io::Error::last_os_error());
        }
        // Not for the program: a pipe's reader must see its end when the helper has gone.
        // SAFETY: our own descriptor.
        unsafe { libc::fcntl(queue, libc::F_SETFD, libc::FD_CLOEXEC) };
        let watch = Watch { queue, parent };
        for signal in END {
            watch.add(signal, libc::EVFILT_SIGNAL, 0)?;
        }
        if let Some(pid) = parent {
            // Gone already: `next` finds that out by itself.
            let _ = watch.add(pid, libc::EVFILT_PROC, libc::NOTE_EXIT);
        }
        Ok(watch)
    }

    fn add(&self, ident: c_int, filter: i16, notes: u32) -> io::Result<()> {
        // SAFETY: one initialized change, no events asked for.
        let done = unsafe {
            let mut change: libc::kevent = zeroed();
            change.ident = ident as libc::uintptr_t;
            change.filter = filter;
            change.flags = libc::EV_ADD | libc::EV_CLEAR;
            change.fflags = notes;
            libc::kevent(self.queue, &change, 1, null_mut(), 0, null())
        };
        if done < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    /// Waits for the next thing to look at.
    pub fn next(&self) -> Event {
        loop {
            if self.parent_gone() {
                return Event::ParentGone;
            }
            // SAFETY: room for the one event asked for.
            let (n, event) = unsafe {
                let mut event: libc::kevent = zeroed();
                let n = libc::kevent(self.queue, null(), 0, &mut event, 1, null());
                (n, event)
            };
            if n != 1 {
                continue; // a signal interrupted the wait; it's in the queue
            }
            let id = event.ident as c_int;
            if event.filter == libc::EVFILT_SIGNAL {
                return Event::AskedToEnd(id);
            }
            if Some(id) == self.parent {
                return Event::ParentGone;
            }
            if event.fflags & libc::NOTE_FORK != 0 {
                return Event::Forked(id);
            }
            return Event::ProgramMayHaveExited;
        }
    }

    /// We're the parent's direct child, so another parent now means it's gone, whoever has its PID.
    // quirk: PLATFORM-002
    fn parent_gone(&self) -> bool {
        // SAFETY: takes nothing.
        self.parent
            .is_some_and(|pid| (unsafe { libc::getppid() }) != pid)
    }
}

/// A process, by its PID and when it started: a PID used again is another process.
#[derive(Clone, Copy, PartialEq)]
struct Process {
    pid: pid_t,
    started: (u64, u64),
}

/// How `pid` is now; `None` once it's gone. The second value is whether it has exited (a zombie).
fn look(pid: pid_t) -> Option<(Process, bool)> {
    let size = size_of::<libc::proc_bsdinfo>() as c_int;
    // SAFETY: a buffer of the size given, read only when the kernel filled all of it.
    let info = unsafe {
        let mut info: libc::proc_bsdinfo = zeroed();
        let buffer = (&raw mut info).cast();
        // With 1, a zombie is found too.
        if libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 1, buffer, size) != size {
            return None;
        }
        info
    };
    let started = (info.pbi_start_tvsec, info.pbi_start_tvusec);
    Some((Process { pid, started }, info.pbi_status == libc::SZOMB))
}

fn children(pid: pid_t) -> Vec<pid_t> {
    let mut pids: Vec<pid_t> = vec![0; 64];
    loop {
        let bytes = (pids.len() * size_of::<pid_t>()) as c_int;
        // SAFETY: a buffer of the size given.
        let n = unsafe { libc::proc_listchildpids(pid, pids.as_mut_ptr().cast(), bytes) };
        let n = n.max(0) as usize;
        if n < pids.len() {
            pids.truncate(n);
            return pids;
        }
        pids = vec![0; pids.len() * 2];
    }
}

pub struct Tree<'a> {
    watch: &'a Watch,
    /// Our own child, which `run_contained` hasn't reaped yet.
    program: pid_t,
    below: Vec<Process>,
}

impl<'a> Tree<'a> {
    pub fn new(watch: &'a Watch, program: pid_t) -> Tree<'a> {
        let mut tree = Tree {
            watch,
            program,
            below: Vec::new(),
        };
        let _ = watch.add(
            program,
            libc::EVFILT_PROC,
            libc::NOTE_FORK | libc::NOTE_EXIT,
        );
        // What it started before anyone listened.
        tree.look_below(program);
        tree
    }

    /// Adds what `pid` has started, and what that has started, to the tree.
    pub fn look_below(&mut self, pid: pid_t) {
        for child in children(pid) {
            let Some((process, false)) = look(child) else {
                continue;
            };
            if self.below.contains(&process) {
                continue;
            }
            // Listen first, then look: whatever it starts is seen by one of the two.
            let _ = self.watch.add(child, libc::EVFILT_PROC, libc::NOTE_FORK);
            self.below.push(process);
            self.look_below(child);
        }
        // An agent starts thousands of commands in a day.
        if self.below.len() > 256 {
            self.below.retain(|p| alive(*p));
        }
    }

    pub fn program_exited(&self) -> bool {
        look(self.program).is_none_or(|(_, exited)| exited)
    }

    /// SIGKILL for the program, its group and all that's below it. Stopped first, so that nothing
    /// starts anything while the list is made.
    pub fn kill(&mut self) {
        // SAFETY: the program is ours and not reaped, so the PID and the group are its own.
        unsafe { libc::kill(-self.program, libc::SIGSTOP) };
        for known in self.below.clone() {
            self.look_below(known.pid);
        }
        self.look_below(self.program);
        for process in self.below.drain(..).filter(|p| alive(*p)) {
            // SAFETY: the same process as when it was found below ours, looked at just now.
            unsafe { libc::kill(process.pid, libc::SIGKILL) };
        }
        // SAFETY: as above.
        unsafe {
            libc::kill(-self.program, libc::SIGKILL);
            libc::kill(self.program, libc::SIGKILL);
        }
    }
}

// quirk: PLATFORM-002
fn alive(process: Process) -> bool {
    look(process.pid) == Some((process, false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    /// Claude Code runs each command this way: in a session, so a group, of its own.
    #[test]
    fn ends_a_process_that_left_the_group_and_whose_parent_is_gone() {
        let watch = Watch::new(None).unwrap();
        // The shell in the middle ends at once, so the one that sleeps belongs to launchd by then.
        let script = "import os,sys,time\n\
            if os.fork() == 0:\n  os.setsid()\n  \
            if os.fork() == 0:\n    print(os.getpid(), flush=True); time.sleep(600)\n  \
            time.sleep(0.3); os._exit(0)\n\
            time.sleep(600)";
        let mut program = Command::new("/usr/bin/python3")
            .args(["-c", script])
            .process_group(0)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut tree = Tree::new(&watch, program.id() as pid_t);
        let mut line = String::new();
        BufReader::new(program.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let far: pid_t = line.trim().parse().unwrap();
        while !tree.below.iter().any(|p| p.pid == far) {
            if let Event::Forked(pid) = watch.next() {
                tree.look_below(pid);
            }
        }
        let far = look(far).unwrap().0;
        tree.kill();
        program.wait().unwrap();
        while alive(far) {
            std::thread::yield_now();
        }
    }
}
