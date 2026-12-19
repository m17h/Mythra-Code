# apps/desktop

The Tauri 2 shell and the `mythra-spawn` helper, built to the recipes in
[0001](../../docs/decisions/0001-engine-stack.md). See
[PLAN.md section 2](../../docs/rebuild/PLAN.md#2-architecture) and
[lifecycle.md §10](../../docs/spec/lifecycle.md#10-engine).

```
Cargo.toml            workspace: mythra-spawn + src-tauri (shared CARGO_TARGET_DIR, never a local target/)
mythra-spawn/         --detach trampoline, run-in-Job-Object, --secure-dir
src-tauri/            the shell: window, tray, single instance, engine bootstrap, engine_connection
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
- **Tray**: Show (a left click on the icon does the same) and Quit.
  - Quit asks `GET /admin/status` first. If `activeWork > 0`, it offers **Wait for running work** /
    **Stop it** / **Leave it running**.
  - Escape and the close button pick the last of these, which is harmless (PLATFORM-022).
  - With no work running, Quit just closes the shell.
  - Closing the window also closes the shell. The engine keeps running in every case.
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

- **`GET /admin/status`** (bootstrap secret) → `{state, activeWork}` is not in protocol.md §1 yet.
  The shell needs it to decide whether tray Quit must ask. `activeWork` is 0 until the thread
  actors exist.
  - QA hook until then: an engine started with `MYTHRA_QA_ACTIVE_WORK=<n>` reports `n`.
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
| Close the window | ✔ The shell exits and the engine keeps running (`/health` still `ready`). |
| Reopen | ✔ "attached to engine pid … in 3.8 ms", same `instanceId`, one `mythra-node.exe`. |
| Second launch while open | ✔ Still one shell process; the window is focused. |
| "End process tree" (`taskkill /PID <shell> /T /F`) | ✔ It killed the shell and its WebView2 children. The engine survived and stayed `ready`. |
| Tray → Quit with work running (`MYTHRA_QA_ACTIVE_WORK=2`) | ✔ Prompt: "2 runs are still working." with Wait for running work / Stop it / Leave it running. **Escape** gave "Leave it running": the shell quit and the engine stayed. **Stop it**: the shell quit, then `drain(stop)` made the engine exit and remove `engine.json`. |
| `engine_connection` from the real webview (via WebView2 DevTools) | ✔ Page `http://tauri.localhost/` (built `apps/web`). Two calls gave two distinct 43-character tickets with `wsUrl ws://127.0.0.1:<port>/ws`; the bootstrap secret was absent. |
| Job Object (`mythra-spawn -- node …` spawning a `detached: true` grandchild) | ✔ Killing the helper killed the grandchild too. |
| `pnpm desktop:dev` | ✔ Vite on :5173, a debug shell titled "Mythra Code Dev" and an engine in `~/.mythra/code-dev` (ready in 26 ms). `/health` accepts the `http://localhost:5173` Origin, which only dev builds allow. Started from an agent terminal, the shell sat in a job that forbids breakaway and logged the 0001 §2.4 warning. Launches from Explorer or the Start menu aren't in a job. |
| Uninstall | ✔ `uninstall.exe /S`. Then `~/.mythra/code-beta` and the WebView2 profile `%LOCALAPPDATA%\com.mythra.code.beta` were deleted by hand. No uninstall entry or shortcuts remain. |
