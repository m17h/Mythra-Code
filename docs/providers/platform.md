# Platform and process quirks (PLATFORM-)

Harvested in M0.7 from Mythra Code 1.x. These cover launching, supervising and stopping provider and tool
processes, mostly on Windows, plus the paths and text encodings they exchange. In 2.0 the engine is a
Node 24 sidecar and every provider tree runs through `mythra-spawn` (Job Objects on Windows, process
groups on macOS), so some 1.x handling moves into that helper and some becomes obsolete.

Sources:

- **1.x** is `m17h/Mythra-Code` at `a50aedc` (Release 1.37.3). `lib.rs` means `src-tauri/src/lib.rs`.
- **T3** is `pingdotgg/t3code` at `f04f0d90`, paths relative to `apps/server/src`.

Code that handles one of these cites it as `// quirk: PLATFORM-NNN`.

---

### PLATFORM-001 — Descendants inherit stdout/stderr and keep the pipe open after the provider exits
- Status: active
- Seen in: 1.x, all platforms (Codex, Claude, Cursor, Git hooks)
- Symptom: A tool or MCP server started by the provider inherits its stdout. The provider exits, but EOF
  never comes, so pending requests hang and the run never ends. On Windows the pipes can also close
  *before* the process handle is signalled, so "EOF means exited" is wrong in both directions.
- Handling: Watch the direct child's exit independently of the pipes (1.x polled `try_wait` every
  250 ms without queueing on the child lock). After the exit, read already-written output for at most
  2 s, then end the transport. Retire the stderr reader 1 s after the transport ends. Kill the whole tree
  through the Job Object, not just the child.
- Proof: packages/provider-kit/src/process/process.test.ts, "ends stdout soon after exit while a
  grandchild still holds the pipe" (the grandchild is detached on Windows, where Node would end it
  with the child).
- Last known versions: Windows 11 (10.0.26300), macOS 14, 1.x 1.37.3
- Removal condition: Never.
- Source: lib.rs:10359-10483 (`direct_child_exit`, `ProviderOutput`), lib.rs:10397-10407;
  src-tauri/src/git_workspace.rs:2029-2034

### PLATFORM-002 — Never signal a PID that may have been reused
- Status: active
- Seen in: 1.x
- Symptom: After a child is reaped its PID is free; killing by a stale PID (or by image name) can hit an
  unrelated process. `taskkill /T /F` is itself a process that can stall.
