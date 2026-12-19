# 0001 · Engine stack go/no-go

- **Decided by:** the M0.8/M0.10 spike agent, 2026-12-19, on Morgan's PC (Windows 11 Home 10.0.26300,
  x64). Mac (M0.9) is not covered here.
- **Question:** can the engine be TypeScript on a pinned Node 24 binary, shipped as a Tauri 2 sidecar,
  robust enough on Windows? If not, PLAN.md section 2 switches the engine to Rust.
- **Verdict: GO.** Keep the TypeScript engine on pinned Node 24 LTS, shipped as a Tauri 2 `externalBin`.
  Every item passed on an installed (NSIS) build. Two of them only pass with the recipes below, which
  the first draft of the spike didn't have: the `--detach` trampoline, and clearing handle inheritance.
  Use **`node:sqlite`**, behind a dedicated DB worker.
- **What it rules out:** a Rust engine for 2.0; `DETACHED_PROCESS` for the engine; starting the engine
  through `tauri-plugin-shell` (it tracks children and kills them on exit, see the review);
  `better-sqlite3` as the default; killing anything by image name.

Spike code was throwaway and has been deleted. The parts worth keeping are pasted below.

## 1. Measured numbers

All timings are from the installed build (`%LOCALAPPDATA%\Mythra Spike\`), launched the way a user
launches it, unless noted otherwise.

| What | Result |
| --- | --- |
| Node binary | v24.24.0 LTS "Krypton" (2026-12-07), `win-x64/node.exe`, 91,081,032 bytes. SHA-256 `48d18928…cefcb38e` matches `SHASUMS256.txt`. `SHASUMS256.txt.sig` verifies with gpgv against `nodejs/release-keys` (signer key `5BE8A3F6…B168D356`). Authenticode: Valid, OpenJS Foundation, still valid after NSIS install. |
| Engine bundle (esbuild 0.28.2, 0.2 s) | `engine.mjs` 8 KB, plus a lazy 1.43 MB chunk for the Agent SDK, which imports in 85 ms on first use. |
| Installer / installed size | NSIS installer 25.4 MiB. Installed: 97 MB (node 91 MB, shell 6.1 MB, `mythra-spawn` 0.2 MB, engine JS 1.5 MB, `better_sqlite3.node` 2 MB). |
| **Engine ready** (process start to listening, with `engine.json` written) | **38–46 ms** (`performance.now()` at ready, 8 runs) |
| **Cold start seen by the shell** (spawn to `/health` OK) | **59–105 ms** warm (9 runs). **About 300 ms on the first launch after an install or update**: `CreateProcess` alone took 211–246 ms, most likely an antivirus scan of the new 91 MB image. Target was under 1 s: **met**. |
| Attach to a live engine | 2 ms (lock + read `engine.json` + authenticated `/health`) |
| 4 shells launched at the same instant | 1 spawn + 3 attaches, one engine, 3 rounds out of 3. Lock waits 40–72 ms. |
| Engine survives | window close ✔, `taskkill /F` on the shell ✔, `taskkill /T /F` on the shell ✔ (**only with the trampoline**; without it the engine dies) |
| Console flashes (WinEvent hook on every top-level window shown) | None with the recipe. Negative control: a `DETACHED_PROCESS` engine that spawns `cmd` without `windowsHide` pops a **Windows Terminal** window. |
| Memory at idle (fresh, 10 s) | Working set 44.9 MB, private 25.8 MB, 12 threads, 231 handles, heap used 7.5 MB, plus one hidden `conhost.exe`. After loading the SDK and running the Claude and Codex probes: 59.3 MB / 43.1 MB. |
| Job Object kill | Killing the helper, **or** killing the engine, took down helper, child, two grandchildren and a great-grandchild started with `detached: true`. All 5 were dead at the first check (≤ 0.3 s). |
| SQLite, 200k-row insert in one transaction (worker, WAL, `synchronous=NORMAL`) | `node:sqlite`: **440–462 ms** (~440k rows/s). better-sqlite3 13.2.0: 660–664 ms (~300k rows/s). Both use SQLite 3.54.1. |
| SQLite, 1000 single-row write transactions | `node:sqlite` 30–31 ms, better-sqlite3 32–36 ms |
| Main event loop during the 200k import | Max delay 16.5–18.7 ms, which is the Windows 15.6 ms timer granularity: the worker never blocked the main thread. |
| Claude Agent SDK 0.3.353 → `claude` 2.1.346 (installed), via `mythra-spawn` | `initializationResult()` in 450–541 ms. One Haiku prompt ("Reply with exactly: OK"): 2.0 s end to end, result `OK`, `total_cost_usd` 0.0075 (subscription, so not billed), **36.6k cache-creation tokens** even with `settingSources: []`. |
| `codex app-server` (codex-cli 0.177.1), via `mythra-spawn` | `initialize` 161 ms; initialize + `account/read` + `model/list` 746 ms. Exits 0 on stdin EOF. |

Recorded init info (personal fields redacted):

- **Claude:** `accountInfo()` gives `subscriptionType: "Claude Ultra"`, `apiProvider: "firstParty"`, plus
  email and organization. The `system/init` message gives `apiKeySource: "none"`, which means OAuth
  subscription with no overriding key; this is the check PLAN.md wants before sending user content.
  `model: claude-haiku-5-5`, `permissionMode: default`, 31 tools.
  - `supportedModels()` returned 13 entries: `default`, `opus` (Opus 5.5), `fable` (Fable 5.2),
    `sonnet` (Sonnet 5.5), `haiku` (Haiku 5.5), then pinned IDs back to `claude-opus-4-6`.
  - `initializationResult()` keys: commands, agents, output_style, available_output_styles, models,
    account, pid, claude_code_version, current_permission_mode, fast_mode_state, session_state,
    capabilities, work_in_flight, remote_control_*, plus a few hook flags.
- **Codex:** `initialize` returns `userAgent`, `codexHome` (`C:\Users\<user>\.codex`), `platformFamily`
  and `platformOs`.
  - `account/read` returns `{account: {type: "chatgpt", planType: "prolite", email}, requiresOpenaiAuth:
    true, workspaceRouting}`.
  - `model/list` returns 9 models, default `gpt-6.3-astra`. Each entry has `id, model, displayName,
    hidden, isDefault, supportedReasoningEfforts, defaultReasoningEffort, inputModalities,
    serviceTiers, …`.
  - Unprompted notifications after `initialized`: `remoteControl/status/changed`, `skills/changed`,
    `account/updated`.

## 2. Recipes the real build should copy

### 2.1 Fetching and verifying Node

Pin an exact version (not "24") in one place. A script in `scripts/` downloads into a fresh empty
directory and refuses to continue unless all three checks pass:

```bash
V=v24.24.0
curl -sSfO https://nodejs.org/dist/$V/win-x64/node.exe
curl -sSfO https://nodejs.org/dist/$V/SHASUMS256.txt
curl -sSfO https://nodejs.org/dist/$V/SHASUMS256.txt.sig
curl -sSfL -o pubring.kbx https://github.com/nodejs/release-keys/raw/HEAD/gpg/pubring.kbx
gpgv --keyring ./pubring.kbx SHASUMS256.txt.sig SHASUMS256.txt          # "Good signature"
grep " win-x64/node.exe$" SHASUMS256.txt | cut -d' ' -f1 > want
sha256sum node.exe | cut -d' ' -f1 | diff - want                         # must match
powershell -c "(Get-AuthenticodeSignature .\node.exe).Status"            # Valid, OpenJS Foundation
cp node.exe apps/desktop/src-tauri/binaries/mythra-node-x86_64-pc-windows-msvc.exe
```

Commit the expected SHA-256 next to the version, so a re-download that differs fails the build.

### 2.2 Tauri sidecar config and layout

```jsonc
// apps/desktop/src-tauri/tauri.conf.json (bundle section)
"bundle": {
  "targets": ["nsis"],
  "externalBin": ["binaries/mythra-node", "binaries/mythra-spawn"],
  "resources": { "engine-dist/": "engine/" }
}
```

- Installed layout (NSIS, per-user):
  - `%LOCALAPPDATA%\<productName>\` holds `<shell>.exe`, `mythra-node.exe`, `mythra-spawn.exe`,
    `uninstall.exe` and `engine\*.mjs`.
  - The target triple is stripped from the sidecars.
  - `tauri build` also copies the sidecars and resources into `target\release\`, so the same lookup
    works in dev.
- Find them from Rust:
  - node: `std::env::current_exe()?.parent()?.join("mythra-node.exe")`
  - script: `app.path().resource_dir()?.join("engine").join("engine.mjs")`
  - `resource_dir()` returns a `\\?\C:\…` verbatim path. Node 24 accepts it for ESM entry points,
    `import.meta.url` and `new Worker()`.
- Don't use `tauri-plugin-shell`'s `Command::sidecar` for the engine.

### 2.3 Bundling the engine (esbuild)

```js
await build({
  entryPoints: { engine: "src/main.ts", "db-worker": "src/db-worker.ts" },
  outdir: "engine-dist", bundle: true, splitting: true, format: "esm", platform: "node", target: "node24",
  outExtension: { ".js": ".mjs" }, minify: true, legalComments: "none",
  // some deps call require() at runtime; give ESM output a real one
  banner: { js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);" },
});
```

- Load the Agent SDK with `await import("@anthropic-ai/claude-agent-sdk")` so it lands in its own
  chunk. That keeps the 1.4 MB off the cold-start path.
- The worker is a separate entry point, loaded with `new Worker(join(dirname(fileURLToPath(import.meta.url)), "db-worker.mjs"))`.
- `npm i @anthropic-ai/claude-agent-sdk` also pulls `@anthropic-ai/claude-agent-sdk-win32-x64` (312 MB,
  a bundled `claude`). The bundle never references it because we pass `pathToClaudeCodeExecutable`.
  Don't ship it, and consider excluding it from installs.

### 2.4 Starting the engine: spawn flags and the trampoline

```
shell ──spawn(CREATE_NO_WINDOW, stdout piped)──▶ mythra-spawn --detach -- mythra-node.exe engine.mjs
                                                   │ CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP
                                                   │   | CREATE_BREAKAWAY_FROM_JOB  (retry without on ERROR_ACCESS_DENIED)
                                                   │ stdio = NUL, std handles made non-inheritable first
                                                   ▼ prints "<pid> breakaway|no-breakaway", exits at once
                                                 engine (parent PID now points at a dead process)
```

- **Use `CREATE_NO_WINDOW`, not `DETACHED_PROCESS`.**
  - The engine gets a hidden console, one `conhost.exe` of a few MB, and every console grandchild
    inherits it. Nothing can flash, even when a library forgets `windowsHide`.
  - Under `DETACHED_PROCESS`, the engine has no console, so each console child gets a new one. On
    Windows 11 that is a visible Windows Terminal window (measured).
  - Combining the two flags isn't an option: Windows ignores `CREATE_NO_WINDOW` alongside
    `DETACHED_PROCESS`.
- **The trampoline is required.**
  - Without it, the engine's parent PID is the shell. Task Manager's "End process tree" or
    `taskkill /T` on the shell kills the engine (measured).
  - The trampoline costs about 20–25 ms.
- **Clear handle inheritance before every `std::process::Command` spawn that must outlive you.**
  - Rust's `Command` passes `bInheritHandles=TRUE`, so *every* inheritable handle leaks into the child.
    That includes std handles the shell inherited from whoever launched it.
  - Measured: launched with a piped stdout, the engine held the launcher's pipe open (8.2 s until
    timeout, versus 0.8 s with the fix).
  - The same bug bit the trampoline: the shell's `output()` never saw EOF.
  - Fix, in both the shell and the trampoline:

    ```rust
    for id in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        let h = GetStdHandle(id);
        if !h.is_null() && h != INVALID_HANDLE_VALUE { SetHandleInformation(h, HANDLE_FLAG_INHERIT, 0); }
    }
    ```
- **Jobs that forbid breakaway.**
  - If the shell was launched inside a kill-on-close job that forbids breakaway (some IDEs, terminals
    and launchers do this), the engine stays in that job and dies with it. Measured with `shellInJob:
    true` and `no-breakaway`.
  - Normal launches (Start menu, Explorer, autostart) weren't in a job.
  - Escape hatch, tested: create the engine through WMI `Win32_Process.Create`. The process becomes a
    child of `WmiPrvSE`, outside the job, and survived the job closing. It took 170 ms from
    PowerShell.
  - It needs an explicit environment block (`Win32_ProcessStartup.EnvironmentVariables`) and
    `ShowWindow=0`. Whether its window stays hidden was **not** verified.
  - Use it only when `IsProcessInJob` is true and breakaway was denied, and log it.

Shell side, condensed from the spike:

```rust
let out = Command::new(exe_dir.join("mythra-spawn.exe"))
    .args(["--detach", "--"]).arg(&node).arg(&script)
    .env("MYTHRA_HOME", &home).current_dir(&home)
    .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
    .creation_flags(CREATE_NO_WINDOW).output()?;          // returns in ~20 ms
