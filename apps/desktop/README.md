# apps/desktop

The Tauri 2 shell and the `mythra-spawn` helper, built to the recipes in
[0001](../../docs/decisions/0001-engine-stack.md). See
[PLAN.md section 2](../../docs/rebuild/PLAN.md#2-architecture) and
[lifecycle.md §10](../../docs/spec/lifecycle.md#10-engine).

```
Cargo.toml            workspace: mythra-spawn + src-tauri (shared CARGO_TARGET_DIR, never a local target/)
mythra-spawn/         --detach trampoline, run-in-Job-Object, --secure-dir
src-tauri/            the shell: window, tray and counts, notifications, open-in-editor/terminal,
                      single instance, engine bootstrap, engine_connection
scripts/desktop.mjs   stage Node + mythra-spawn + engine bundle; dev; build (NSIS)
```

## Commands

| Command | What it does |
| --- | --- |
| `pnpm desktop:dev` | Stages the sidecars (engine bundled as a dev build), then `tauri dev` with `tauri.dev.conf.json`: identity `com.mythra.code.dev`, data in `~/.mythra/code-dev`, the Vite dev server. |
| `pnpm desktop:build` | Stages the sidecars, deletes this product's older installers, then `tauri build`: `<CARGO_TARGET_DIR>\release\bundle\nsis\Mythra Code Beta_<version>_x64-setup.exe`. |
| `pnpm --filter @mythra/desktop stage` | Only the staging step. |

Staging puts everything in `src-tauri/binaries/` (git-ignored, removed by `pnpm clean`):

- `mythra-node-<triple>.exe`: Node **v24.24.0** win-x64. It is downloaded once into
  `%LOCALAPPDATA%\mythra-dev\cache\node\` and must match the SHA-256 and size pinned in
  `scripts/desktop.mjs` (taken from `SHASUMS256.txt`, whose signature was checked with `gpgv`
  against `nodejs/release-keys`, signer `5BE8A3F6…B168D356`). The cached copy is re-hashed on
  every stage.
- `mythra-spawn-<triple>.exe`: `cargo build -p mythra-spawn --release` (about 220 KB).
- `engine/engine.mjs`: esbuild bundle of `apps/engine/src/main.ts`. The engine's version is
  defined from `src-tauri/tauri.conf.json`, so a shell and its engine always agree.

## Identities

| Build | Identifier | Product name | Binary | Data root |
| --- | --- | --- | --- | --- |
| `desktop:dev` | `com.mythra.code.dev` | Mythra Code Dev | `mythra-code-dev` | `~/.mythra/code-dev` |
| `desktop:build` (Alpha) | `com.mythra.code.beta` | Mythra Code Beta | `mythra-code-beta` | `~/.mythra/code-beta` |
| 2.0 release (not yet) | `com.kiwi.harness` | Mythra Code | `mythra-code` | `~/.mythra/code` |

The beta installs per user into `%LOCALAPPDATA%\Mythra Code Beta\`, next to 1.x. The production
continuity values (PLAN.md section 4) are not used anywhere yet. `MYTHRA_HOME` overrides the data
root, for QA. Icons come from `legacy/brand/icons` (referenced, not copied).

## How the pieces fit

- **Shell bootstrap** (`src-tauri/src/bootstrap.rs`). It holds an OS file lock
  (`<data>/bootstrap.lock`, `File::try_lock`, 15 s limit) across these steps:
  1. Read `engine.json`.
  2. Verify the PID: alive, creation time within 5 s of `processStartedAt`, image path equal to
     `exePath`.
  3. Call `/health` and check that its `pid` and `instanceId` match the file.
  4. Same or newer version: attach. Older: `drain(wait)`, then wait for the verified exit.
  5. Otherwise start `mythra-spawn --detach -- mythra-node.exe engine.mjs` with `CREATE_NO_WINDOW`,
     non-inheritable std handles, `MYTHRA_HOME`, `NODE_OPTIONS`/`NODE_PATH` removed, and the install
     folder as cwd. Then poll `engine.json` and `/health` every 10 ms for up to 10 s. An exit with
     code 3 (LOCKED) means another engine won the race, so the shell probes again.
- **`engine_connection`** is the webview's only way in: `{wsUrl, httpUrl, ticket, expiresAt,
  engineVersion, instanceId, protocols}`. Each call gets a fresh single-use ticket. If the engine
  has gone, the command bootstraps again once. The bootstrap secret never leaves the shell.
- **Tray** (`tray.rs`): **Open Mythra Code** (a left click on the icon does the same), the count of
  things that need you, and **Quit**.
  - The count is Desk buckets 1–3: approvals and questions, failed checks, and finished work waiting
    for review. It shows in the menu and the tooltip ("Mythra Code: 2 things need you"), and as a red
    dot on the tray icon. The taskbar button gets an overlay too; Windows 11 draws it as a small dot in
    the accent color.
  - Quit asks `GET /admin/status` first. If `activeWork > 0`, it offers **Wait for running work** /
    **Stop it** / **Leave it running**.
  - Escape and the close button pick the last of these, which is harmless (PLATFORM-022).
  - With no work running, Quit just closes the shell.
- **Closing the window hides it.** The shell stays in the tray with its counts and notifications until
  tray Quit. The engine keeps running in every case.
- **The shell's own engine connection** (`watch.rs`, `attention.rs`). The shell holds one `desktop`
  WebSocket client, subscribed to `desk` and `settings`, so the tray and notifications work while the
  window is hidden and don't depend on the web view.
  - It reconnects with backoff (1 s, doubling to 30 s) and resubscribes after a delta gap. A
    reconnect diffs the fresh snapshot against what it knew, so nothing that appeared meanwhile is
    missed, and the first snapshot after start-up notifies about nothing.
  - It pings every 15 s: the engine's heartbeat can drop a client that only answers pings (see
    PROGRESS.md).
  - The connection counts as a client, so the engine doesn't idle-exit while the shell is running.
- **Notifications** (`notify.rs`) are WinRT toasts through `tauri-winrt-notification`. The Tauri
  notification plugin can't report a click on desktop.
  - They fire when a Desk entry appears or changes:
    - an approval, question or other bucket-1 decision ("Approval needed", "Question for you",
      "Needs you"), except a queue held after a restart;
    - checks failed;
    - a turn finished (its `running` entry went away, or a ready-to-review entry appeared) while
      the window isn't in front;
    - a turn the window didn't start (a queued follow-up, a woken launcher) while the window isn't
      in front ("Follow-up started").
  - There's one toast per thread per batch, the most important one, and none for the thread the
    focused window shows (`shell_set_active_thread`).
  - `settings.notifications.enabled` turns them off. When it's absent, they're on.
  - "In front" is asked of the OS (`GetForegroundWindow`) each time, because Tauri's `Focused`
    events go missing while WebView2 holds the focus.
  - Clicking a toast shows and focuses the window and emits `mythra:navigate`
    (`ShellNavigate` in `packages/protocol/src/shell.ts`).
  - Installed builds use the bundle identifier as the AppUserModelID. Dev builds borrow PowerShell's,
    so their toasts say "Windows PowerShell".
- **Open in editor, terminal, Explorer** (`open.rs`): `shell_open_in_editor {path, line?, column?}`,
  `shell_open_terminal {path}` and `shell_reveal_path {path}`.
  - The path must be absolute and exist, with no quotes or control characters, or the command
    rejects with a `ShellError` code. A `path:line[:col]` suffix works too.
  - Paths are only ever a single argument or the working directory, never part of a shell command.
  - Editor: `settings.editor.command`, else the first of `code`, `cursor`, `windsurf`, `codium`,
    `zed`, `subl` on PATH (`.exe`/`.cmd`/`.bat`). VS Code-style editors get `-g path:line:col`.
    With none found, the file opens with its default app.
  - Terminal: Windows Terminal (`wt -d .` in the folder) with `settings.terminal.shell` if set, else
    a new console running that shell, `pwsh`, `powershell` or `cmd`.
  - Reveal: `%SystemRoot%\explorer.exe /select,"<path>"`.
- **Single instance**: a second launch focuses the running window.
- **Engine bootstrap** (`apps/engine/src/bootstrap/`): the singleton lock, the state folder's DACL,
  `engine.json`, `/health`, tickets and shutdown. `createEngineHttpServer()` is the seam for the
  WebSocket server (M1.5): attach to `RunningEngine.http.server`, call `checkHostAndOrigin` on
  upgrade, and redeem tickets with `RunningEngine.tickets.redeem`.
  - The engine's singleton lock is an exclusive named pipe: Node has no `LockFileEx`, and Windows
    frees the pipe when the owner dies (0001 §2.6). A process that connects to the pipe makes the
    owner re-publish a missing `engine.json`.
  - The state folder gets `D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;<user>)` through
    `mythra-spawn --secure-dir` at every start. The packaged engine refuses to start if it can't
    apply it.

## Gaps against the specs (for the protocol/lifecycle owners)

- Paths differ from the specs in two places:
  - lifecycle.md E1 names `~/.mythra/code/engine.lock`. Here the engine holds a named pipe and the
    shell holds `bootstrap.lock`, per 0001 §2.6, which postdates it.
  - `engine.json` is at the data root itself, per protocol.md, not in 0001's `run\` subfolder.
- B7's "Restart engine" button isn't built. An unresponsive engine is an error in `shell.log`,
  and nothing is killed.
- macOS: `mythra-spawn` type-checks for `aarch64-apple-darwin`, using process groups, `setsid` and
  mode 0700. The shell can't be checked from this PC (no `cc` for objc2). Neither has run on a Mac,
  and the Mac PID check is liveness only.

## Verified on the PC (2026-12-19, Windows 11 Home 10.0.26300, installed NSIS build)

Built with `pnpm desktop:build` against the shared Cargo target: 1 min 34 s for the shell, with
dependencies already cached. Installer `Mythra Code Beta_2.0.0-alpha.1_x64-setup.exe`, 24.3 MiB.
It was installed with `/S` and launched through Explorer, the way a user launches it.

| Check | Result |
| --- | --- |
| Installs next to 1.x | ✔ `%LOCALAPPDATA%\Mythra Code Beta\`: `mythra-code-beta.exe` 3.8 MB, `mythra-node.exe` 91 MB, `mythra-spawn.exe` 220 KB, `engine\engine.mjs` 505 KB, `uninstall.exe`. Mythra Code 1.37.3 untouched. |
| First launch starts the engine | ✔ The shell started the engine in 428 ms. That includes the first-run AV scan 0001 predicted; a later cold start took 146 ms. The engine was ready 40 ms after its own start. Its parent PID (the trampoline) is dead, it ran with `breakaway`, and the data folder ACL is exactly `SYSTEM:(OI)(CI)(F)` and `<user>:(OI)(CI)(F)`. |
| Close the window | ✔ The shell exits and the engine keeps running (`/health` still `ready`). Since M2.12 the window hides to the tray instead. |
| Reopen | ✔ "attached to engine pid … in 3.8 ms", same `instanceId`, one `mythra-node.exe`. |
| Second launch while open | ✔ Still one shell process; the window is focused. |
| "End process tree" (`taskkill /PID <shell> /T /F`) | ✔ It killed the shell and its WebView2 children. The engine survived and stayed `ready`. |
| Tray → Quit with work running (`MYTHRA_QA_ACTIVE_WORK=2`, a QA hook since replaced by real counts from `/admin/status`) | ✔ Prompt: "2 runs are still working." with Wait for running work / Stop it / Leave it running. **Escape** gave "Leave it running": the shell quit and the engine stayed. **Stop it**: the shell quit, then `drain(stop)` made the engine exit and remove `engine.json`. |
| `engine_connection` from the real webview (via WebView2 DevTools) | ✔ Page `http://tauri.localhost/` (built `apps/web`). Two calls gave two distinct 43-character tickets with `wsUrl ws://127.0.0.1:<port>/ws`; the bootstrap secret was absent. |
| Job Object (`mythra-spawn -- node …` spawning a `detached: true` grandchild) | ✔ Killing the helper killed the grandchild too. |
| `pnpm desktop:dev` | ✔ Vite on :5173, a debug shell titled "Mythra Code Dev" and an engine in `~/.mythra/code-dev` (ready in 26 ms). `/health` accepts the `http://localhost:5173` Origin, which only dev builds allow. Started from an agent terminal, the shell sat in a job that forbids breakaway and logged the 0001 §2.4 warning. Launches from Explorer or the Start menu aren't in a job. |
| Uninstall | ✔ `uninstall.exe /S`. Then `~/.mythra/code-beta` and the WebView2 profile `%LOCALAPPDATA%\com.mythra.code.beta` were deleted by hand. No uninstall entry or shortcuts remain. |

## Verified on the PC for M2.12 (2026-12-19)

The shell was pointed (`MYTHRA_HOME`) at a composed engine running the scripted fake Codex provider
from `apps/engine/src/test-support.ts`, so turns, approvals and queued work were real engine state.
It was checked both as `tauri dev` and as the installed NSIS build (`Start-Process`, so it had no
inherited std handles).

| Check | Result |
| --- | --- |
| Tray count | ✔ An approval gave "1 thing needs you" in the menu, the tooltip "Mythra Code Beta: 1 thing needs you" and a red dot on the tray icon. The taskbar overlay showed as an accent-colored dot. Answering the approval cleared all of them. |
| Toasts | ✔ "Approval needed", "Finished" and "Follow-up started" fired with the window hidden or behind other windows; no "Finished" toast fired while it was in front. The installed build's toasts are attributed to "Mythra Code Beta" with its icon, so the installer registers the AppUserModelID. The first snapshot after start-up was silent. |
| Toast click | ✔ With the window hidden, clicking the toast showed it in the foreground (dev and installed). The web view received `mythra:navigate` with the `ShellNavigate` payload (checked over WebView2's debugging port). |
| Close the window | ✔ It hides. The shell, tray and toasts keep working. |
| Quit with work running | ✔ "1 run is still working." with Wait / Stop / Leave (dev and installed). Leave quit the shell, and the engine stayed `ready`. |
| `shell_open_in_editor` | ✔ Found `cursor.cmd` on PATH and ran `Cursor.exe -g <file>:2:10` through it with the argument intact. The window opened on the file. |
| `shell_reveal_path` | ✔ Explorer opened the folder with the file selected. |
| `shell_open_terminal` | ✔ Installed build: PowerShell opened in the folder (no `wt` on this PC; Windows Terminal hosted the console). A dev shell started with redirected stdio passes those pipes on, so its console exits at once. That affects only an agent-launched `tauri dev`. |
| Bad paths | ✔ A relative path, a missing path and one with a quote rejected with `notAbsolute`, `notFound` and `invalidPath`. |

Not checked live: the notifications toggle (the fake engine's turns were held by the project
folder's writer lease during the attempt), and macOS (toasts aren't built there yet).