- Handling: In 2.0, close the Job Object handle (kill-on-close) and never kill by PID or image name. If a
  PID fallback is unavoidable, check that the PID is still the engine's direct child with the same start
  time, and only while the child isn't reaped. Bound the wait for a fallback kill (1.x: each on its own
  thread, 3 s total), but never cut the tree kill itself short (PLATFORM-037). The same reuse affects
  `ParentProcessId`: Windows keeps a dead parent's PID there, so a
  tree walked by parent PID counts a child only if it was created after its parent; otherwise a
  process started on a recycled PID adopts unrelated older processes (this made the M1.9
  kill-and-reopen test report survivors that were never the engine's).
- Proof: unit test of the identity check (parent and start-time mismatch → no signal); kill-and-reopen
  test from M1.9; `apps/engine/src/testing/engine-process.test.ts` for the tree walk.
- Last known versions: 1.x 1.37.3
- Removal condition: Never.
- Source: lib.rs:1196-1270 (`ManagedProcessIdentity`, `identity_still_managed`), lib.rs:1300-1355
  (`kill_process_tree`, `taskkill /PID /T /F` at :1332-1338); src-tauri/src/app_exit.rs:293-376

### PLATFORM-003 — Start contained, then resume: no gap where a child can escape the Job Object
- Status: active
- Seen in: 1.x (Git and language servers)
- Symptom: Assigning a process to a Job Object after it starts leaves a window in which it can spawn
  descendants outside the job.
- Handling: Create the child with `CREATE_SUSPENDED | CREATE_NO_WINDOW`, assign it to the job, then resume
  its primary thread (1.x found it via ToolHelp and re-checked thread identity). Refuse to launch if
  assignment fails rather than running uncontained. Nested jobs need Windows 10+. Use
  `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` for providers; 1.x left it off for Git commands so a successful
  hook's intentional background work survives, killing only on timeout or abort.
- Proof: `mythra-spawn` test: child that immediately spawns a grandchild; closing the job kills both.
- Last known versions: Windows 11
- Removal condition: Never.
- Source: src-tauri/src/git_workspace.rs:1491-1556, :1578-1630, :1682-1730;
  src-tauri/src/language_tools.rs:1103-1130

### PLATFORM-004 — Every console child needs `CREATE_NO_WINDOW`; interactive logins need a console
- Status: active
- Seen in: 1.x (`ec3b652`, `cf1d945`)
- Symptom: Mythra is a GUI-subsystem app, but Codex, Claude, Cursor, Git and `gh` are console programs.
  Without the flag Windows may attach a new console window to each child, flashing on every Git read.
  An OAuth-capable CLI started for an interactive sign-in has no console at all and can't show prompts.
- Handling: `mythra-spawn` sets `CREATE_NO_WINDOW` on every background child. A provider sign-in that
  needs a terminal uses `CREATE_NEW_CONSOLE` (or 2.0 opens the user's own terminal). Node's
  `windowsHide: true` alone isn't enough for grandchildren that the provider starts itself.
  Git is the one exception: `packages/git` leaves the flag off. With it, each command gets a console of
  its own, whose `conhost.exe` takes almost as long to start as Git does (62 ms a command against 35 on
  a busy PC), and every turn runs about 20 of them. The commands that start the user's programs again
  and again (filters, SSH, GnuPG) share the hidden console `mythra-spawn --detach` gives the engine.
  The ones that have to outlive the engine get none (`detached`, PLATFORM-038), and there a window is
  still possible: when a filter is a single word, Git starts it without its shell, and if that
  program starts another console program, that one opens a window for a moment. Providers, checks, Run
  and `gh` keep the flag: what they send to their console (Ctrl+C, a new title) must not reach the
  engine's.
- Proof: Windows launch fixture: spawn `cmd /c echo` through `mythra-spawn` and assert no window via
  `EnumWindows` for the child PID. Git, 2026-12-21, by hand: a program with a hidden console ran Git
  commands with `EnumWindows` polled meanwhile. Detached ones whose hooks, filter and alias start Node,
  cmd, PowerShell and Git again, and a remote over HTTPS: no window. A one-word filter that starts
  `cmd`: no window with the shared console, one with none.
- Last known versions: Windows 11
- Removal condition: Never.
- Source: src-tauri/src/process_launch.rs:5-53

### PLATFORM-005 — GUI-launched apps get a sparse or stale PATH
- Status: active
- Seen in: 1.x, Windows and macOS
- Symptom: Started from Explorer, the Start menu or the dock, the app's PATH can miss Git, npm shims,
  `~/.cargo/bin` and tools installed after login (Cursor's installer updates PATH that a running process
  never sees). On macOS, GUI apps don't load the shell profile, so Git LFS installed by Homebrew vanishes
  for Git's filters.
- Handling: Build the child PATH as: inherited entries, then the provider binary's own folder, then
  known locations. Windows: `%ProgramFiles%\Git\{cmd,bin}`, `%ProgramFiles(x86)%\Git\…`,
  `%LOCALAPPDATA%\Programs\Git\…`, `%APPDATA%\npm`. Unix: `~/.local/bin`, `~/.cargo/bin`,
  `~/.npm-global/bin`, `~/.bun/bin`, `~/.volta/bin`, `/opt/homebrew/{bin,sbin}`, `/usr/local/{bin,sbin}`,
  `/opt/local/{bin,sbin}`, system dirs. macOS may also ask the login shell (`$SHELL -lc 'command -v x'`,
  3 s timeout). Engine started by the shell inherits the shell's PATH, so do this in the engine.
  - In 2.0 the packaged engine on a Mac asks the login shell for its PATH as it starts
    (`apps/engine/src/bootstrap/login-env.ts`), so a Node from a version manager is found too. The answer is kept
    for the next start. Without one it goes on with the list above.
- Proof: the PLAN's Windows launch fixture with PATH reduced to `C:\Windows\System32`; Codex, Git and
  `npx` still resolve.
- Last known versions: Windows 11, macOS 27.0.1
- Removal condition: Never.
- Source: lib.rs:10236-10271 (`runtime_path`); src-tauri/src/project_git.rs:164-264
  (`git_runtime_path`, `windows_git_runtime_directories`); lib.rs:4482-4508; commit `571f1de`

### PLATFORM-006 — Windows command lines are capped at 32,767 UTF-16 units
- Status: active
- Seen in: 1.x (fixed in `75833f7`)
- Symptom: The assembled system prompt (up to 256 KB of CLAUDE.md) went into one
  `--append-system-prompt` argument; a long CLAUDE.md stopped Claude turns from starting at all.
- Handling: Never put user content, prompts or instructions in argv. Use stdin or a private per-run file
  (owner-only, unique, deleted at run end and at exit). If something must go inline, measure it as
  UTF-16 units plus one extra per `"` and `\`, plus 2, and keep a margin (1.x: 24 KiB) for the other
  arguments.
- Proof: launch fixture with a 40,000-character instruction file; the run starts.
- Last known versions: Windows 11, Claude Code 2.1.257+
- Removal condition: Never.
- Source: lib.rs:6340-6380 (`CLAUDE_WINDOWS_INLINE_PROMPT_LIMIT`, `claude_windows_argument_length`);
  commit `75833f7` body

### PLATFORM-007 — `cmd.exe` reinterprets arguments; `.cmd`/`.bat` shims need it anyway
- Status: active
- Seen in: 1.x
- Symptom: npm installs `npx`, `codex` and friends as `.cmd` shims, which can't be started without a
  shell. Wrapping in `cmd /c` lets `%VAR%`, `!`, `^`, `&`, `|`, `<`, `>`, `(`, `)` and quotes in an argument
  change what runs. Quoting for the program (cmd.exe) isn't quoting for cmd's parser.
- Handling: Resolve shims to their native executable when one exists (see CODEX-030, ACP-004). For a
  real batch file, resolve it with PATH and PATHEXT (never the current folder), then wrap as
  `cmd /d /c <full path> args` only when neither the path nor any argument contains those characters or
  whitespace. Otherwise refuse with a clear error. Never pass prompt text through cmd.
- Proof: launch fixture with an argument `a&calc` and one `%PATH%`; the wrapped form is refused, the
  native form passes them literally.
- Last known versions: Windows 11
- Removal condition: Never.
- Source: src-tauri/src/shared_mcp.rs:270-334 (`launch_command`, `cmd_plain`, `windows_batch_file`);
  commit log "Start Windows MCP batch launchers through cmd only when nothing can be expanded"

### PLATFORM-008 — User shell lines: `cmd.exe /d /s /c`, not PowerShell
- Status: active
- Seen in: 1.x
- Symptom: PowerShell needs an execution-policy exemption and differs from what users type; `cmd` without
  `/d` runs AutoRun registry commands; without `/s` quotes inside the command are mangled.
- Handling: Run a user-typed command line (Run button, checks) as `cmd.exe /d /s /c "<line>"` on Windows
  and `/bin/zsh -lc` (or `$SHELL -lc`) on macOS, started through `mythra-spawn` with a raw command line
  (Node: `windowsVerbatimArguments`), not through `command/exec` (CODEX-034).
- Proof: Windows fixture: `cd "folder with spaces" && echo ok` succeeds; exit code propagates.
- Last known versions: Windows 11
- Removal condition: Never.
- Source: src/lib/shellCommand.ts:14-23, :34-56; commit `5e3da90`

### PLATFORM-009 — `\\?\` verbatim paths break Git, Node, npm and Go tooling
- Status: active
- Seen in: 1.x
- Symptom: Rust's `canonicalize` (and some Win32 calls) return `\\?\C:\…` or `\\?\UNC\server\share\…`. Git
  can't read them as arguments or in `GIT_DIR`/`GIT_INDEX_FILE`; Node/npm path walking and Go tools fail;
  they also leak into prompts as headings.
- Handling: Normalize before handing a path to any child or model: `\\?\UNC\x` → `\\x`, `\\?\C:\x` → `C:\x`.
  For Git environment variables also use forward slashes. Compare paths after normalizing, case-exact
  (directories can be case-sensitive per folder).
- Proof: unit tests for both prefixes; Git fixture creating a worktree under a canonicalized path.
- Last known versions: Windows 11, Git for Windows 2.4x
- Removal condition: Never.
- Source: src-tauri/src/language_tools.rs:352-365 (`child_path`); src-tauri/src/remote/safe_git.rs:241-262
  (`git_env_path`, `windows_git_path`); src-tauri/src/project_git.rs:1490; src-tauri/src/git_inspection.rs:546-548

### PLATFORM-010 — Network and device paths make Windows sign in to remote hosts
- Status: active
- Seen in: 1.x
- Symptom: Merely resolving `\\server\share`, `//host/x`, `\\.\…`, non-drive `\\?\…` or a mapped network
  drive can make Windows authenticate to that host (leaking NTLM). A symlink or junction can point there
  too, and `canonicalize` opens every link target on the way.
- Handling: Refuse such paths from the text alone, before any filesystem call. Walk links component by
  component (collapse `.`/`..` by name first) and check each target before following it. Anything that
  can't be checked is refused.
- Proof: unit tests for each prefix form; fixture with a junction pointing at `\\127.0.0.1\c$`.
- Last known versions: Windows 11
- Removal condition: Never.
- Source: src-tauri/src/instruction_files/imports.rs:165-176; commit `bb78ed2` body ("Refuse network
  image paths", "Check Windows links before resolving", "Resolve Windows image paths the way Windows does")

### PLATFORM-011 — Rustup tools are hard links (or copies) of `rustup.exe` that dispatch by file name
- Status: active
- Seen in: 1.x (rust-analyzer); PLAN's Windows launch fixture
- Symptom: `cargo.exe`, `rustc.exe`, `rust-analyzer.exe` in `~/.cargo/bin` are hard links, symlinks or
  copies of `rustup.exe`. Resolving the "real" file or comparing identities says they're all rustup;
  launching via the resolved path runs rustup itself. A proxy's file identity doesn't change when a
  component is installed or removed. A missing component prints `error: 'rust-analyzer' is not
  installed for the toolchain '…'` (older rustup: `Unknown binary … in official toolchain …`), with or
  without a trailing period.
- Handling: Launch by the name the user's PATH gives (never the link target). Don't use file identity
  alone to cache "tool works" for rustup proxies. Parse the missing-component messages from untruncated
  stderr only. T3 found the same for version-manager shims in general.
- Proof: Windows launch fixture with a hard-linked fake `rustup.exe` named `cargo.exe` that prints
  `argv[0]`; assert it sees `cargo`.
- Last known versions: rustup 1.2x, Windows 11
- Removal condition: Never.
- Source: src-tauri/src/language_tools.rs:1200-1247 (`rustup_toolchain`, `is_rustup_proxy`), :656-666;
  T3 provider/CodexInstallation.ts:494

### PLATFORM-012 — File identity on Windows is volume serial + file index, not path or mtime
- Status: active
- Seen in: 1.x
- Symptom: Installers retarget links in place; size, times and attributes can match across distinct files;
  a swapped parent folder can redirect a read after it was checked.
- Handling: Identity = `GetFileInformationByHandle` (`dwVolumeSerialNumber`, `nFileIndexHigh/Low`) on an
  open handle (dev + inode on Unix), plus size and mtime. For safety-critical reads, compare the open
  handle's identity with a fresh open of the checked path. Open with `FILE_FLAG_OPEN_REPARSE_POINT` (and
  `BACKUP_SEMANTICS` for folders) to avoid following links.
- Proof: unit test that replaces a file between checks and expects the mismatch.
- Last known versions: Windows 11
- Removal condition: Never.
- Source: lib.rs:6174-6211 (`executable_identity`); src-tauri/src/instruction_files.rs:480-511;
  commit log "Compare the open handle's volume serial number and file index"

### PLATFORM-013 — Discovery: WindowsApps aliases exist but can't be launched; probes must be bounded
- Status: active
- Seen in: 1.x
- Symptom: `where.exe` returns WindowsApps execution-alias paths that are files but fail to start. A
  stalled alias or a shell profile can delay every startup. Plain `PATH\name.exe` lookup misses packaged
  aliases.
- Handling: Use `where.exe` (honours aliases), but accept a candidate only after `--version` succeeds
  within 3 s, killing the probe on timeout. Probe deterministic install locations first. Cache results
  single-flight, revalidated by file identity, and never cache a miss.
- Proof: launch fixture with an unlaunchable candidate first on PATH.
- Last known versions: Windows 11
- Removal condition: Never.
- Source: lib.rs:4400-4426 (`find_on_path`), :4524-4545, :4718-4733; commit `c2a8eaa` body (60 s
  single-flight discovery cache)

### PLATFORM-014 — Text from Windows tools: UTF-16 BOM files and OEM console codepages
- Status: active
- Seen in: 1.x (`94a7830`, instruction files)
- Symptom: Windows PowerShell 5.1 `echo text > CLAUDE.md` writes UTF-16LE with a BOM. PowerShell writes to
  a pipe in the OEM codepage (437 etc.), whose best-fit mapping turns `“` into an ASCII `"` and breaks
  JSON output.
- Handling: Decode text files as UTF-8 (dropping a BOM) or UTF-16 LE/BE when a BOM says so; otherwise report
  "not text". Any PowerShell 2.0 runs must first set
  `[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)`. Prefer native APIs to
  PowerShell for process lists. Write files without a BOM.
- Proof: unit tests for each BOM; Windows fixture emitting `“Run game” é 漢 🚀` through PowerShell
  starting in codepage 437.
- Last known versions: Windows PowerShell 5.1
- Removal condition: Never.
- Source: src-tauri/src/instruction_files.rs:319-336 (`decode_text`); 1.x commit `94a7830`
  (scripts/release-candidate-contract.mjs, "OEM best-fit can turn Unicode quotes into unescaped ASCII JSON
  quotes"); commit `2950c5b` ("Write Windows provenance without BOM")

### PLATFORM-015 — Writing a big stdin payload while not draining stdout deadlocks
- Status: active
- Seen in: 1.x (`git apply`)
- Symptom: The child blocks once its 64 KB stdout/stderr pipes fill; the parent blocks writing the rest of
  stdin. Both hang.
- Handling: Write stdin from a separate task while draining both pipes. A broken pipe on stdin is expected
  when the child fails early; report it only if the child otherwise claims success. Bound every
  stdin write with a deadline (Cursor: an agent that stops reading must not wedge Stop behind the pipe lock).
- Proof: fake child that prints 1 MB to stderr before reading stdin; parent writes 1 MB.
- Last known versions: all
- Removal condition: Never.
- Source: src-tauri/src/project_git.rs:458-475; src-tauri/src/cursor.rs:39-41, :733

### PLATFORM-016 — Poll exits on a short backoff; Windows status reads disliked EOF notifications
- Status: active
- Seen in: 1.x (`c2a8eaa`)
- Symptom: A fixed 25 ms poll added up to 25 ms to every Git call. Measurements found EOF wake-ups helped on
  macOS but slowed Windows status reads.
- Handling: Poll for exit at 1, 2, 4, 8, 16 ms then 25 ms. In Node prefer the `exit`/`close` events, but
  keep the PLATFORM-001 rule (don't trust pipe close as exit).
- Proof: benchmark only (not a test): 200 `git rev-parse` calls through the engine runner.
- Last known versions: Windows 11, macOS 14
- Removal condition: When the Node runner is measured and no longer polls.
- Source: src-tauri/src/git_workspace.rs:2059-2061, :1774-1776

### PLATFORM-017 — Credential store reads can block; "missing" and "unavailable" differ
- Status: active
- Seen in: 1.x
- Symptom: Keychain or Credential Manager reads can hang on a prompt or a locked store. Caching a timed-out
  read as "no key" leaves a provider broken until restart. A store write can finish after its caller gave up.
- Handling: Bound reads (1.x: 4 s) and writes (10 s). Return found / confirmed-missing / unavailable; never
  cache unavailable. Join an in-flight read instead of starting another. Don't make startup wait for the
  store. A write that lands late is still authoritative.
- Proof: unit test with a fake store that sleeps; result is "unavailable" and the next call reads again.
- Last known versions: Windows 11, macOS 14
- Removal condition: Never.
- Source: lib.rs:159 (`KEYRING_READ_TIMEOUT`); src-tauri/src/provider_auth.rs:40-42, :149-150, :184-185,
  :277-300; commit `71f40d6` body

### PLATFORM-018 — 2,560-byte limit of a Windows generic credential
- Status: active (the Codex homes Mythra prepares)
- Seen in: 1.x; Codex 0.177.1 on the PC (M2.3)
- Symptom: A credential larger than 2,560 bytes can't be stored; ChatGPT token bundles are larger.
- Handling: See CODEX-004. Anything Mythra stores in Credential Manager (voice-input keys, device tokens)
  must stay under 2,560 bytes or be split / stored as an encrypted file with only the key in the store.
- Proof: Codex's own error, recorded in packages/provider-codex/fixtures/codex/windowslogin.json, and
  the homes in which such a login works (packages/provider-codex/src/recordings.test.ts).
- Last known versions: Windows 11 (10.0.26300)
- Removal condition: Never.
- Source: lib.rs:4172-4182

### PLATFORM-019 — Quitting: never block the thread that drives the event loop on async work
- Status: obsolete (1.x Tauri-specific; 2.0 shell doesn't own providers)
- Seen in: 1.x
- Symptom: The Tauri exit handler stopped providers with `block_on` on the main thread. A worker answering
  a webview command waited for the main thread; if that worker was driving timers, no timeout ever fired
  and quit hung forever. The Windows updater ends the process from inside `install()`, skipping exit events.
- Handling: 2.0: the engine owns providers and survives the window; the shell only signals it. Keep the
  lesson for the engine's own shutdown: bound every stop by the wall clock (1.x: 6 s budget, then kill
  the rest, 3 s for kills) and fence new spawns once shutdown starts.
- Proof: M1.7 engine lifecycle test: shutdown with a provider that ignores stdin closes within budget.
- Last known versions: 1.x 1.37.3
- Removal condition: Already obsolete for the shell.
- Source: src-tauri/src/app_exit.rs:1-49; commit log "Never block the main thread on the async runtime
  when quitting"

### PLATFORM-020 — Record every child at spawn; spawn nothing once shutdown began
- Status: active
- Seen in: 1.x
- Symptom: A child spawned between draining the turn map and the shutdown fallback was in neither list and
  survived quit.
- Handling: Register the child (Job Object or identity) in the same step as spawning it, and refuse to
  spawn after shutdown starts. With `mythra-spawn` this is the job handle list.
- Proof: race test: start shutdown and a spawn concurrently 1,000 times; no survivors.
- Last known versions: 1.x 1.37.3
- Removal condition: Never.
- Source: src-tauri/src/app_exit.rs:183-232 (`spawn_child` at :200)

### PLATFORM-021 — WebView2 can't reload after its browser process exits
- Status: active (shell)
- Seen in: 1.x; 2.0 in the M7.5 drill, 2026-12-21, where RivaTuner's overlay (`RTSSHooks64.dll`, part of
  MSI Afterburner) crashed WebView2 2.5 s after the app opened, in about 1 start in 25. Again in the drill
  for 2.0.0, 2026-12-24 (WebView2 159.0.4402.78): its dump has the access violation inside that DLL.
- Symptom: When the whole WebView2 browser process exits, `reload` on the control does nothing; the window
  is dead. In 2.0 it's a white window without buttons, because the web view draws those too. WKWebView's
  default handler reloads on every termination, which loops on a broken document.
- Handling: `revive.rs` in the shell listens for WebView2's `ProcessFailed`. When the browser process has
  ended, it closes the window and makes a new one; when only the page's has, it reloads. The engine and
  its agents don't notice. After two in two minutes it closes the window and asks. A window hidden in the
  tray comes back when the user opens it. The Mac's half (its own limit instead of WKWebView's default)
  comes with M3.8.
- Proof: by hand on the staging app, ending its own WebView2 processes (apps/desktop/README.md, "Verified
  on the PC for M7.5"); the limit has a test in revive.rs.
- Last known versions: WebView2 159.0.4402.72, Tauri 2.13.1, macOS 14
- Removal condition: Never.
- Source: src-tauri/src/close_guard.rs:70-79, :447-449; docs/features/provider-recovery.md:11

### PLATFORM-022 — Windows dialog buttons: Escape maps to the last (Cancel) label
- Status: active (shell)
- Seen in: 1.x
- Symptom: The dialog plugin maps Escape, the X button and rfd errors to the Cancel label. Swapping labels
  can make Escape discard work.
- Handling: Put the safe choice first and keep the third/Cancel label non-destructive. Where a button stops
  agents, only its own label does: any other answer is Cancel (`close_choice`).
- Proof: unit test (`only_its_own_button_stops_the_agents`, apps/desktop/src-tauri/src/tray.rs); the rest is a
  UI review rule.
- Last known versions: tauri-plugin-dialog 2.x
- Removal condition: When the shell stops using native message dialogs.
- Source: src-tauri/src/close_guard.rs:638-641

### PLATFORM-023 — Child env: strip loader and package-manager injection
- Status: active
- Seen in: 1.x (language servers)
- Symptom: `NODE_OPTIONS`, `NODE_PATH`, `npm_config_*`, `GOFLAGS`, `GOPRIVATE` etc. inherited from the user
  can run project code or redirect installs when the engine probes a tool.
- Handling: For probes and helper processes Mythra starts on its own (not provider turns, which keep the
  user's env by D1), pass a minimal env: `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `SystemRoot`,
  `WINDIR`, `TMP*`, `LANG`, `LC_ALL`, plus a trusted PATH, and remove those variables. The engine itself
  runs on a bundled Node, so the user's `NODE_OPTIONS` must not reach it either.
- Proof: unit test of the helper-env builder.
- Last known versions: all
- Removal condition: Never.
- Source: src-tauri/src/language_tools.rs:955-1000

### PLATFORM-024 — Git's MSYS `tar` reads `C:\…` as a remote host
- Status: unverified
- Seen in: T3
- Symptom: Bare `tar` on Windows can resolve to Git for Windows' MSYS tar, which treats `C:` as a host name.
- Handling: Use `%SystemRoot%\System32\tar.exe` explicitly, or a Node library.
- Proof: none until 2.0 extracts archives.
- Last known versions: Git for Windows 2.4x (T3)
- Removal condition: 2.0 never shells out to `tar`.
- Source: T3 provider/CodexInstallation.ts:727

### PLATFORM-025 — Windows' scanners open an app's files again and again after it exits
- Status: active
- Seen in: T3; Windows 11 (10.0.26300), 2026-12-21
- Symptom: After a program exits, its files can't be overwritten, renamed or deleted for a short time.
  Defender (`MsMpEng.exe`) and the app inventory service (`InventorySvc`) open them for 200–300 ms at a
  time, several times within seconds, so a file that was free a moment ago is held again. In the update
  drill, setup stopped halfway on "Error opening file for writing: mythra-node.exe" right after its hook
  had found that file free (once in about nine updates). Tauri's own "app is running" check (Restart
  Manager) lists the service as well, a second or two after the exit, and aborts because it may not close
  it. That's the likely cause of a silent uninstall that removed nothing. T3 saw `codex.exe` held after a
  `--version` probe. A running executable can never be overwritten.
- Handling: never write over an old program file. Setup's helper (`clear` in
  apps/desktop/src-tauri/src/installer.rs) moves each one into a folder beside it at a moment when nobody
  has it open, trying every 20 ms for up to 15 s, and deletes that folder. If one stays in use, all go
  back and setup stops with nothing changed. The uninstaller does the same. With the shell's exe gone,
  Tauri's check finds nobody either. For any other replacement: retry for a second or more, and close
  helpers first.
- Proof: the tests in installer.rs, where another handle opens the files again and again, and
  `pnpm staging:drill`, which updates once while `mythra-node.exe` is held the same way. Under that same
  hold, the hook that only waited for free files ended on the error box.
- Last known versions: Windows 11 (10.0.26300)
- Removal condition: Never.
- Source: the M7.5 drill; T3 provider/CodexInstallation.ts:768-772, provider/CodexProvider.ts:942-944

### PLATFORM-026 — Private per-process folders: purge only confirmed-dead, never through a link
- Status: active
- Seen in: 1.x (`shared-mcp`)
- Symptom: Cleaning up other processes' temp folders by comparing process start time with folder mtime
  deleted a live instance's files when the clock moved. A symlink or reparse point in the tree redirected
  deletion elsewhere.
- Handling: Delete a per-run/per-process folder only when its owner is confirmed gone; a live or unclear
  PID keeps it. Check every folder is a real directory (no symlink, no reparse point) before reading or
  removing. Do the scan off the startup path.
- Proof: unit test with a junction inside a temp folder; deletion refuses.
- Last known versions: 1.x 1.37.3
- Removal condition: Never.
- Source: src-tauri/src/shared_mcp.rs:354-390 (`private_root`, `real_directory`); commit log "Purge only
  confirmed-ended process folders, never through a link, off startup"

### PLATFORM-027 — node-pty leaves a worker and a pipe open after the shell exits by itself
- Status: active
- Seen in: node-pty 1.1.0, Windows 11, 2026-12-19 and 2026-12-21
- Symptom: when a terminal's shell exits by itself, node-pty keeps a worker thread and a pipe open. And
  every `kill()` ends up signalling a PID that is no longer the shell's, which PLATFORM-002 forbids: it
  signals what a helper process finds attached to the console, but the console has usually closed before
  the helper runs (`AttachConsole failed`, which it prints to the engine's stderr), and five seconds
  later node-pty signals the shell's PID instead. By then it may belong to any other program.
- Handling: after an exit, `releaseAfterExit` frees those handles through node-pty's internals, with no
  `kill()`. For a close, `guardPty` takes the shell's PID out of the helper's answer once node-pty has seen
  the shell end; what else the helper finds is still ended at once, also a program that ignores the
  close (Windows alone needs five seconds for one). A hidden terminal, which comes and goes by itself
  (CURSOR-034), is closed without the helper: `killWithoutHelper` names only the program it started, while that
  still runs.
- Proof: `packages/exec/src/hidden-terminal.test.ts`; `packages/exec/src/terminal.test.ts`, "runs a real shell through node-pty" (the shell exits by
  itself) and "never signals the shell's PID once the shell has ended".
- Last known versions: node-pty 1.1.0
- Removal condition: node-pty releases its handles on exit by itself, and signals no PID after its process
  has ended.
- Source: `packages/exec/src/node-pty.ts`

### PLATFORM-028 — A folder a live process runs in can't be deleted
- Status: active
- Seen in: Windows 11, 2026-12-19 (M2.4 worktree removal)
- Symptom: `git worktree remove` fails with "Permission denied" while any process has the worktree as
  its working directory. After a turn, the thread's provider session idles there, so removing the
  worktree failed even though no turn, Run session or terminal was live.
- Handling: `checkout.remove` refuses while a turn, Run session or terminal is live in the checkout,
  then closes the idle provider sessions of the checkout's threads and waits for their trees to end
  (`Runner.closeIdle`) before Git removes the folder.
- Proof: apps/engine/src/features/review.test.ts, "run the project's setup command before the first
  turn": a turn runs in the worktree, then the worktree is removed.
- Last known versions: Windows 11 (10.0.26300), Git 2.53.0
- Removal condition: Never (it's how Windows works); keep it while sessions idle in their checkout.
- Source: packages/core/src/engine/handlers/checkouts.ts

### PLATFORM-029 — Renaming over a file another process has open fails on Windows
- Status: active
- Seen in: Windows 11, 2026-12-19 (the kill-and-reopen test's restarted engine exited with code 1
  under load)
- Symptom: `renameSync(tmp, path)` fails with `EPERM` while any other process has `path` open, even
  only to read it. After a crash the dead engine's `engine.json` is still there, and the shell, the
  client and the tests poll it, so the restarted engine's atomic write of `engine.json` could fail and
  take start-up down with it. A spike with two readers polling saw 5,489 of 5,490 renames fail.
- Handling: `writeEngineJson` retries the rename on `EPERM`/`EACCES`/`EBUSY` for up to 10 s
  (apps/engine/src/bootstrap/engine-json.ts); anything else still throws. A poller and a sleeping
  retry wake on the same OS timer tick, so a plain backoff kept landing on the reads (40 writes took
  up to 10 s, or failed): each round retries for 3 ms, and the sleeps between rounds are jittered.
- Proof: apps/engine/src/bootstrap/bootstrap.test.ts, "replaces engine.json while another process
  keeps reading it".
- Last known versions: Windows 11 (10.0.26300), Node 22.18
- Removal condition: Never (it's how Windows works), unless the write stops replacing a file others read.
- Source: apps/engine/src/bootstrap/engine-json.ts

### PLATFORM-030 — Snap Layouts need a window of the shell's own over the app-drawn maximize button
- Status: active (shell)
- Seen in: Windows 11 (10.0.26300), Tauri 2.13.1 with WebView2, 2026-12-20
- Symptom: Windows 11 opens the Snap Layouts flyout over a maximize button only when the window under
  the pointer answers WM_NCHITTEST with HTMAXBUTTON. When the web view draws the frame, WebView2's own
  child windows take the pointer, so neither the page nor the shell's top-level window can answer, and
  hovering the drawn button shows nothing. A transparent child window can answer, but Windows creates
  layered child windows only for apps whose manifest declares Windows 8 or later, and Tauri's default
  manifest declares none: `CreateWindowExW` just fails.
- Handling: apps/desktop/src-tauri/src/snap.rs lays a layered, transparent child window exactly over
  the button the web view drew (`shell_window_caption` says where). It answers HTMAXBUTTON, maximizes or
  restores on a click, and reports hover and press for the page to draw (`ShellWindowState`). build.rs
  gives the app Tauri's manifest plus the Windows 10 `supportedOS` entry.
- Proof: snap.rs unit tests (the hit test, and the placement at 100 to 200 % scale); manual QA in the
  real app on 2026-12-20: the hit test over the drawn button answers HTMAXBUTTON, hovering it opens the
  flyout, and a click maximizes and restores.
- Last known versions: Windows 11 10.0.26300, Tauri 2.13.1 (tao 0.38.0, wry 0.58.2)
- Removal condition: Tauri hit-tests app-drawn caption buttons itself, or the app stops drawing its own
  frame.
- Source: new in 2.0 (layout.md › Platform)

### PLATFORM-031 — Tauri ignores every window drag after one that never started
- Status: active (shell)
- Seen in: Windows 11 (10.0.26300), Tauri 2.13.1 (tao 0.38.0), 2026-12-20
- Symptom: `start_dragging` sets a flag in tao that only the end of the system's move loop
  (WM_EXITSIZEMOVE) clears. A press that ends where it began (a click, or the first click of a
  double-click) asks for a drag, no move loop starts because the button is already up, and from then on
  every drag is ignored: the top bars stop moving the window until a resize clears the flag. Tauri's own
  `data-tauri-drag-region` script starts the drag on mousedown too.
- Handling: the web view asks for a drag only once a press in a top bar has moved 4 px (Windows' drag
  threshold) with the button still down (`installWindowDrag` in apps/web/src/frame/chrome.ts).
- Proof: apps/web/src/frame/chrome.test.tsx, "asks for a drag only once the pointer moves, so a click
  never does"; manual QA: after double-clicks on the toolbar, a drag still moves the window.
- Last known versions: tao 0.38.0 (Tauri 2.13.1)
- Removal condition: tao clears its flag when no move loop follows.
- Source: tao src/platform_impl/windows/window.rs (`handle_os_dragging`), event_loop.rs
  (WM_EXITSIZEMOVE)

### PLATFORM-032 — A srcdoc frame inherits the app's CSP, so no visual's script runs in the desktop app
- Status: active (shell)
- Seen in: Windows 11 (10.0.26300), Tauri 2.13.1 with WebView2, 2026-12-20. Every chart, Mermaid diagram
  and agent page stayed at "Drawing the chart…" in the built app; `pnpm dev:ui` drew them.
- Symptom: A `srcdoc`, `blob:` or `data:` frame inherits the policy container of the page that made it,
  so the desktop app's own CSP applies inside the visual's frame on top of the frame's meta CSP. A meta
  tag can only add restrictions, and the app's `script-src` (`'self'` plus Tauri's hashes) allows no
  inline script, so every script in the frame is blocked. A browser page with no CSP hides it.
- Handling: in the shell the frame loads a fixed host page from an origin of its own, the `mythra-frame`
  scheme (apps/desktop/src-tauri/src/frame_host.rs). The response sends the frame's CSP and
  `sandbox allow-scripts` as a header, and the client posts the document to it
  (apps/web/src/visuals/host.ts). The app's `frame-src` allows that origin only. Where the page has no CSP,
  the frame still uses `srcdoc`.
- Proof: scripts/desktop-csp.test.mjs (the app never allows inline or eval'd script, `frame-src` is only
  the frame origin, the host page's CSP is the client's `FRAME_CSP`); frame_host.rs unit tests (the
  header and the sandbox on every response); apps/web/src/timeline/visuals/VisualFrame.test.tsx ("in the
  desktop app, loads the shell's frame origin and posts the document, never srcdoc"). Manual QA in the
  built app on 2026-12-20: charts, Mermaid diagrams and agent pages draw inline and full size, in light
  and dark.
- Last known versions: Windows 11 10.0.26300, Tauri 2.13.1 (wry 0.58.2), WebView2 159.0.4402.72. WKWebView on
  macOS 27.0.1 draws charts and diagrams from `mythra-frame://localhost` too (2026-12-24)
- Removal condition: Never while the app's page has a CSP without inline script (CSP inheritance is
  specified behaviour).
- Source: new in 2.0 (HTML: policy containers of `about:srcdoc`, `blob:` and `data:` documents)

### PLATFORM-033 — Tauri treats the frame scheme as a local page and runs its IPC script in every frame
- Status: active (shell)
- Seen in: Windows 11 (10.0.26300), Tauri 2.13.1 (wry 0.58.2), 2026-12-20
- Symptom: two Tauri behaviours that matter for any page on a custom scheme:
  - Tauri counts the pages of a registered custom scheme (`http://<scheme>.localhost` on Windows) as
    local. For local pages it checks app commands against the ACL only when the app has an ACL app
    manifest, and this app has none. A frame page that reached the IPC could call every shell command,
    `engine_connection` (the engine's URL and token) included.
  - On Windows wry adds every initialization script to every frame, whatever "main frame only" says.
    Tauri's IPC script (`__TAURI_INTERNALS__`, `window.ipc`, the invoke key in its closure) and the shell's
    scripts run inside each visual's frame, and `chrome.webview` exists there.
- Handling: nothing a visual can do reaches the IPC:
  - The custom-protocol IPC (`fetch` to `http://ipc.localhost`) is blocked by the frame's
    `connect-src 'none'`. Tauri would refuse it anyway, because a sandboxed frame sends `Origin: null`.
  - The postMessage fallback from an iframe goes to WebView2's per-frame `WebMessageReceived`, which
    neither wry nor Tauri subscribes to.
  - The frame can't navigate to the app's pages (`frame-src`), and the sandbox and
    `form-action 'none'` stop windows, forms and top navigation.
  - frame_host.rs serves only its fixed host page, never a file or app asset.
  - Keep it that way: never subscribe to frame events or frame web messages, never serve app content or
    anything a visual supplies on the frame scheme, never grant `allow-same-origin`, and never widen the
    frame's `connect-src`.
- Proof: manual QA in the built app on 2026-12-20, from inside a visual's frame over CDP:
  - `invoke('engine_connection')` and `invoke('shell_window_toggle_maximize')` got no answer, and the
    window didn't change.
  - A raw `chrome.webview.postMessage` did nothing, and `fetch('http://ipc.localhost')` failed.
  - The frame navigating itself to `http://tauri.localhost/` ended on an error page.
- Last known versions: Tauri 2.13.1, tauri-runtime-wry 2.14.0, wry 0.58.2, WebView2 159.0.4402.72
- Removal condition: Tauri checks the ACL for custom-scheme pages and wry honours main-frame-only
  scripts on Windows, or the shell stops serving a custom scheme.
- Source: tauri src/webview/mod.rs (`is_local_url`, `on_message`), wry src/lib.rs
  (`with_initialization_script_for_main_only`: "scripts are always added to subframes"), tauri
  scripts/ipc-protocol.js (falls back to postMessage)

### PLATFORM-034 — Opening a WAL database read-only still makes files beside it
- Status: obsolete (2.0 no longer reads 1.x's database: M3.33 removed the importer, decisions/0011)
- Seen in: Windows 11 (10.0.26300), Node 22.18 (`node:sqlite`, SQLite 3.50.2), 2026-12-20, while copying
  1.x's database for the import (M7.1)
- Symptom: 1.x's database is in WAL mode. Opening it with `readOnly: true` when no `-wal` file is there
  (1.x closed) creates `-wal` and `-shm` files next to it and leaves them behind: the import changes
  1.x's folder although it only reads. Reading it while 1.x runs (a `-wal` exists) leaves the database
  and the WAL byte for byte as they were; only the shared-memory index (`-shm`), which SQLite rewrites
  for every reader, changes.
- Handling: with no `-wal` beside it nobody has the database open, and the importer opens it as a
  `file:` URI with `immutable=1`: no lock, no files made. With a `-wal` it's read like any live WAL
  database, so the copy includes what's only in the WAL. If the database changed while the immutable
  copy ran (1.x started), it's copied again the live way (`openSource` in
  packages/import-v1/src/snapshot.ts).
- Proof: packages/import-v1/src/snapshot.test.ts, "copies a closed 1.x database without changing a byte
  or making a file beside it" and "copies what a running 1.x has only in its WAL, leaving the database and
  the WAL as they were" (removed with the importer in M3.33; in Git history before it).
- Last known versions: Node 22.18.0 (SQLite 3.50.2)
- Removal condition: Never (it's how SQLite's WAL mode works), unless 1.x's data stops being read. Met
  by M3.33.
- Source: new in 2.0 (SQLite: WAL mode, read-only databases; the `immutable` URI parameter)

### PLATFORM-035 — `node:sqlite`'s `backup()` fails without SQLite's error code
- Status: obsolete (nothing calls `backup()` since M3.33 removed the 1.x importer; the store's own
  backups use `VACUUM INTO`)
- Seen in: Windows 11 (10.0.26300), Node 22.18 (`node:sqlite`, SQLite 3.50.2), 2026-12-20
- Symptom: when the source is locked or damaged, the promise `backup()` returns rejects with `errcode`
  0 and the message "not an error". The importer can't tell the user whether 1.x's database is locked
  (try again) or damaged.
- Handling: the copy first starts a read transaction on the source with `BEGIN` and a query on
  `sqlite_master`. A lock or damage fails that query with SQLite's real code (5 BUSY or 6 LOCKED means
  locked, 11 CORRUPT or 26 NOTADB means damaged), and the read transaction keeps the backup's pages
  consistent (`copyOnce` in packages/import-v1/src/snapshot.ts).
- Proof: packages/import-v1/src/snapshot.test.ts, "fails as locked while another program holds 1.x's
  database, and leaves no copy" and "fails as corrupt for a damaged file and as notV1 for another
  program's database" (removed with the importer in M3.33; in Git history before it).
- Last known versions: Node 22.18.0 (SQLite 3.50.2)
- Removal condition: `backup()` rejects with the SQLite code of the step that failed.
- Source: new in 2.0 (seen in the locked-source test; Node's `sqlite.backup()`)

### PLATFORM-036 — Node 24's `backup()` refuses SQLite's `rate: -1`
- Status: obsolete (nothing calls `backup()` since M3.33 removed the 1.x importer)
- Seen in: the installed Alpha 1 beta (2026-12-21), Windows 11 (10.0.26300), the app's own Node
  24.24.0. Node 22.18 accepts the same call, so `pnpm check` passed while every 1.x import in the
  installed app failed as "couldn't be read".
- Symptom: `backup(source, path, { rate: -1 })` throws `ERR_OUT_OF_RANGE` ("The "options.rate"
  argument must be a positive integer"). SQLite itself documents a negative page count as "copy
  every page in one step".
- Handling: `copyOnce` in packages/import-v1/src/snapshot.ts passes the largest int32 instead, which
  copies every page in one step on both Node lines.
- Proof: packages/import-v1/src/snapshot.test.ts, "snapshotV1 on the app's own Node › copies 1.x's
  database" runs one copy on the bundled Node (skipped until a desktop build has fetched it); it fails
  with the RangeError when `-1` is restored (removed with the importer in M3.33; in Git history before
  it).
- Last known versions: Node 24.24.0 refuses; Node 22.18.0 accepts.
- Removal condition: none needed; the positive count works on every supported Node.
- Source: new in 2.0 (found smoke-testing the installed build).

### PLATFORM-037 — `taskkill /T` cut short orphans the rest of the tree
- Status: active
- Seen in: test runs on the PC (36 idle node processes found two days after a run on 2026-12-19);
  reproduced on 2026-12-21, Windows 11 (10.0.26300), Node 22.18
- Symptom: `taskkill /PID <pid> /T /F` finds a tree through the parent PIDs and ends the deepest
  process first and the root last (0.4 s for three processes). The Node spawner gave it 3 s, then
  ended taskkill and the root. On a busy PC taskkill hadn't got anywhere by then, so only the root
  died, and everything below it lived on with nothing left that leads to it.
- Handling: `killTree()` still waits at most 3 s, but taskkill goes on, and the root is ended only
  once taskkill is over (30 s at most). When the root is gone its PID isn't ours any more
  (PLATFORM-002), so a taskkill still running is ended. Only the Node fallback needs this:
  `mythra-spawn` ends a Job Object.
- Proof: packages/exec/src/spawner.test.ts, which never ends on the old code; and every test file, since
  `scripts/leak-guard` fails one that leaves a process behind.
- Last known versions: Windows 11 (10.0.26300)
- Removal condition: the Node fallback spawner goes.
- Source: packages/exec/src/spawner.ts

### PLATFORM-038 — A Git command outlives the engine that started it
- Status: active
- Seen in: 2.0 (M1.9's kill tests, 2026-12-21), Windows 11 (10.0.26300), Node 22.18, Git
  2.53.0.windows.1
- Symptom: The engine starts Git itself, not through `mythra-spawn`. When the engine is killed,
  Windows ends its direct children with it (Node keeps them in a kill-on-close job) but not theirs.
  A Git ended like that leaves the user's repository locked (`index.lock`), files half moved, and the
  one it was at gone. Through the launcher on the PATH (`Git\cmd\git.exe`) the real Git was a
  grandchild and lived on; since the engine starts the real one (GIT-027) it's a direct child.
- Handling: On Windows `packages/git` starts every command that may write to the user's files, index or
  branches `detached`, which keeps it out of Node's job, so it goes on and finishes: that leaves a
  whole step, which recovery knows how to put right. The few that leave nothing half done
  (`ENDS_WITH_ENGINE` in run.ts) still end with the engine. A command may still be writing when the next
  engine starts, so recovery waits for it first: `undoCutMove` for the folder's `index.lock` (up to
  10 s), `clearCutWorktree` for the lock Git holds on a worktree it's making, or on the index of one
  it's filling (up to 60 s). Every ref moves by compare-and-set, and a push or pull request is only
  ever looked up (GIT-015, GIT-026).
- Proof: apps/engine/src/kill-reopen-land.test.ts, "Land, with Git still moving the project folder's
  files", where Git is in the middle of writing a file when the engine dies; packages/git/src/land.test.ts,
  "a move cut short is undone once, after the Git still at it, and never over later edits";
  packages/git/src/worktrees.test.ts, "clears a worktree whose making was cut short, so it can be made
  again, but never commits".
- Last known versions: Windows 11 (10.0.26300), Git 2.53.0.windows.1
- Removal condition: the engine starts Git contained, and still lets the command it's at finish.
- Source: packages/git/src/run.ts, packages/git/src/land.ts, packages/git/src/cut-worktree.ts

### PLATFORM-039 — `VACUUM INTO` cut short leaves a broken file under the name it was given
- Status: active
- Seen in: a spike for M1.9 on 2026-12-21, Windows 11 (10.0.26300), Node 22.18 (SQLite 3.50.2)
- Symptom: Killed half way through copying a 246 MB database, it left a 56 MB file and a `-journal`
  beside it, which can't be opened read-only. The store's backup before a migration went straight to
  its final `.bak` name, so a cut copy looked like a backup and counted as one of the three kept: a few
  crashes in a row would have pushed every good one out.
- Handling: The copy is written as `<name>.bak.partial` and renamed once it's whole. A partial one is
  never listed or counted, and the next backup removes it (packages/core/src/store/migrate.ts).
- Proof: packages/core/src/store/crash.test.ts, "never passes the cut copy off as a backup; the next one
  is whole and removes it".
- Last known versions: Node 22.18.0 (SQLite 3.50.2)
- Removal condition: Never (SQLite documents that an interrupted `VACUUM INTO` may leave a corrupt file).
- Source: packages/core/src/store/migrate.ts

### PLATFORM-040 — Tauri's updater leaves every setup it downloads in the temp folder
- Status: active
- Seen in: Windows 11 (10.0.26300), tauri-plugin-updater 2.14.1 and 2.10.1 (1.37.3), 2026-12-21
- Symptom: the plugin writes the downloaded setup to `%TEMP%\<product>-<version>-updater-<random>\`,
  starts it and ends the app, so nobody deletes it. Every update leaves about 30 MB behind.
- Handling: a minute after its first check the app deletes the folders with its own product name
  (`sweep_downloads` in apps/desktop/src-tauri/src/updater.rs). The setup that just ran is done by then,
  and a folder still in use stays until the next start.
- Proof: by hand on the staging app (apps/desktop/README.md, "Verified on the PC for M7.5"). The drill's
  cleanup (`leftovers` in scripts/staging/app.mjs) looks for the same folders.
- Last known versions: tauri-plugin-updater 2.14.1
- Removal condition: the plugin deletes its download, or setup deletes itself.
- Source: tauri-plugin-updater src/updater.rs (`install_inner`, `make_temp_dir`)

### PLATFORM-041 — An NSIS update never removes the old version's files
- Status: active
- Seen in: Windows 11 (10.0.26300), Tauri 2.13.1's NSIS template, 2026-12-21
- Symptom: with `/UPDATE` the new setup copies its files over the old ones and never runs the old
  uninstaller, so a file the new version doesn't have stays. esbuild names the engine's chunks after
  their content, so every update would leave the last version's chunks in the program folder.
- Handling: the pre-install hook (apps/desktop/src-tauri/nsis/hooks.nsh) takes the old program files away
  once the engine has exited (PLATFORM-025), the `engine\` folder only when it holds Mythra's engine.
- Proof: `pnpm staging:drill` compares the program folder after two updates with a fresh install's.
- Last known versions: Tauri 2.13.1
- Removal condition: Tauri's template removes the previous version's files on an update.
- Source: tauri-bundler's installer.nsi (`UpdateMode` skips the reinstall page and the uninstaller)

### PLATFORM-042 — node-pty's errors reach nobody, so a closing terminal ended the engine
- Status: active
- Seen in: node-pty 1.1.0, Windows 11: once in `pnpm dev:ui` (M4.1, 2026-12-21, the CPU at 97%), then
  forced with real shells (M1.9)
- Symptom: the engine stops with an uncaught error as a terminal ends. Two ways:
  - `EPIPE` ("This socket has been ended by the other party", or "write EPIPE"). A terminal's output goes
    through a worker thread that pipes it to a socket with no error handler. One second after a shell's
    last output node-pty closes the engine's end of that socket; output that comes right then makes the
    worker fail, and nobody listens for the worker's `error`. The input pipe has no handler either.
  - `Cannot resize a pty that has already exited`. A resize asked for before the first output is kept and
    run inside the event that brings that output. When the command has ended by then, it throws there. The
    window sends its size 60 ms after it opens a terminal, so a sign-in command that failed at once could do
    this: 7 of 8 such terminals did.
- Handling: `guardPty`, called for every terminal as it starts, listens for errors of both pipes and of the
  worker (the engine logs them) and drops a resize once the shell has ended. The terminal then ends by
  itself. When its pipe broke while the shell still ran, `releaseAfterExit` closes the shell and its
  console too, which would otherwise stay until the engine ends. Not covered: Windows refusing to start
  the helper that `kill()` runs (PLATFORM-027), whose error is out of reach.
- Proof: `packages/exec/src/terminal.test.ts`, "logs a pipe that breaks, and the terminal just ends" (it
  also closes the pipe under a shell that prints) and "takes a new size for a command that ends before its
  first output is heard", both on the real node-pty.
- Last known versions: node-pty 1.1.0
- Removal condition: node-pty reports errors of its pipes and its worker to its user, and a kept resize
  can't throw.
- Source: `packages/exec/src/node-pty.ts`

### PLATFORM-043 — The box in Tauri's uninstaller deletes 1.x's data, because 2.0 has 1.x's identifier
- Status: active
- Seen in: Windows 11 (10.0.26300), Tauri 2.13.1's NSIS template, 2026-12-21
- Symptom: with "Delete the application data" ticked, or with `/DELETEAPPDATA`, the uninstaller deletes
  `%APPDATA%\<identifier>` and `%LOCALAPPDATA%\<identifier>`. The release's identifier is 1.x's,
  `com.kiwi.harness`, so that's 1.x's threads, settings, chats and sign-ins. 2.0's own data is in
  `~/.mythra`, and all of it stayed. It deletes with NSIS's `RMDir /r`, which goes through junctions: what
  they point to is emptied too.
- Handling: the pre-uninstall hook (apps/desktop/src-tauri/nsis/hooks.nsh) notes whether the box was ticked and
  then unticks it, before Tauri's code looks at it, so that code never deletes anything. If it was ticked,
  and the user says yes once more, setup's helper deletes 2.0's own folders and keys by their exact names
  (`--installer-erase`, apps/desktop/src-tauri/src/erase.rs). It doesn't follow links. The box has our own
  text (nsis/English.nsh). 2.0 keeps nothing in those two folders, its window's files included (PLATFORM-044).
- Proof: `scripts/uninstaller.test.mjs` reads the script inside the pinned Tauri CLI and fails when our hook
  no longer comes first, or when Tauri deletes something new. The tests in erase.rs keep 1.x's folders and
  what a link points to. `pnpm staging:drill` uninstalls with the box ticked, next to stand-ins for 1.x's
  data.
- Last known versions: Tauri CLI 2.13.1, NSIS 3.13
- Removal condition: the release gets an identifier that 1.x never had. (It's a continuity value, PLAN.md
  section 4.)
- Source: the generated installer.nsi (`Section Uninstall`, `$DeleteAppDataCheckboxState`)

### PLATFORM-044 — Tauri puts the window's files in the folder named after the identifier, which is 1.x's
- Status: active
- Seen in: Windows 11 (10.0.26300), Tauri 2.13.1 with WebView2, 2026-12-21
- Symptom: WebView2 keeps its caches and the page's `localStorage` in `%LOCALAPPDATA%\<identifier>\EBWebView`
  unless it's told otherwise. The release's identifier is 1.x's, so 2.0's window opened 1.x's folder. Both apps'
  pages are `http://tauri.localhost`, so they had one storage as well. No part of the folder was 2.0's alone, and
  the uninstaller couldn't delete what 2.0 had in it.
- Handling: `window_files` (apps/desktop/src-tauri/src/paths.rs) names a folder beside the data root,
  `~/.mythra/code-window`. The window gets it through the builder's `data_directory` (chrome.rs), and the
  uninstaller's helper deletes the same one. The beta, dev and perf builds stay with Tauri's folder, because no 1.x
  ever had their identifiers.
  - Not with `dataDirectory` in tauri.conf.json: Tauri reads that as a path below
    `%LOCALAPPDATA%\<window label>`, so it would be `%LOCALAPPDATA%\main\…`.
  - Not with Tauri's `profile_identifier`: on Windows that's a second profile inside the same folder, 1.x's.
  - Not inside the data root: the engine sets the permissions of everything in there at every start
    (`mythra-spawn --secure-dir`), just when WebView2 starts too.
  - On the Mac, WebKit keeps the storage by bundle identifier. `profile_identifier` gives the release and staging
    one of their own there (chrome.rs), which macOS has had since 14. On 13 they share 1.x's.
- Proof: the tests in paths.rs and erase.rs, and `scripts/uninstaller.test.mjs`. `pnpm staging:drill` updates a real
  1.37.3 to 2.0 and checks that 2.0's window uses its own folder, that nothing in 1.x's two folders changes from
  then on, and that the uninstaller's box deletes 2.0's.
- Last known versions: Tauri 2.13.1, wry 0.58.2
- Removal condition: the release gets an identifier that 1.x never had. (It's a continuity value, PLAN.md
  section 4.)
- Source: tauri src/manager/webview.rs (the default) and src/webview/mod.rs (the config's `dataDirectory`)

### PLATFORM-045 — WebView2 brings a browser's menu, keys and language, and its docs differ from what it does
- Status: active (shell)
- Seen in: Windows 11 (10.0.26300), WebView2 159.0.4402.72, 2026-12-22; WKWebView, macOS 27.0.1, 2026-12-24
- Symptom: Right-clicking offers Back, Refresh, Save as, Print, More tools and Inspect, and Ctrl+P, Ctrl+R or F12 work
  as in Edge. `ContextMenuRequested` can filter the menu, but:
  - The names aren't all as documented: a suggestion is `spellcheck` (the docs say `spellCheck`), and copying a
    link's address is `copyLinkLocation`.
  - Any `<canvas>` counts as an image, so it offers Save image as and Copy image too.
  - A misspelled word always has three `spellcheck` items with empty labels. WebView2 fills them in later and
    shows only the ones it has a suggestion for, so none may show.
  - There's no "Add to dictionary", and no API for the dictionary.
  - The checker is Windows' own (`ISpellChecker`), but its language is the browser's. wry sets that from the
    Windows display language, so on a French PC the menu is French and English prose is all underlined.
- Handling: `browser.rs` keeps the items on a short list, by name in any case, and shows no menu when nothing
  enabled is left. It adds "Add to dictionary" after the suggestions, which calls Windows' `ISpellChecker::Add`
  for en-US. `browser_accelerator_keys(false)` turns the keys off as a whole, and `AcceleratorKeyPressed` lets
  Ctrl+F and F3 through, and F12 in a debug build. `--lang=en-US` in `BROWSER_ARGS` (mode.rs) wins over wry's
  language, also with a profile made in another one.
  - An added word stays underlined until the next edit near it.
  - Text put in by the page, such as a restored draft, isn't checked until the user types in it.
  - A PC without Windows' English (US) spelling files hasn't been tried. Expect no underlines there.
  - WKWebView has the same trouble: Reload, Look Up, Translate, Share, Services and more. wry has no hook, so
    `mac/web_view.rs` gives wry's class AppKit's `willOpenMenu:withEvent:` and keeps a short list, by WebKit's
    identifiers and, for the items it gives none, by their numbers. Its browser keys come from the menu bar, which
    has none of them. Spelling is the Mac's own, in the languages of System Settings: `--lang` means nothing there.
  - AppKit also opens a menu with nothing left in it: none is seen, and the app waits in it for the next click, so
    even quitting hung (54 s once). Such a menu is closed the moment it's open.
- Proof: the tests in browser.rs, with the menus as WebView2 159 filled them, and in mac/web_view.rs; `scripts/spelling.test.mjs`; by
  hand in a build with its own identity: each menu, a suggestion picked, undone and redone, an added word, the
  keys, and `--lang` with `fr`, `de-DE` and `en-US`.
- Last known versions: WebView2 159.0.4402.72, wry 0.58.2, Tauri 2.13.1
- Removal condition: Never.
- Source: Microsoft's reference for `ICoreWebView2ContextMenuItem` and
  `ICoreWebView2AcceleratorKeyPressedEventArgs2`; wry src/webview2/mod.rs (`set_language`)

### PLATFORM-046 — `npm install -g` updates the copy under npm's own prefix, not the one that runs
- Status: active
- Seen in: npm's documentation of `prefix`; two Codex installs side by side on this PC (2026-12-22)
- Symptom: A global install goes to the prefix of whichever npm is first on PATH, which a version manager or a second
  Node moves. The update then succeeds, and the program Mythra runs stays the old one. A prefix under Program
  Files (or `/usr/local` on some Macs) needs administrator rights.
- Handling: Take the prefix from the running program's real path and set `npm_config_prefix` for the child. The
  engine's own `NPM_CONFIG_*` never reach it (PLATFORM-023). A folder the user may not change gets no button, but
  the command to run by hand. Program Files counts as one on Windows, where Node can't read the permissions.
- Proof: `apps/engine/src/features/program-updates.test.ts`, "has npm update the copy that runs", with a fake npm on
  PATH; `packages/provider-codex/src/updates.test.ts` for Program Files, pnpm and the prefix.
- Last known versions: npm 11
- Removal condition: Never.
- Source: `packages/provider-kit/src/updates.ts`

### PLATFORM-047 — A window the engine opens stays behind Mythra
- Status: active (shell)
- Seen in: Windows 11 (10.0.26300), Cursor from "Open in editor", 2026-12-22
- Symptom: The editor opens behind Mythra, or only its taskbar button flashes, so it looks like nothing happened.
  Windows lets a program take the foreground only if it's in front itself, was started by the one in front, or
  got permission from it. The engine is a background process, so what it starts has none. An editor or browser
  that already runs is asked by the new copy to show the window, and that copy has no permission to pass on.
- Handling: Just before a call that opens a window (`apps/web/src/data/foreground.ts`), the web view has the shell call
  `AllowSetForegroundWindow(ASFW_ANY)`, and the shell does the same before each program it starts itself
  (open.rs). The permission ends at the user's next click or key press in another program, so an editor that
  takes long to start while the user works on can still open behind. Other systems need nothing: `open` on the
  Mac activates the program.
- Proof: `apps/web/src/data/foreground.test.ts` for the order. Not reproduced outside the app: in a script,
  Explorer came to the front with and without the permission, so check it with an editor in the desktop build.
- Last known versions: Windows 11 (10.0.26300)
- Removal condition: Never.
- Source: Microsoft's reference for `AllowSetForegroundWindow` and `SetForegroundWindow`

### PLATFORM-048 — WebView2 calls a window nobody can see visible, and one behind others focused
- Status: active
- Seen in: the dev build, where Morgan found the welcome scene already over (2026-12-23)
- Symptom: With Tauri's window minimized, covered or hidden, `document.visibilityState` stays `visible`,
  `visibilitychange` never fires and `requestAnimationFrame` keeps its full rate. A window that opens behind another
  program has `document.hasFocus()` true and gets Tauri's `Focused(true)`, since wry gives the web view the focus as it's
  made. When the user then comes to it, no `focus` event follows. So a page can't tell whether it's being looked at.
- Handling: The shell asks Windows for the foreground window (`front.rs`) at each `EVENT_SYSTEM_FOREGROUND` and
  each focus or size change of its own, and tells the page (`ShellWindowState.inFront`). Windows can announce the
  change before `GetForegroundWindow` agrees and then stay silent, so it's asked again 100 and 500 ms later. It does the
  same to a window that opens behind another program: announced at once, silent when the user gets to it (4 to 9 s
  later, measured on 2026-12-23). So while the last window announced is ours and isn't in front, it's asked every 250 ms. The page uses
  `followFront` (`apps/web/src/frame/front.ts`) for what should wait until it's seen, and
  takes a press or a key in the page as proof that the user is there. A browser gets both right.
- Proof: `apps/web/src/brand/welcome-scene/watched.test.tsx` and the test in `front.rs`. By hand in a debug shell with its own identity: opened
  behind another program, minimized, restored, beside another window, and brought back with a real click. The
  update drill checks an installed app that opened behind another program (`scripts/staging/drawn.mjs`).
- Last known versions: WebView2 159.0.4402.72, wry 0.58.2, Tauri 2.13.1, Windows 11 (10.0.26300)
- Removal condition: The page's own visibility and focus are right in all of these cases.
- Source: wry src/webview2/mod.rs (`MoveFocus` when the web view is made; minimizing leaves `IsVisible` alone)

### PLATFORM-049 — The first start of a new program waits for the virus scanner
- Status: active (Windows)
- Seen in: Windows 11 (10.0.26300) with Defender on, claude.exe 2.1.357 (328 MB) and codex.exe 0.180.0 (412 MB),
  2026-12-23
- Symptom: The first `--version` of a fresh copy took 7 to 11 s for Claude Code and 4 to 11 s for Codex; the next ones
  well under a second. Mythra's own limits are 10 s and 3 s, so right after an update the new version could
  read as "no longer starts". Without `mythra-spawn` the wait is inside `spawn()` and stops the whole engine;
  with it, only the helper waits.
- Handling: The look after an update gives the program 60 s to answer (`DetectContext.startMs`). Everything else
  keeps the short limits.
- Proof: `packages/provider-codex/src/updates.test.ts` (the limit reaches the start);
  `apps/engine/src/features/program-updates.test.ts` (a new version with a slow first start). The times were measured
  by hand on copies in a temp folder.
- Last known versions: Windows 11 (10.0.26300)
- Removal condition: Never.
- Source: `apps/engine/src/features/program-updates.ts`

### PLATFORM-060 — One file Git can't hold stops `git add -A` for the whole folder
- Status: active
- Seen in: Windows 11 (10.0.26300), Git 2.53.0.windows.1, 2026-12-23
- Symptom: `> nul` in Git Bash, which agents use, makes a real file called `nul`. Git can't open it: `add -A` ends with
  `error: short read while indexing nul` and `fatal: adding files failed`. The same goes for `aux`, `con.txt`, `com1` and
  names that end in a dot or a space. On every system, a folder where somebody ran `git init` and never committed does
  it too (`does not have a commit checked out`). Each snapshot failed from then on, so the thread silently
  had no Receipt, no Undo and nothing to Keep, and the worktree counted as changed for good.
- Handling: Snapshots use `add -A --ignore-errors` and accept its exit code 1 only when each file it left out is one of
  these. Any other file that couldn't be read still fails the snapshot, since it would look deleted. An untracked `nul`
  isn't a change (`readStatus`). A snapshot that fails is in the engine's log, and the thread says so.
- Proof: `packages/git/src/snapshots.test.ts`, "leaves out only what Git can never hold, so one such file doesn't cost
  every snapshot" and "goes on when another Git was storing the same new file, and fails at once on anything else".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Git skips such files by itself.
- Source: `packages/git/src/add-all.ts`, `packages/git/src/repo.ts`

### PLATFORM-061 — A worktree that is in use is deleted halfway
- Status: active
- Seen in: Windows 11 (10.0.26300), 2026-12-23
- Symptom: With a program running in a folder inside a worktree (PLATFORM-028 is about Mythra's own), deleting the
  worktree fails at that folder, after most files, `.git` among them, are gone. The next try found no worktree there,
  dropped Git's registration and reported it removed, while the rest stayed on disk where nothing lists it.
- Handling: `deleteWorktreeFolder` deletes `.git` last. When something can't be deleted, it puts `.git` back and has Git
  write the tracked files that are gone (`checkout-index -a`), so the worktree is clean and whole and a later try
  removes it. Ignored files such as `node_modules` can be gone by then. The error says to close the program. A
  folder that has lost its `.git` but not its files is only removed when the user discards what's in it. Renaming the
  folder first was no way out: Windows refuses that also for an open file or a watcher, with which deleting works.
- Proof: `packages/git/src/worktrees.test.ts`, "leaves a worktree whole when a program still runs in it, so it can be
  removed later". After Land it's one more reason the worktree was kept: `apps/engine/src/features/land.test.ts`,
  "keeps the attempt when a terminal holds its lease, or it has uncommitted work, or can't be removed, and says why".
- Last known versions: Windows 11 (10.0.26300)
- Removal condition: Never.
- Source: `packages/git/src/disk.ts`, `packages/core/src/land/cleanup.ts`

### PLATFORM-062 — An editor's Git has the index for a moment
- Status: active
- Seen in: Git 2.53.0.windows.1, 2026-12-23
- Symptom: Editors run Git in the project folder all the time, and one that writes the index has `index.lock` meanwhile.
  Land then failed, and told the user that uncommitted changes of theirs were in the way (`…/index.lock`).
- Handling: A command that writes the index is run again for up to 3 s when Git refused because of that file, since
  it did nothing then (`onceIndexIsFree`). The time counts from when the file was made, so one a dead Git left long
  ago isn't waited for. Where a checkout that outlived the engine may have it (PLATFORM-038), the wait is up to 10 s
  whatever its age, unless it's older than any checkout may take. After that the error is `index-locked`, and names the file.
  Mythra deletes the lock only when the user asks it to (PLATFORM-063).
- Proof: `packages/git/src/land.test.ts`, "another Git command that has the index is waited for, and never reported as
  the user's changes".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Never.
- Source: `packages/git/src/index-lock.ts`

### PLATFORM-063 — A Git command that was stopped leaves `index.lock` behind for good
- Status: active
- Seen in: Git 2.53.0.windows.1, 2026-12-23
- Symptom: Git makes `index.lock` when it's about to write the index, and nothing deletes it when that Git is ended or
  the computer goes off. From then on every command that writes the index fails there: Land stops, Keep can't bring the
  index up to date, a plan's tick isn't committed, and the user's own Git says `File exists`.
- Handling: Where the lock stopped something, the record or error names it (`lock`) and the UI offers Remove lock
  (`git.removeLock`). `removeStaleLock` takes only an `index.lock` of that repository or one of its worktrees, at least
  5 s old, and only when no Git command may hold it (PLATFORM-064). It looks at the file again right before it deletes
  it, and never ends a process. Git's file watcher (`fsmonitor--daemon`) doesn't count: it runs all the time and
  never writes the index.
- Proof: `packages/git/src/stale-lock.test.ts`; `apps/engine/src/features/land-locks.test.ts`, "stops on a lock a dead Git
  left, which goes when asked, but never while a Git runs there; then it lands".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Never.
- Source: `packages/git/src/stale-lock.ts`, `packages/core/src/engine/index-lock.ts`

### PLATFORM-064 — Windows doesn't say which folder a program runs in
- Status: active
- Seen in: Windows 11 (10.0.26300), 2026-12-23
- Symptom: `Win32_Process` has a program's command line and start time, but not its working folder. Most Git commands
  name no folder, so nothing shows that one runs in a given repository.
- Handling: A command whose line names the repository counts as in use. One that names another folder (`-C`, absolute)
  doesn't. One that names none counts only when it started before the lock was last written: a later one can't
  have made it. When the list can't be read, the lock stays. On macOS `lsof` gives the folder.
- Proof: `packages/git/src/stale-lock.test.ts`, both tests.
- Last known versions: Windows 11 (10.0.26300)
- Removal condition: `mythra-spawn` can read a program's working folder.
- Source: `packages/git/src/git-processes.ts`, `packages/git/src/stale-lock.ts`

### PLATFORM-065 — A repository inside the project is in no snapshot
- Status: active
- Seen in: Git 2.53.0.windows.1, 2026-12-23
- Symptom: For a submodule, or a folder somebody ran `git init` or `git clone` in, `git add -A` records only the commit
  it's at (nothing at all without one). A turn that edits files in there leaves the tree as it was: the Receipt showed
  no change, and Undo left the edits without a word.
- Handling: A turn's snapshots list these folders from the index they just filled (`gitlinks` looks for the mode's bytes,
  so a project without one runs no extra command). For at most 16 of them, one `git status` at each end of the turn sums up
  the commit and the changed files with their sizes and times. The Receipt names those that differ
  (`Receipt.nestedRepos`). Repositories in ignored folders are left out, as ignored files are (GIT-011). Nothing is
  said for a turn during which the engine stopped, since the first sum is only in memory.
- Proof: `packages/git/src/nested.test.ts`; `apps/engine/src/features/undo.test.ts`, "names on the Receipt the
  repository in the project that the turn changed, and only then".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Snapshots also take the repositories inside a checkout.
- Source: `packages/git/src/nested.ts`, `packages/core/src/engine/turn-snapshots.ts`

### PLATFORM-074 — A lock that blocks Keep's index update leaves the kept work staged for removal
- Status: active
- Seen in: Git 2.53.0.windows.1, 2026-12-23
- Symptom: Keep moves the branch to its commit first and updates the index after. With an `index.lock` left behind
  (PLATFORM-063) the second step fails: HEAD has the kept files, the index still has them as before, and the
  working tree is right. `git status` shows the opposite of the kept changes as staged, so a plain `git commit` undoes
  them. Removing the lock doesn't change that. Land has no such state: it moves the index and the files first, and
  the branch only when that worked, so a lock stops it with nothing changed.
- Handling: Keep's notice carries `unfinishedKeep`, and once the lock is gone the UI offers Finish Keep there and on
  the Receipt (`attempt.finishKeep`). `finishKeep` refuses when HEAD no longer has the commit. It sets a file's entry only when
  HEAD has that file as kept and the index has it as it was when Keep was blocked; it says how many it left.
- Proof: `packages/git/src/finish-keep.test.ts`; `apps/engine/src/features/land-locks.test.ts`, "finishes a Keep whose index a
  lock blocked, once asked, so a commit no longer undoes the kept work".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Never.
- Source: `packages/git/src/finish-keep.ts`, `packages/core/src/engine/finish-keep.ts`

### PLATFORM-075 — A key sent by a program can come without its `code`
- Status: active
- Seen in: Edge 159.0.4402.78 on Windows 11 (10.0.26300), the engine of WebView2, 2026-12-23
- Symptom: Chromium takes a key event's `code` from the scan code. A program that sends only the virtual key
  (`keybd_event` or `SendInput` with scan code 0, as macro and remote-control tools may) gives `key: "b"` with
  `code: ""`. Shortcuts matched on `code` did nothing (Ctrl+B, Ctrl+K, dictation) while Esc, matched on `key`, worked.
- Handling: `codeOf` works out the code from `key` when there is none, for every shortcut and the dictation key.
- Proof: `apps/web/src/frame/keys.test.tsx`, "keeps the peeked sidebar open, and does nothing under a dialog that must
  be answered" (its last step).
- Last known versions: Edge 159.0.4402.78
- Removal condition: Never.
- Source: `apps/web/src/ui/keys.ts`, `apps/web/src/composer/voice/text.ts`

### PLATFORM-096 — A Git that was just stopped can still hold files in its folder
- Status: active
- Seen in: Git 2.53.0.windows.1 on Windows 11 (10.0.26300), 2026-12-23
- Symptom: After a clone is cancelled its processes are gone, but for a moment Windows can still refuse to delete a
  file one had open (`EBUSY`, `EPERM`), so half a clone would stay in the user's folder.
- Handling: Removing the folder tries again up to 10 times, a little later each time. Only a folder the command
  made, or found empty, is cleared.
- Proof: `apps/engine/src/features/remotes.test.ts`, "stops a clone when asked, and removes its folder".
- Last known versions: Windows 11 (10.0.26300)
- Removal condition: Never.
- Source: `packages/core/src/remotes/projects.ts`

### PLATFORM-097 — WebView2 can't open a window while the last one's browser process still has the folder
- Status: active
- Seen in: Windows 11 (10.0.26300), WebView2 159.0.4402.78, Tauri 2.13.1, 2026-12-23 (`pnpm desktop:dev`, 4 s after a merge
  made Tauri rebuild and restart the app)
- Symptom: WebView2's browser process is one of its own. It holds `EBWebView\lockfile` in the window's folder and outlives
  the app that started it, usually for less than 0.1 s, longer on a busy PC. An app that starts meanwhile gets `failed to
  create webview … HRESULT(0x800700AA) "The requested resource is in use."` within 0.2 s. Tauri then panics in its setup,
  so the app is gone; an installed build has no console to say why. Every build can meet this: the restart
  after an update, quitting and opening again, and a crashed window coming back (PLATFORM-021).
- Handling: `when_free` (held.rs) tries again on this error only, after 0.1 s and then up to 1 s apart, for at most 20 s.
  shell.log says that the window waits and how long it did. Later tries stay hidden until one works, as each makes the
  window around the web view first.
- Proof: the test in held.rs. By hand, with the real shell in an identity of its own: another program holding `lockfile`
  gave exactly this error and exit code 101 before the fix; with it, the window opened once the file was let go after 5 s.
  Killing and restarting the shell 20 times in a row on a quiet PC didn't bring it on.
- Last known versions: WebView2 159.0.4402.78, wry 0.58.2
- Removal condition: wry or WebView2 waits for the folder itself.
- Source: `apps/desktop/src-tauri/src/held.rs`, `apps/desktop/src-tauri/src/chrome.rs`

### PLATFORM-098 — WebView2 suspends Web Audio on first launch
- Status: active
- Seen in: Windows 11, WebView2 159.0.4402.78, 2026-12-24
- Symptom: On a fresh profile, before any user gesture, a new AudioContext stays suspended at zero and an audio
  element's play() rejects with NotAllowedError. The welcome played that way until it waited for a click (I9). That
  click is a gesture, so the welcome no longer depends on this.
- Handling: Set `--autoplay-policy=user-gesture-required` in the Windows shell. This lets the top-level
  page use Web Audio. Media elements and sandboxed frames still need a gesture. The more permissive
  `no-user-gesture-required` also starts audio in the sandbox.
- Proof: In a fresh WebView2 profile, before any input, decode the welcome mix and start a buffer
  source. Check that currentTime advances in the main page and stays zero in a sandboxed
  allow-scripts iframe. Both stayed at zero with the old arguments. With the new arguments the main
  context ran and the iframe stayed suspended even after resume(). See also `watched.test.tsx` for
  the separate check that playback waits until the user sees the window. `pnpm staging:drill` checks the
  installed build: Windows' volume mixer shows sound from the app's processes, once the prompt is pressed.
- Last known versions: WebView2 159.0.4402.78. WKWebView on macOS 27.0.1 needs nothing: Web Audio runs on first
  launch, before any input
- Removal condition: The default settings let the welcome play on first launch without enabling audio in frames.
- Source: `apps/desktop/src-tauri/src/mode.rs`, `apps/web/src/brand/welcome-scene/soundtrack.ts`

### PLATFORM-099 — macOS has no Job Object
- Status: active
- Seen in: macOS 27.0.1 (Apple silicon), 2026-12-24
- Symptom: Nothing ends a program's descendants with it. A process group doesn't hold one that starts a session of its
  own (`setsid`, Node's `detached: true`), and nothing ends when the process that started the tree is killed.
- Handling: `mythra-spawn` keeps the list of descendants itself. The kernel says when one of them forks (kqueue,
  `NOTE_FORK`), and the helper then looks at its children. When the program ends, the engine goes or the helper is
  asked to end, it ends every one it knows, each checked by PID and start time.
  - A process that forks and exits before the helper has looked, whose child also starts a session, gets away. That
    is a program making itself a daemon on purpose.
  - The helper can't hear SIGKILL. If someone kills it that way, the tree stays.
- Proof: the tests of `mythra-spawn`, and `apps/engine/src/kill-*.test.ts` on a Mac.
- Last known versions: macOS 27.0.1
- Removal condition: macOS gets a container that ends with its owner.
- Source: apps/desktop/mythra-spawn/src/{tree,unix}.rs; `man kqueue`

### PLATFORM-100 — macOS tells only the parent how a process ended
- Status: active
- Seen in: macOS 27.0.1 (Apple silicon), 2026-12-24
- Symptom: The shell starts the engine through a helper that has exited by then, so the engine isn't its child and its exit
  code can't be read. "Another engine has the lock" looked like a crash, and the shell gave up although the other
  engine was fine.
- Handling: `Owned::exit_code` says `EXIT_UNKNOWN`. When the start ended that way and `engine.json` names a live engine, the
  shell looks again instead of failing.
- Proof: the tests in process.rs; two starts of the app at once.
- Last known versions: macOS 27.0.1
- Removal condition: Never.
- Source: apps/desktop/src-tauri/src/{process,bootstrap}.rs

### PLATFORM-101 — Quit from the menu bar or the Dock ends a Mac app at once
- Status: active
- Seen in: macOS 27.0.1 (Apple silicon), 2026-12-24
- Symptom: Tauri's default menu has AppKit's own Quit and Close Window, and the Dock's Quit goes straight to
  `terminate:`. The app was gone without asking about the agents at work, and its engine went on without it.
- Handling: The app builds its own menu bar (`mac/menu.rs`), whose Quit and Close go the way the window's button goes. The
  editing items have to stay in it: ⌘C and ⌘V reach a text field only through the menu bar. For the Dock and other
  programs, `mac/quit.rs` adds `applicationShouldTerminate:` to tao's delegate, which has none. A logout, restart or
  shutdown (the quit event has a reason, `why?`) isn't held up.
- Proof: by hand: Quit in the Dock and `NSRunningApplication.terminate`, twice each. The app and its engine were gone.
- Last known versions: macOS 27.0.1, tao 0.38.0, Tauri 2.13.1
- Removal condition: tao has a hook for `applicationShouldTerminate:`.
- Source: tao src/platform_impl/macos/app_delegate.rs; tauri src/menu (`Menu::default`)

### PLATFORM-102 — Some Windows shortcuts are the system's or a text field's on a Mac
- Status: active
- Seen in: macOS 27.0.1 (Apple silicon), 2026-12-24
- Symptom: With Ctrl → ⌘ and Alt → ⌥, ⌘Space is Spotlight, ⌘` goes to the app's next window, and ⌥← moves the caret by a
  word. A laptop's F5 is dictation unless the user holds fn.
- Handling: `ON_MAC` in `apps/web/src/ui/keys.ts` names the Mac's own key for each: ⌘R and ⇧⌘R, ⌘[ and ⌘], ⌃` and ⌃Space
  ([keyboard.md](../design/system/keyboard.md#on-a-mac)). Keycaps come from the same table.
- Proof: `apps/web/src/ui/keys.test.ts`.
- Last known versions: macOS 27.0.1
- Removal condition: Never.
- Source: Apple's list of Mac keyboard shortcuts

### PLATFORM-103 — Tauri signs only the app, with one set of entitlements for every program in it
- Status: active
- Seen in: macOS 27.0.1 (Apple silicon), 2026-12-24
- Symptom: Apple refuses to notarize an app with an unsigned native file inside, and Tauri leaves what's in Resources alone
  (`.node` files, `spawn-helper`). It also gives the app's entitlements to each program, so the engine's
  `allow-jit` and the window's microphone would go to all of them.
- Handling: `apps/desktop/scripts/macos-sign.mjs` signs from the inside out with the hardened runtime: the native files and
  `mythra-spawn` with no entitlement, Node with only `com.apple.security.cs.allow-jit`, the app with only
  `com.apple.security.device.audio-input`. A signature for this Mac only (`-`) has no team, and the hardened runtime
  then refuses the native modules, so such a build goes without it. notarytool gets the password on its input:
  arguments can be read by every program on the Mac.
- Proof: notarized (`Accepted`), stapled, and `spctl` says `source=Notarized Developer ID`; the engine starts with a PATH
  that has no Node.
- Last known versions: macOS 27.0.1
- Removal condition: Tauri can sign nested programs each with their own.
- Source: PLAN.md M0.9; tauri-bundler src/bundle/macos/sign.rs

### PLATFORM-104 — What cargo strips can't always be loaded on macOS 27
- Status: active
- Seen in: macOS 27.0.1 (Apple silicon), 2026-12-24
- Symptom: With `strip` in the release profile, rustc runs its own strip tool. The system's loader refused some of the
  results, procedural macros included, so the build itself failed.
- Handling: `cargoEnv` (scripts/cargo-env.mjs) turns stripping off on a Mac, and `macos-sign.mjs` strips our programs with
  Apple's `strip` before it signs them.
- Proof: a clean release build on the Mac.
- Last known versions: macOS 27.0.1
- Removal condition: a release build with cargo's own strip loads its macros.
- Source: scripts/cargo-env.mjs

### PLATFORM-105 — node-pty's `spawn-helper` isn't executable in its npm package
- Status: active
- Seen in: macOS 27.0.1 (Apple silicon), 2026-12-24
- Symptom: No terminal opens: `posix_spawnp failed`. The package leaves the executable bit off the program that starts each shell.
- Handling: `packages/exec/src/node-pty.ts` sets the bit when it loads node-pty from `node_modules`, and `desktop.mjs` when it
  stages the packaged engine, whose files are signed and never changed afterwards.
- Proof: `packages/exec/src/terminal.test.ts` on a Mac.
- Last known versions: macOS 27.0.1
- Removal condition: the package has the bit set.
- Source: node-pty's npm package, prebuilds/darwin-arm64

### PLATFORM-106 — Finder leaves a `.DS_Store` in every folder it opens
- Status: active
- Seen in: macOS 27.0.1 (Apple silicon), 2026-12-24
- Symptom: Show in Finder puts a `.DS_Store` in the project. In a repository that doesn't ignore it, that's a changed file:
  the Receipt went stale at once, and Keep would have committed it.
- Handling: On a Mac the Git commands that look for untracked files (add, check-ignore, grep, ls-files, status) read a copy of
  the user's own ignore file with `.DS_Store` before it (`packages/git/src/finder-files.ts`). A relative `core.excludesFile` is read from the checkout, as Git does. The user's settings
  aren't changed, a rule of theirs or the project's can still take it back in, and a tracked one stays tracked.
- Proof: `packages/git/src/run.test.ts`; by hand: Show in Finder, then the Receipt and Keep.
- Last known versions: macOS 27.0.1
- Removal condition: Never.
- Source: packages/git/src/{finder-files,run}.ts

### PLATFORM-107 — Nothing on a Mac asks a running app to quit without asking its user
- Status: active
- Seen in: macOS 27.0.1 (Apple silicon), 2026-12-24
- Symptom: `--installer-drain` asks the shell to quit through a named Windows event. On a Mac that did nothing: the shell
  stayed and started a new engine as soon as the drained one exited. AppKit's `terminate` would ask the user about agents
  the caller has already asked about.
- Handling: a distributed notification, `<identifier>.quit-for-setup` (`apps/desktop/src-tauri/src/mac/setup.rs`), delivered at once,
  also to an app in the background. The drain waits for the shells' processes to end, because a running program's file
  can be replaced on a Mac and so says nothing.
- Proof: by hand: `--installer-drain <identifier> wait 30 <any path>` on an open app exits 0, with shell and engine gone.
  `pnpm staging:drill` on a Mac does it before every removal.
- Last known versions: macOS 27.0.1
- Removal condition: Never.
- Source: Mythra Work 0.3.0, which runs both `--installer-` flags before it updates or removes the app

### PLATFORM-108 — A message box without a window isn't the app's own on a Mac
- Status: active
- Seen in: macOS 27.0.1 (Apple silicon), 2026-12-24
- Symptom: tauri-plugin-dialog gives a message without a parent to `CFUserNotification`: another process shows it, without the
  app's icon, and it can end up behind the app it's about.
- Handling: `message` in `apps/desktop/src-tauri/src/tray.rs` makes the app's window the parent on a Mac, so the question is a
  sheet on it. The one message without a window (`revive.rs`) stays as it is.
- Proof: `pnpm staging:drill` on a Mac answers the update's and the running work's questions on that sheet.
- Last known versions: macOS 27.0.1, tauri-plugin-dialog 2, rfd 0.16
- Removal condition: the dialog without a parent is an alert of the app's own.
- Source: rfd src/backend/macos/message_dialog.rs

### PLATFORM-109 — After an update, a Mac app comes back behind the other windows
- Status: active
- Seen in: macOS 27.0.1 (Apple silicon), 2026-12-24
- Symptom: Tauri's `restart` opens the new version with `open -g`, in the background. After "Update and restart" the window
  was gone, and the new one lay behind whatever else was open. 1.x's own update to 2.0 does this too, and can't be changed.
- Handling: `apps/desktop/src-tauri/src/mac/reopen.rs` leaves a small shell command behind that waits for the app's process to
  end and then opens the app in front. If it can't be started, Tauri's restart is used.
- Proof: `pnpm staging:drill` on a Mac says for each update whether the window opened in front.
- Last known versions: macOS 27.0.1, Tauri 2.13.1
- Removal condition: Tauri's restart opens the app in front.
- Source: tauri src/process.rs, `restart_macos_app`

### PLATFORM-110 — A window that was hidden comes back without the dot on its taskbar button
- Status: active
- Seen in: Windows 11 (10.0.26300), 2026-12-24
- Symptom: Windows makes a new taskbar button each time a hidden window is shown (`TaskbarButtonCreated`), and an overlay
  icon belongs to the button. After the app came back from the tray, the dot for what waits for the user was gone, or had
  never been there if the count changed meanwhile: `SetOverlayIcon` on a hidden window answers S_OK and does nothing.
- Handling: `show_main` in `apps/desktop/src-tauri/src/tray.rs` sets the dot again right after showing the window. An
  Explorer that restarts makes new buttons too; the dot then comes back with the next change or when the window is shown.
- Proof: by hand, with a small window of its own and pictures of its button: marked, the dot is there; hidden and shown, it's
  gone; marked while hidden and then shown, it isn't there; marked right after showing, it is.
- Last known versions: Windows 11 (10.0.26300), tao 0.38.0
- Removal condition: tao or Tauri sets the overlay again on `TaskbarButtonCreated`.
- Source: tao src/platform_impl/windows/window.rs, `set_overlay_icon`

### PLATFORM-111 — xterm keeps an old height when it's resized before it knows it's on screen
- Status: active
- Seen in: xterm.js 6.0.0, Edge/Chrome on Windows 11 (10.0.26300), 2026-12-24
- Symptom: xterm stops drawing while it's off screen, and learns from an `IntersectionObserver` that it's back. Resized
  before that, it scrolls by its old height: a terminal whose tab was hidden while the drawer got shorter came back some
  rows above its prompt, and typing didn't bring the prompt into view.
- Handling: `TerminalHost` in `apps/web/src/drawer/terminals.ts` watches the same element with an observer made after
  xterm's, so it hears later in the same step, and fits the terminal only from then on.
- Proof: `apps/web/src/drawer/terminals.test.tsx`, "is fitted only once it's on screen". By hand: print 300 lines in one
  terminal, go to another, make the window smaller, go back.
- Last known versions: xterm.js 6.0.0
- Removal condition: xterm works out its height again when it's drawn after a resize it held back.
- Source: xterm.js src/browser/Viewport.ts (`_sync`), src/browser/services/RenderService.ts

### PLATFORM-112 — Opened again after Quit › Wait, the app was silent for a minute and wouldn't close
- Status: active
- Seen in: Windows 11 (10.0.26300), 2026-12-24
- Symptom: after Quit › Wait the old engine goes on until its agents are done, and there's one engine at a time. A
  shell started meanwhile waited up to 60 s for it, holding the lock on its engine: the page loaded with no reason
  given, then said "Lost the engine". Closing the window took that lock too, so nothing happened until the old
  engine was gone (17.8 s in the test), and by then the shell had started a new engine it was about to leave behind.
- Handling: the shell waits for as long as that engine answers `/admin/status`, and tells the page what for
  (`ShellEngineWait`, `apps/desktop/src-tauri/src/waiting.rs`). An engine that answers nothing for 10 s is said to be
  unresponsive, and is asked again. A start has a lock of its own (`Engine::starting`), and quitting ends the wait
  before it takes that lock. The old engine is told nothing, unless the user confirms the banner's Stop them: then it
  gets `drain(stop)`, or an agent waiting for an answer would hold the app up for an hour.
- Proof: `waiting.rs`'s tests, `apps/web/src/frame/EngineBanner.test.tsx` and `apps/engine/src/lifecycle.test.ts`. By hand, with the real window and an
  engine draining with two agents at work: the reason is there about 1 s after opening, closing takes under 0.1 s and
  the old engine goes on, and the app goes on by itself when that engine ends. With that engine's process frozen for
  20 s: "doesn't answer", then the count again.
- Last known versions: Windows 11 (10.0.26300), Tauri 2.13.1
- Removal condition: Never.
- Source: the reconnect bug hunt of 2026-12-24