let pid: u32 = String::from_utf8_lossy(&out.stdout).split_whitespace().next().unwrap().parse()?;
```

Engine side, for every provider process, so it lands in a Job Object:

```ts
spawn(join(binDir, "mythra-spawn.exe"), ["--parent-pid", String(process.pid), "--", exe, ...args],
      { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
```

### 2.5 `mythra-spawn`, the whole helper (100 lines, tested)

Cargo: `windows-sys = { version = "0.61", features = ["Win32_Foundation", "Win32_Security",
"Win32_System_Console", "Win32_System_JobObjects", "Win32_System_Threading"] }`. Release profile:
`opt-level="z", lto=true, codegen-units=1, panic="abort", strip=true`. That gives 205 KB.

```rust
//! mythra-spawn [--parent-pid <pid>] -- <program> [args...]
//!
//! Puts ITSELF into a fresh Job Object (KILL_ON_JOB_CLOSE) before spawning <program>, so the program
//! and every descendant are born inside the job (no suspended-start race). The helper holds the only
//! job handle: when the helper exits for any reason (normal exit, TerminateProcess, crash, parent
//! death) the handle closes and Windows kills the whole tree. Nothing is ever killed by image name.
//! stdio is inherited, so the engine talks to <program> directly through the helper's pipes.
#![windows_subsystem = "console"]
use std::{env, mem::{size_of, zeroed}, os::windows::io::AsRawHandle, process::{exit, Command}, ptr::null};
use windows_sys::Win32::{
    Foundation::{HANDLE, WAIT_OBJECT_0},
    System::{JobObjects::*, Threading::*},
};

fn die(msg: &str) -> ! {
    eprintln!("mythra-spawn: {msg} (os error {})", std::io::Error::last_os_error());
    exit(70)
}

fn main() {
    let mut it = env::args_os().skip(1);
    let mut parent_pid: Option<u32> = None;
    let mut detach = false;
    let mut cmd: Vec<std::ffi::OsString> = Vec::new();
    while let Some(a) = it.next() {
        match a.to_str() {
            Some("--parent-pid") => parent_pid = it.next().and_then(|v| v.to_str()?.parse().ok()),
            Some("--detach") => detach = true,
            Some("--") => { cmd.extend(it.by_ref()); break; }
            _ => { eprintln!("mythra-spawn: unexpected argument {a:?}"); exit(64) }
        }
    }
    if cmd.is_empty() { eprintln!("usage: mythra-spawn [--parent-pid PID | --detach] -- program [args...]"); exit(64) }
    if detach { detach_and_exit(&cmd) }

    unsafe {
        // Open the parent now, while it is certainly alive (it is waiting on us), so a recycled PID
        // can never be confused with it later.
        let parent: HANDLE = match parent_pid {
            Some(pid) => { let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid); if h.is_null() { die("OpenProcess(parent)") } h }
            None => std::ptr::null_mut(),
        };
        let job = CreateJobObjectW(null(), null());
        if job.is_null() { die("CreateJobObjectW") }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
        if SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info as *const _ as *const _,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32) == 0 { die("SetInformationJobObject") }
        // Nested jobs work on Windows 8+, so this succeeds even if the engine is itself in a job.
        if AssignProcessToJobObject(job, GetCurrentProcess()) == 0 { die("AssignProcessToJobObject(self)") }

        let mut child = match Command::new(&cmd[0]).args(&cmd[1..]).spawn() {
            Ok(c) => c,
            Err(e) => { eprintln!("mythra-spawn: spawn {:?}: {e}", cmd[0]); exit(71) }
        };
        let mut handles: Vec<HANDLE> = vec![child.as_raw_handle() as HANDLE];
        if !parent.is_null() { handles.push(parent) }
        let r = WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, INFINITE);
        if r == WAIT_OBJECT_0 {
            let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(1);
            exit(code) // closing the job also reaps any grandchildren the program left behind
        }
        exit(75) // parent (the engine) died: exiting closes the job handle and kills the tree
    }
}

/// --detach: trampoline for the ENGINE. Starts <program> with a hidden console, its own process group and
/// (if allowed) outside any job, prints "<pid> <how>", and exits at once. The engine's parent PID then
/// points at a dead process, so "End process tree" / taskkill /T on the shell cannot reach it.
fn detach_and_exit(cmd: &[std::ffi::OsString]) -> ! {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mk = |flags: u32| {
        let mut c = Command::new(&cmd[0]);
        c.args(&cmd[1..]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(flags);
        c
    };
    // Rust's Command inherits EVERY inheritable handle (bInheritHandles=TRUE), including our own stdout
    // pipe from the shell; the engine would then hold it open and the shell's read would never see EOF.
    unsafe {
        use windows_sys::Win32::{Foundation::*, System::Console::*};
        for id in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            let h = GetStdHandle(id);
            if !h.is_null() && h != INVALID_HANDLE_VALUE { SetHandleInformation(h, HANDLE_FLAG_INHERIT, 0); }
        }
    }
    let base = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
    let r = match mk(base | CREATE_BREAKAWAY_FROM_JOB).spawn() {
        Err(e) if e.raw_os_error() == Some(5) => mk(base).spawn().map(|c| (c.id(), "no-breakaway")),
        r => r.map(|c| (c.id(), "breakaway")),
    };
    match r {
        Ok((pid, how)) => { println!("{pid} {how}"); exit(0) }
        Err(e) => { eprintln!("mythra-spawn: detach spawn failed: {e}"); exit(71) }
    }
}
```

**How the Job Object design works:**

- **The helper joins the job itself, before spawning.** Its children inherit membership from birth, so
  there's no `CREATE_SUSPENDED` / assign / resume race, and `std::process::Command` works unchanged.
- **The helper holds the only job handle.**
  - The engine stops a tree by killing the helper: `child.kill()`, which is `TerminateProcess` on a
    PID it spawned itself.
  - If the engine dies, the helper's wait on the parent handle fires, the helper exits, and the tree
    dies.
- **Containment is strict.**
  - The job doesn't set `JOB_OBJECT_LIMIT_BREAKAWAY_OK`, so a provider grandchild can't escape with
    `CREATE_BREAKAWAY_FROM_JOB`. Its spawn fails instead.
  - `detached: true` grandchildren stay inside (measured).
- **When the provider exits normally, its leftover background processes are reaped too.** That's the
  intended ownership rule. Anything that must outlive a provider needs its own `mythra-spawn`.
- **What's missing, for the real build:**
  - an `--secure-dir <path>` subcommand (§2.7);
  - optionally, reporting the child PID on a side channel (not stdout or stderr: those belong to the
    provider).

### 2.6 `engine.json`, the singleton and the bootstrap lock

The engine writes `<profile>\run\engine.json` atomically (write `engine.json.<pid>.tmp`, then
`renameSync`) **after** it is listening:

```json
{
  "pid": 6360,
  "port": 62718,
  "token": "<32 random bytes, base64url>",
  "version": "2.0.0",
  "protocol": 1,
  "instanceId": "<uuid v4>",
  "startedAt": "2026-12-19T20:56:21.539Z",
  "execPath": "C:\\Users\\…\\AppData\\Local\\Mythra Code\\mythra-node.exe",
  "readyMs": 45.6
}
```

- **HTTP:**
  - Listen on `127.0.0.1` port 0.
  - Every route, `/health` included, requires `Authorization: Bearer <token>`, compared with
    `timingSafeEqual`.
  - `/health` returns `{ok, pid, version, instanceId, uptimeMs}`. The shell trusts it only if `pid`
    and `instanceId` both match `engine.json`, which guards against another process reusing the port.
  - Always send `content-length`; the spike's hand-written client tripped on Node's default chunked
    encoding. The real shell should use a small HTTP client such as `ureq` anyway.
- **Singleton (engine side), an exclusive named pipe:**

  ```ts
  const key = createHash("sha256").update(profileDir.toLowerCase()).digest("hex").slice(0, 16);
  const PIPE = `\\\\.\\pipe\\mythra-engine-${process.env.USERNAME}-${key}`;
  const pipe = net.createServer((s) => s.end(JSON.stringify({ pid: process.pid })));
  pipe.once("error", (e) => process.exit(e.code === "EADDRINUSE" ? 3 : 4)); // another engine owns it
  pipe.listen(PIPE, startHttpAndWriteEngineJson);
  ```

  - libuv binds pipes with `FILE_FLAG_FIRST_PIPE_INSTANCE`, so a second engine gets `EADDRINUSE`
    (measured, exit code 3).
  - The OS releases the pipe when the process dies.
  - Node has no `flock`/`LockFileEx`, which is why the engine uses a pipe instead of a lock file.
  - The default pipe DACL lets other local accounts connect, so the pipe must never serve secrets.
- **Bootstrap lock (shell side), an OS file lock:**
  - `std::fs::File::lock()` (stable since Rust 1.89; it is `LockFileEx` exclusive) on
    `<profile>\run\bootstrap.lock`.
  - Hold it across read → probe → spawn → wait until healthy.
  - It's released on drop or on process death, so a crashed shell never wedges the next one.
- **Bootstrap order** (do the steps in this order; step 2 matters most):
  1. Take the lock.
  2. Read `engine.json`. **Check the PID first** (`OpenProcess` + `GetProcessTimes` creation time ≈
     `startedAt`, and the image path equals `execPath`). Only then connect.
     - Connecting to a dead loopback port on Windows takes **about 2 s to be refused**: Windows retries
       the SYN. The spike's 300 ms connect timeout added 300 ms to every start after a clean shutdown.
     - The engine should also delete `engine.json` on graceful exit.
  3. On a healthy engine of the same version, attach. If the version is older, drain it (PLAN.md).
  4. Otherwise spawn through the trampoline and poll `engine.json` + `/health` every 10 ms (typical
     wait 60–100 ms, give up after 10 s). Then release the lock.
- **Edge case found:**
  - If `engine.json` is deleted while its engine lives, new engines lose the pipe race and exit, and
    the shell finds nothing to attach to. This happened when a test deleted a profile folder under a
    live engine.
  - Fix: a losing engine connects to the pipe and asks the owner to rewrite `engine.json`, or the
    owner re-publishes it when it's missing. `engine.json` is a cache; the pipe is the truth.
- **Engine cwd:** the spike used the profile folder as the engine's cwd, which blocks deleting that
  folder while the engine runs. Use a neutral cwd.

### 2.7 Making the state folder user-only

Inherited ACLs are **not** user-only on this machine. `%LOCALAPPDATA%` passes down
`CodexSandboxUsers:(RX)`, and Codex's Windows sandbox has added an explicit
`CodexSandboxUsers:(OI)(CI)(RX)` ACE to `~\.mythra` and `~\.codex`. So any Codex sandbox account
could read `engine.json`'s token, and the database.

- **The fix:** give `~/.mythra/code` (at least `run\`) a protected DACL: inheritance removed, SYSTEM
  and the user only. Re-assert it on every engine start, because the Codex sandbox setup may re-add
  its ACE.
  - Tested with `icacls <dir> /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F /grant:r <user>:(OI)(CI)F`:
    63 ms, and new files inherit only those two entries.
  - In the real build, do it in Rust with `SetNamedSecurityInfoW` and SDDL
    `D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;<user SID>)`, inside `mythra-spawn --secure-dir`.
- **What this doesn't cover:** processes running under Morgan's own account, which includes unsandboxed agents.
  The token only keeps out other accounts and sandboxes.

### 2.8 SQLite: `node:sqlite` in a dedicated worker

- **Why `node:sqlite`:**
  - Stability 1.2, "Release candidate", since Node v24.15.0.
  - No `ExperimentalWarning` on 24.24.0 (checked on the main thread and in the worker).
  - It was faster in every test.
  - Nothing to package.
- **Caveat:** on the **system Node 22.18** used for dev and tests (0003), the same import prints
  `ExperimentalWarning: SQLite is an experimental feature`. Tests that assert clean stderr need Node
  24, or need to filter that warning.
- **Fallback cost is now small.** better-sqlite3 13.x ships N-API prebuilds *inside* the npm package
  (`prebuilds/win32-x64.node`, 2 MB). There's no per-ABI download any more; `prebuild-install` for ABI
  137 404s. It bundles with esbuild if you pass
  `new Database(file, { nativeBinding: join(here, "better_sqlite3.node") })` and ship that one file.
  Keep the DB behind the worker's message interface so a swap stays a one-file change.
- **Worker pattern used:**
  - Open with `new DatabaseSync(file)`, then `PRAGMA journal_mode=WAL; synchronous=NORMAL;
    foreign_keys=ON; busy_timeout=5000`.
  - All statements live in the worker. The main thread talks to it only through messages.
  - A 200k-row import in the worker left the main loop's max delay at the timer floor.
- **Not proven yet:** "Stop and approvals stay responsive during a large import". That needs the real
  WebSocket path (M1).

### 2.9 Claude Agent SDK init (works from the packaged engine)

```ts
const { query } = await import("@anthropic-ai/claude-agent-sdk");      // lazy chunk
const q = query({
  prompt: inputStream(),                       // streaming input: session opens before any user content
  options: {
    pathToClaudeCodeExecutable: "C:\\Users\\<user>\\.local\\bin\\claude.exe",   // the user's install
    cwd, model, settingSources: [...], permissionMode: "default",
    // Put Claude in a Job Object. ChildProcess satisfies SpawnedProcess; kill() kills the helper -> tree.
    spawnClaudeCodeProcess: (o) =>
      spawn(helper, ["--parent-pid", String(process.pid), "--", o.command, ...o.args],
            { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true }),
    stderr: (d) => log(d),
  },
});
const init = await q.initializationResult();   // models, account, commands, agents, capabilities, pid, …
const account = await q.accountInfo();         // subscriptionType, apiProvider, email, organization
const models = await q.supportedModels();      // [{ value, displayName, … }]
// Billing gate: read apiKeySource from the first system/init message. "none" means subscription OAuth.
// Refuse a subscription account combined with an overriding apiKeySource before sending user content.
```

- The SDK passes `command` = the `claude.exe` path, plus its args (`--output-format stream-json
  --verbose --input-format stream-json …`), cwd and env.
- Its abort is graceful: stdin EOF, then about 2 s of grace, then `kill()`.
- `q.close()` left no `claude.exe` behind.

### 2.10 `codex app-server` handshake (no turn)

```ts
const child = spawn(helper, ["--parent-pid", String(process.pid), "--", codexExe, "app-server"], { stdio: "pipe", windowsHide: true });
// newline-delimited JSON-RPC over stdio, no "jsonrpc" field
send({ id: 1, method: "initialize", params: { clientInfo: { name: "mythra_code", title: "Mythra Code", version } } });
send({ method: "initialized" });                                   // notification, after the initialize reply
send({ id: 2, method: "account/read", params: { refreshToken: false } });
send({ id: 3, method: "model/list", params: {} });                 // result.data[] with isDefault
child.stdin.end();                                                 // server exits 0
```

- Expect the unprompted notifications listed in section 1 right after `initialized`.
- `codexExe` here was `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe`. Detect it; don't hard-code
  it.

## 3. Surprises

1. **`taskkill /T` / "End process tree" on the shell kills a directly-spawned engine.** The flags don't
   help; the parent-PID link is the problem. The `--detach` trampoline fixes it (§2.4).
2. **Rust's `Command` leaks every inheritable handle**, including inherited std pipes. This hung
   launchers and the trampoline until std handles were made non-inheritable (§2.4).
3. **`DETACHED_PROCESS` is the wrong flag.** Its console children open Windows Terminal windows on
   Windows 11. `CREATE_NO_WINDOW` (a hidden console that children inherit) is robust even when
   `windowsHide` is forgotten.
4. **A launcher job that forbids breakaway takes the engine down with it.** WMI `Win32_Process.Create`
   escapes it (§2.4).
5. **A dead loopback port takes about 2 s to refuse a connection on Windows.** Check the PID before
   probing a stale `engine.json`.
6. **Inherited ACLs include `CodexSandboxUsers`.** Codex's sandbox setup grants a group read access to
   the user's folders, including `~/.mythra`. Protect the state folder explicitly (§2.7).
7. **First launch after install or update costs about 250 ms more** (`CreateProcess` of the new 91 MB
   node image, most likely an AV scan). Warm starts are 60–100 ms.
8. **Node has no file-lock API.** Hence the named-pipe singleton in the engine and `File::lock` in the
   shell.
9. **better-sqlite3 13 no longer needs per-Node-ABI binaries,** and `node:sqlite` lost its warning in
   24.15. Both of the plan's worries about SQLite are gone.
10. **A one-turn "OK" through the SDK writes about 36.6k cache tokens** even with
    `settingSources: []`: the Claude Code system prompt plus 31 tools. That's fine on a subscription,
    but it matters for the D5 API-cost estimates.
11. **The SDK install drags in a 312 MB platform binary** (`claude-agent-sdk-win32-x64`) that we never
    use.
12. **Tauri resource paths are `\\?\` verbatim paths.** Node handled them fine.

## 4. Not covered (still open)

- Code signing and SmartScreen for the shell and `mythra-spawn` (D6). The installed `mythra-node.exe`
  keeps OpenJS's valid Authenticode signature; our two exes were unsigned.
- Mac sidecar, signing and notarization (M0.9). ARM64 Windows.
- Updater drain-and-replace of a live engine (the exe is locked while it runs), idle exit, tray quit.
- Stop and approval latency over the real WebSocket during a large import (M1).
- Whether the WMI fallback keeps the console hidden.

## 5. Build notes

- Toolchain: Tauri 2.13.1 (`tauri-build` 2.8.1, wry 0.58.2), `@tauri-apps/cli` 2.13.1, Rust 1.100.1,
  esbuild 0.28.2. Use `windows-sys` 0.61, which Tauri already pulls in, so there's one copy.
- Times in the shared `CARGO_TARGET_DIR` (`%LOCALAPPDATA%\mythra-dev\cargo-target`): a cold
  `tauri build` took 2 min 58 s to compile (3 min 46 s including fetching the NSIS tooling). Rebuilds
  with LTO took 1 min 24 s – 1 min 58 s.
- `mythra-spawn` builds in about 4 s.
