# apps/desktop

The Tauri 2 shell and the `mythra-spawn` helper, built to the recipes in
[0001](../../docs/decisions/0001-engine-stack.md). See
[PLAN.md section 2](../../docs/rebuild/PLAN.md#2-architecture) and
[lifecycle.md §10](../../docs/spec/lifecycle.md#10-engine).

```
Cargo.toml            workspace: mythra-spawn + src-tauri (shared CARGO_TARGET_DIR, never a local target/)
mythra-spawn/         --detach trampoline, run-in-Job-Object, --secure-dir
src-tauri/            the shell: window, tray and counts, notifications, open-in-editor/terminal,
                      single instance, engine bootstrap, engine_connection, setup's drain helper,
                      updates (updater.rs), the app-drawn window frame on Windows (chrome.rs,
                      snap.rs), the agent visuals' frame origin (frame_host.rs), the right-click menu,
                      spelling and the browser's keys (browser.rs)
src-tauri/nsis/       hooks.nsh: drain-then-install, drain-then-uninstall (M7.3) and deleting the user's
                      data when they ask; English.nsh: setup's texts
scripts/desktop.mjs   stage Node + mythra-spawn + engine bundle; dev; perf; build (NSIS)
```

## Commands

| Command | What it does |
| --- | --- |
| `pnpm desktop:dev` | Stages the sidecars (engine bundled as a dev build), then `tauri dev` with `tauri.dev.conf.json`: identity `com.mythra.code.dev`, data in `~/.mythra/code-dev`, the Vite dev server. |
| `pnpm desktop:build` | Stages the sidecars, deletes this product's older installers, then `tauri build`: `<CARGO_TARGET_DIR>\release\bundle\nsis\Mythra Code Beta_<version>_x64-setup.exe`. |
| `pnpm --filter @mythra/desktop run stage` | Only the staging step (`run` is needed: pnpm 12 has its own `stage` command). |
| `node scripts/desktop.mjs perf` | The shell `pnpm perf` measures in: the built UI in a debug shell with `tauri.perf.conf.json`, without the sidecars (the harness starts its own engine) and never as an installer. `pnpm perf` runs it for you. |
| `node scripts/desktop.mjs build --qa` | On a Mac: a beta that can be driven without its screen (below). Never for a release. |
| `pnpm release:*` | Builds, signs and publishes a release: [releasing](../../docs/operations/releasing.md). |
| `pnpm staging:drill` | Installs a staging build of 1.x and lets it update itself to this checkout, twice more after that, then installs fresh: [update drill](../../docs/operations/update-drill.md). |

`desktop.mjs build` takes the identity from `--flavor` (`beta`, `release` or `staging`), whose config files
are merged over `tauri.conf.json`. The release and staging scripts call it that way. Only one packaging run
goes at a time on a machine: a second one waits, because Tauri's bundler works at fixed paths in the
shared Cargo target.

Staging puts everything in `src-tauri/binaries/` (git-ignored, removed by `pnpm clean`):

- `mythra-node-<triple>.exe`: Node **v24.24.0** win-x64. It is downloaded once into
  `%LOCALAPPDATA%\mythra-dev\cache\node\` and must match the SHA-256 and size pinned in
  `scripts/desktop.mjs` (taken from `SHASUMS256.txt`, whose signature was checked with `gpgv`
  against `nodejs/release-keys`, signer `5BE8A3F6…B168D356`). The cached copy is re-hashed on
  every stage.
- `mythra-spawn-<triple>.exe`: `cargo build -p mythra-spawn --release` (about 220 KB).
- `engine/engine.mjs`: esbuild bundle of `apps/engine/src/boot.ts`. The engine's version and
  identifier are defined from the same merged config as the shell's, so the two always agree.

## Identities

| Build | Identifier | Product name | Binary | Data root |
| --- | --- | --- | --- | --- |
| `desktop:dev` | `com.mythra.code.dev` | Mythra Code Dev | `mythra-code-dev` | `~/.mythra/code-dev` |
| `desktop:build` (Alpha) | `com.mythra.code.beta` | Mythra Code Beta | `mythra-code-beta` | `~/.mythra/code-beta` |
| `release:build` | `com.kiwi.harness` | Mythra Code | `mythra-code` | `~/.mythra/code` |
| `staging:drill` | `com.mythra.code.staging` | Mythra Code Staging | `mythra-code-staging` | `~/.mythra/code-staging` |
| `perf` (never installed) | `com.mythra.code.perf` | Mythra Code Perf | `mythra-code-perf` | the run's own folder; `~/.mythra/code-perf` if started by hand |

The beta installs per user into `%LOCALAPPDATA%\Mythra Code Beta\`, next to 1.x. The release has 1.x's
identity, so it replaces 1.x in place. Its values (PLAN.md section 4) are in
`tauri.release*.conf.json`, and `scripts/continuity.test.mjs` checks them. `MYTHRA_HOME` overrides the
data root, for QA. The engine's keychain service is the identifier, so no build sees another's keys.
Icons come from `legacy/brand/icons` (referenced, not copied).

**Mythra's GitHub OAuth App** (decisions/0017): its ID and secret are in one file on the building computer,
`%USERPROFILE%\.mythra-dev\github-oauth.json` (`~/.mythra-dev/github-oauth.json` on a Mac), and never in this repo:
`{"clientId": "…", "clientSecret": "…"}`. `desktop.mjs` puts them into the engine bundle in the git-ignored
`src-tauri/binaries/`. Without the file the build goes on with a loud warning, and signing in to GitHub is off in
it. `MYTHRA_GITHUB_CLIENT_ID` and `MYTHRA_GITHUB_CLIENT_SECRET` replace them. An engine run from source reads the same
places when it starts; `pnpm dev:ui` and the tests use a stand-in for GitHub and neither.

The window's files are WebView2's: its caches, and the page's storage with the theme, the layout and what was
open last. Tauri keeps them in `%LOCALAPPDATA%\<identifier>`. For the release that would be 1.x's folder, so its
window has one beside the data root instead, `~/.mythra/code-window`, and so has staging's (PLATFORM-044).

## Setup: install, update, uninstall (M7.3)

The NSIS installer comes from Tauri's template plus `src-tauri/nsis/hooks.nsh`
(`bundle.windows.nsis.installerHooks`). Before any file is replaced or removed, the hooks drain the
engine, because a running engine locks `mythra-node.exe`, `mythra-spawn.exe` and the native modules
in `engine\node_modules`, and then take the old program files away. Nothing is ever killed.

1. **Ask.** The installer extracts the *new* shell binary to its temp folder as
   `mythra-setup-helper.exe` (the uninstaller copies the installed one there) and runs
   `--installer-status <identifier>`. The exit code is the engine's running work from
   `/admin/status` (turns, checks, Run sessions; the same count tray Quit uses), or 201 if an engine
   is alive but doesn't answer `/health`.
2. **Choose.** With work running, setup asks: **Yes** waits for it (no new work starts; up to
   10 minutes), **No** stops it now, **Cancel** quits setup with nothing changed (exit code 1, so the
   reinstall page treats a cancelled uninstaller as cancelled). Escape and the close button give
   Cancel. With no work, there is no prompt. A **silent** install or uninstall (`/S`) with work
   running stops with exit code 2 and changes nothing: work is never stopped without asking.
3. **Drain.** `--installer-drain <identifier> <wait|stop> <seconds> <shell exe>`:
   - Signals the running shell to quit through the named event `Local\<identifier>.quit-for-setup`
     (the shell listens from start-up, `installer.rs`), then waits up to 20 s for the shell's exe to
     come free. The shell goes first because it would otherwise start a new engine the moment the
     old one exits (seen in QA: a shell left open did exactly that).
   - `POST /admin/drain` with the chosen mode (a stop upgrades a wait already under way), then waits
     for the **verified** exit of the PID in `engine.json` (start time and image path), printing
     progress into setup's details every 10 s.
   - Exit codes: 0 done; 20 the app is still open (an older shell without the event: quit it from
     the tray); 21 the engine doesn't answer; 22 still working at the limit. Each has its own message,
     and setup stops with nothing changed. After a wait times out, setup offers to stop the work
     instead. The hard limits are 600 s (wait) and 90 s (stop), with an `nsExec` timeout 60 s above
     each as a backstop.
4. **Clear.** `--installer-clear <identifier> <path>...` moves the old program files (the three
   executables, `engine\` and, for setup, the old uninstaller) into a folder beside them,
   `mythra-old-<pid>`, and deletes it. Setup then writes every file new.
   - Waiting for the files to come free isn't enough: Windows' own scanners open them again a moment
     later, and setup then stops halfway on an error box (PLATFORM-025).
   - An update never runs the old uninstaller, so this is also what removes the files that the new
     version doesn't have (PLATFORM-041).
   - If a file stays in use for 15 s, all of them go back, and setup says so and stops (exit code 23).
5. **Install.** Only then does Tauri's template write the new files. Its own "app is running" check
   (Restart Manager on the shell's exe path) finds nothing left to close.
6. **Compress.** `compact /exe:lzx` on `mythra-node.exe`: 91 MB takes 34 on the disk, for about 1.5 s of setup.
   Windows unpacks it as it's read, and engine starts take the same time. If it fails, the file stays as it was.

**Uninstall** drains and clears the same way, then removes the program folder, the Start menu and
desktop shortcuts and the uninstall entry. It keeps the user's data and says so in its details. Its window has
one box: **Also delete my Mythra Code 2 threads, settings and keys (1.x data is kept)** (`nsis/English.nsh`;
the beta's names the beta). With the box ticked it asks once more, **Yes** to delete, **No** to keep the data
and **Cancel** to change nothing, and then these go too:

| What | Where |
| --- | --- |
| Threads, settings, logs, outputs | the data root, `~/.mythra/code` |
| Worktrees, chats, added accounts, and the providers' own folders | beside it: `code-worktrees`, `code-chats`, `code-accounts`, `code-reviews`, `code-codex-server`, `code-cursor` |
| API keys and the GitHub sign-in | Credential Manager: `voice-api-key.<identifier>`, `claude-api-key.…`, `codex-api-key.…`, `github-token.…` |
| The installer's own registry key | `HKCU\Software\<publisher>\<product name>` |
| The window's files | beside the data root too: `code-window`. The beta's are in `%LOCALAPPDATA%\com.mythra.code.beta` |

- **The helper deletes them** (`--installer-erase <identifier>`, `erase.rs`), as the uninstaller's last step
  and only by these names. A link goes, and what it points to stays: an added account's folder has links into
  the user's `~/.claude`. What's still in use after 10 s is left, and the uninstaller says so (the helper's
  exit code is 24).
- **1.x's data always stays.** The release has 1.x's identifier, and Tauri's own version of the box deletes
  the two folders named after it. The hook unticks the box before Tauri's code looks at it (PLATFORM-043), and
  `scripts/uninstaller.test.mjs` fails when a new Tauri would get around that. So `%APPDATA%\com.kiwi.harness`
  stays (1.x's threads, settings, chats and sign-ins), and so do `%LOCALAPPDATA%\com.kiwi.harness` (its window's
  files) and 1.x's keys. 2.0 keeps nothing in those two folders.
- **From a script:** `uninstall.exe /S` keeps the data, and `uninstall.exe /S /DELETEAPPDATA` deletes it
  without asking. An update never deletes any, and nothing is deleted while `MYTHRA_HOME` is set.
- **What always stays:** the `mythra/…` branches and the snapshot refs in the user's own repositories. Per
  repository, `git for-each-ref --format="%(refname)" refs/mythra/ | ForEach-Object { git update-ref -d $_ }`
  removes the snapshots.

**Beta identity** (PLAN.md section 4): installs per user (`currentUser`) into
`%LOCALAPPDATA%\Mythra Code Beta\`; Start menu `Mythra Code Beta.lnk` with the AppUserModelID
`com.mythra.code.beta` (so toasts say "Mythra Code Beta"); uninstall entry
`HKCU\...\Uninstall\Mythra Code Beta`; no update feed, so no updates. 1.x (`com.kiwi.harness`,
`%LOCALAPPDATA%\Mythra Code\`, uninstall entry `Mythra Code`) shares none of these, so neither
installer nor 1.x's updater sees the other. The shell, the installer hooks and the engine agree on
the data root: the shell maps the identifier to `~/.mythra/code-beta` (`paths::data_root`) and passes
it to the engine as `MYTHRA_HOME`; the setup helper uses the same function with the identifier the
hooks pass (`${BUNDLEID}`).

## Updates (M7.5)

Only a build whose config has `plugins.updater` updates itself: the release and the staging kit's builds.
`updater.rs` registers Tauri's updater plugin only then. Dev builds and betas have no tray entry for it
and no Updates group in Settings, and ask nobody.

- **Checking** (decisions/0015): one second after the app opens, every six hours, and when the user asks
  from the tray or Settings › General. A check has a 30 s limit and downloads nothing. A background check
  that fails is only logged.
- **A newer version** turns the tray entry and the Settings button into "Update to <version>…", and shows
  a toast, once per version each time the app runs, unless notifications are off.
- **Updating** goes the same way from the tray, Settings and the toast (`updater::ask`): a native question,
  the download (progress on the taskbar button, 10 min limit), then the order in
  [lifecycle.md §10.3](../../docs/spec/lifecycle.md#103-update-2x--2x). The plugin refuses a file the
  build's public key didn't sign, and one signed as another version (`requireSignedVersion`).
- **Handing over.** The plugin starts the downloaded setup with `/P /UPDATE /R` and ends the shell. Setup
  runs the hooks above and opens the new version. From 1.x there's no engine to drain, so the hooks only
  wait for 1.x to close.
- **`<exe> --update`**, run while the app is open, does what the tray entry does. The drill uses it.
- **Leftovers.** The plugin leaves every setup it downloads in the temp folder; the app deletes them a
  minute after its first check (PLATFORM-040).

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
- **Closing the window** follows Settings, "When I close the window" (`settings.window.onClose`, M3.23,
  read from the shell's `settings` subscription):
  - **Quit** (the default, also before the first settings snapshot arrives): the shell asks the engine
    to stop and exits. With nothing running it sends `drain(wait)`, so the engine exits at once. With
    work running (`/admin/status`), one dialog first:
    - **Leave them running** hides the window, as "Keep running in the tray" does. The engine hears
      nothing of it.
    - **Stop them and quit** sends `drain(stop)` and exits.
    - **Cancel** does nothing. Escape and the dialog's close button pick it (PLATFORM-022), and so does
      any answer that isn't one of these buttons (`close_choice`, with a unit test).
  - **Keep running in the tray**: the window hides; the shell stays in the tray with its counts and
    notifications until tray Quit, and the engine keeps running.
  - A hidden window's page lives on. `ShellWindowState.shown` tells it when it's hidden and when the user
    opens it again, so it can open on the Inbox if something is new there (product.md §2.8).
- **The shell's own engine connection** (`watch.rs`, `attention.rs`). The shell holds one `desktop`
  WebSocket client, subscribed to `desk` and `settings`, so the tray and notifications work while the
  window is hidden and don't depend on the web view.
  - It reconnects with backoff (1 s, doubling to 30 s) and resubscribes after a delta gap. A
    reconnect tells what the fresh snapshot has and the shell hasn't told yet, so nothing that came up
    meanwhile is missed. The first snapshot after start-up notifies about nothing. After a
    `sub.resnapshot` any batch number is the next one: the engine counts on.
  - It pings every 15 s: the engine's heartbeat can drop a client that only answers pings (see
    PROGRESS.md).
  - The connection counts as a client, so the engine doesn't idle-exit while the shell is running.
- **Notifications** (`attention.rs`, `notify.rs`) are WinRT toasts through `tauri-winrt-notification`.
  The Tauri notification plugin can't report a click on desktop. The rules are in
  [product.md §2.8](../../docs/spec/product.md#28-desk-a1-basic-m4-full).
  - **Only the shell notifies,** never the engine or the page. Its process outlives the page and the
    window, so what it has told stays told.
  - **The engine says what is news:**
    - a new bucket-1 entry on the Desk: "Approval needed", "Question for you", "Needs you". Not a queue
      held after a restart;
    - `finishedWork` (protocol.md §5.10): "Finished", "Failed", "Interrupted" or "Checks failed" for a run,
      once, and "Checks passed" or "Checks failed" for checks started by hand. The shell used to guess
      this from entries that come and go, and told one run up to four times;
    - a run the window didn't start: "Follow-up started". A thread whose run ended without being called
      finished was only waiting for its sub-agents, so the run their results start isn't one.
  - **A request, a run's start and its end are claimed by their ids** before they're shown or kept quiet (the
    last 1000), so a change to the entry, a reconnect or a page reload can't bring them back. Anything else
    that waits on the user is told when its entry comes up: a message can be held a second time.
  - There's one toast per thread per batch, the most important one.
  - **With the window in front,** "Finished" and "Follow-up started" stay quiet, and so does all news of the
    thread it shows. The page says which one that is (`shell_set_active_thread`), and whether it shows its
    Receipt: no request can be answered there, so those are told.
  - `settings.notifications.enabled` turns them off. When it's absent, they're on.
  - "In front" is asked of the OS (`GetForegroundWindow`) each time, because Tauri's `Focused`
    events go missing while WebView2 holds the focus.
  - **A click** opens the window on what the toast is about. The shell keeps that (`ShellNavigate` in
    `packages/protocol/src/shell.ts`), emits `mythra:navigate` and shows the window; the page takes it with
    `shell_take_navigation`, once (`apps/web/src/frame/notifications.ts`). The page also asks when it
    starts, so a click counts while it loads, or when there was no window. The event goes out first, so the
    page knows a click is coming before it would open on the Inbox.
  - Installed builds use the bundle identifier as the AppUserModelID. Dev builds borrow PowerShell's,
    so their toasts say "Windows PowerShell".
- **Folder picker** (`pick.rs`): `shell_pick_folder {title?}` shows the native folder dialog over
  the window and resolves to the chosen path, or `null` on cancel. With the Save dialog below it's the
  only dialog the web view can open: the dialog plugin's own commands aren't granted (no `dialog:*`
  permission).
- **Share a thread** (`save.rs`): `shell_save_page {name, html}` shows the native Save dialog in Downloads,
  writes the page where the user says and resolves to its path, or `null` on cancel. `shell_open_page
  {path}` opens it in the browser, and only a page saved this way since the app started.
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
  - On a Mac: an editor is also looked for inside its own app, the terminal is Terminal, and Finder reveals.
- **Visual frames** (`frame_host.rs`, PLATFORM-032 and PLATFORM-033). Agent charts, diagrams and pages
  render in a sandboxed frame (protocol.md §5.5a). A `srcdoc` frame would inherit the app's CSP, which
  allows no inline script, so the shell gives the frames an origin of their own. It registers the
  `mythra-frame` scheme (`http://mythra-frame.localhost` on Windows, `mythra-frame://localhost` on
  macOS), and the main window's init script names it in `__MYTHRA_FRAME_ORIGIN__`.
  - `GET /` returns one fixed host page, and anything else is an empty 404. Every response carries the
    frame's CSP plus `sandbox allow-scripts`, and `nosniff`, `no-referrer` and `no-store`.
  - The web view posts the visual's document to the host page, which writes it into itself
    (`apps/web/src/visuals/host.ts`).
  - The app's CSP allows only this origin in `frame-src`, and never inline or eval'd script in
    `script-src` (`scripts/desktop-csp.test.mjs` checks both).
  - Tauri treats the scheme's pages as the app's own, and on Windows its IPC script runs in every
    frame. So the scheme must never serve app content or anything a visual supplies (PLATFORM-033).
- **Single instance**: a second launch focuses the running window.
- **After a crash of the web view** (`revive.rs`, PLATFORM-021). The window comes back by itself: a new one
  when WebView2's browser process ended, a reload when only the page's did. The engine and its agents
  don't notice.
  - It opens like the app does: on the last thread, whose draft the engine has, at the default size and
    place.
  - After two crashes in two minutes it closes the window and asks. With "Not now", the app stays in the
    tray, and opening it from there or the Start menu makes a new window.
- **Right after another run of the app** (`held.rs`, PLATFORM-097). WebView2 can still have the window's folder for a
  moment. The window then waits for it, for up to 20 seconds, and `shell.log` says so.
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

## Window frame (Windows)

On Windows the main window has no native title bar. The app draws its caption buttons in the top
bar's `--caption-zone` (layout.md › Platform). The window is built in code
(`chrome::create_main_window`; `create: false` in `tauri.conf.json`), so that only Windows gets
`decorations(false)` and an init script that sets `globalThis.__MYTHRA_CHROME__ = "app"`
(`SHELL_CHROME_GLOBAL`). On a Mac the same global is `"mac"`: the title bar is
see-through, the page runs under it, and the system's own three buttons sit in `--lights-zone`.

- **What stays native.** An undecorated Tauri window keeps the system shadow, Windows 11's rounded
  corners and the resize borders. tao handles the left, right and bottom edges, and Tauri's
  `TAURI_DRAG_RESIZE_BORDERS` strip handles the top edge (the strip is gone while maximized).
- **Caption buttons** (`apps/web/src/frame/CaptionButtons.tsx`). They are a React root of their own
  in `<body>`, fixed top right at `--z-caption`, so no layer, dialog, palette or full-size viewer
  covers them. They render only when the shell set the global, so never in the browser
  (`pnpm dev:ui`) or on macOS.
  - The buttons call `shell_window_minimize`, `shell_window_toggle_maximize` and
    `shell_window_close`.
  - Close goes through `tray::window_close_requested`, the same path as the system's close (see "Closing
    the window").
- **Window state.** `shell_window_state` and the `mythra:window` event (`ShellWindowState`) carry five
  things: whether the window is open or in the tray, whether the user has it in front of them (`front.rs`; the
  page can't tell in WebView2, PLATFORM-048), whether it's maximized (for the restore glyph), and
  whether the pointer is over or pressing the maximize button (see Snap Layouts).
- **Light or dark** (`mode.rs`). The window is in the app's mode (Settings › Appearance), never the
  system's. The page sends `shell_window_mode` when it starts and when the mode changes. The shell keeps
  the last one in `<home>/window-mode`, so the next window opens in it, with that mode's background until
  the page paints. `BROWSER_ARGS` keep Windows' "Animation effects" switch out of the page
  (decisions/0017).
- **Dragging.** Elements marked `data-window-drag` drag the window from their empty space: the
  toolbar, the sidebar's brand row, the layer and Settings heads, and the viewer's bar.
  - Controls inside them don't drag: buttons, links, fields, anything with a control role or a
    tabindex, and `[data-no-drag]`.
  - A double-click maximizes or restores.
  - The drag starts only after the pointer moves 4 px with the button down (PLATFORM-031). tao ignores
    every drag after one that never started a move.
- **Snap Layouts** (`snap.rs`, PLATFORM-030). Windows 11 opens the layouts flyout when the window
  under the pointer answers `WM_NCHITTEST` with `HTMAXBUTTON`, which a web view can't do.
  - The shell puts a transparent child window of its own (`MythraSnapTarget`) over the app-drawn
    maximize button. The web view reports the button's rectangle through `shell_window_caption`, and
    the target follows resizes and DPI changes.
  - The target answers `HTMAXBUTTON`, sends `SC_MAXIMIZE` or `SC_RESTORE` on a click, and reports
    hover and press, so the web view draws the button's states.
  - The target is a layered window. Windows creates layered child windows only for apps whose manifest
    declares Windows 8 or later, so `build.rs` adds a `supportedOS` entry for Windows 10 and 11 to
    Tauri's own manifest.
- **The full-size viewer** is a modal of its own in `<body>` at `--z-dialog`, not a native `<dialog>`.
  The top layer would cover the caption buttons.
- **Not built:** the system menu on a right-click in the top bar.

## Gaps against the specs (for the protocol/lifecycle owners)

- Paths differ from the specs in two places:
  - lifecycle.md E1 names `~/.mythra/code/engine.lock`. Here the engine holds a named pipe and the
    shell holds `bootstrap.lock`, per 0001 §2.6, which postdates it.
  - `engine.json` is at the data root itself, per protocol.md, not in 0001's `run\` subfolder.
- B7's "Restart engine" button isn't built. An unresponsive engine is an error in `shell.log`,
  and nothing is killed.
- A toast works while it's on screen. Clicked later, in Windows' notification center, it does nothing
  (seen 2026-12-21 with the update toast): `tauri-winrt-notification` lets go of a toast once it's shown,
  and the shell registers no COM activator. That holds for every toast.
- macOS can't end a tree whose `mythra-spawn` was itself killed with SIGKILL (PLATFORM-099).

## The right-click menu, spelling and the browser's keys

`browser.rs` (decisions/0017, decision 16; PLATFORM-045). The menu is WebView2's own, filtered by item name
against a short list of what stays, so it keeps its look and its spelling suggestions.

| Right-click on | The menu |
| --- | --- |
| A misspelled word in a text field | The suggestions, Add to dictionary, Cut, Copy, Paste |
| A text field | Cut, Copy, Paste, Select all |
| Selected text | Copy |
| A link that leads out of the app | Copy link |
| Anything else, pictures and canvases too | None |

- **Keys.** Reload, print, save the page, view source, caret browsing and the inspector do nothing by
  themselves, in every build. The page still gets the keys, so F5 is Run and Ctrl+S saves in the instructions
  editor. Find on the page (Ctrl+F, F3) stays. A debug build (`desktop:dev`) opens the inspector with F12
  or Ctrl+Shift+I.
- **Spelling** is checked in US English on every computer (`--lang=en-US`, `BROWSER_ARGS`), in the fields that
  say `spellCheck`. Each text field says it or says it doesn't (`scripts/spelling.test.mjs`).
- **Add to dictionary** adds the word to Windows' own dictionary for the user, because that's the checker
  WebView2 uses. Other programs that use it know the word too.

**On a Mac** (`src/mac/web_view.rs`) the menu is WebKit's, filtered the same way. Its browser keys would come from
the menu bar, which has none of them. Spelling is the Mac's own, with its Learn Spelling, in the languages chosen
in System Settings; `--lang` does nothing there.

## The Mac build

`pnpm desktop:build` on a Mac with Apple silicon makes
`<CARGO_TARGET_DIR>/release/bundle/macos/Mythra Code Beta.app`. It needs Apple's Command Line Tools, Rust, Node
and pnpm, not Xcode. Node's program is downloaded and checked as on Windows (`scripts/node-runtime.mjs`).

- **What only the Mac has** is in `src-tauri/src/mac/`: the menu bar and Quit (PLATFORM-101), notifications, the
  right-click menu, quitting for Mythra Work (PLATFORM-107), opening again after an update (PLATFORM-109).
  `tauri.macos.conf.json` has the bundle's settings.
- **The oldest macOS is 14.5**, because every colour in the UI is a `light-dark()`, which WebKit has since Safari 17.5.
  Node 24 itself needs 13.5. macOS refuses to open the app below that. Only macOS 27 was tried.
- **Signing** (`scripts/macos-sign.mjs`, PLATFORM-103). With `APPLE_SIGNING_IDENTITY` ("Developer ID Application: …")
  the build signs everything with the hardened runtime. Without it, the app is signed for this Mac only.
  `signApp(app)` and `notarizeApp(app)` can be imported, or run by hand:
  `node scripts/macos-sign.mjs notarize <app>` with `APPLE_ID`, `APPLE_TEAM_ID` and `APPLE_PASSWORD`, or with what
  `xcrun notarytool store-credentials mythra-notary` once put in the login keychain.
- **The disk image** (`makeDmg`) has the app and a link to Applications. How its window looks is in
  `src-tauri/dmg/layout.DS_Store`: 560 × 360, icons of 112, the app at (150, 160) and Applications at (410, 160). It was
  written with Python's `ds_store` package, not by Finder, and has a place for "Mythra Code.app" and "Mythra Code
  Staging.app". Another name needs another entry (`Iloc`).
- **Over SSH** the login keychain is locked, and `codesign` fails with `errSecInternalComponent`. Run
  `security unlock-keychain` in the same SSH session as the build. A second session needs its own.
- **`--qa`** adds the `qa-driver` feature (`src/mac/driver.rs`), because WKWebView has no debugging port. With
  `MYTHRA_QA_DIR` set, the app takes scripts for its page from that folder, and gives answers and pictures of the
  page and the window, so it can be checked while someone else uses the Mac's screen. It also presses the buttons of the
  app's own questions, and sends its window keys, ⌘ keys and wheel turns. `pnpm perf` and `pnpm staging:drill` use it. An
  app without `MYTHRA_QA_DIR` takes `<data root>-qa` if that folder is there, so it's found again after an update.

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

## Verified on the PC for M7.3 (2026-12-19)

`pnpm desktop:build` (1 min 30 s for the shell): `Mythra Code Beta_2.0.0-alpha.1_x64-setup.exe`,
26.0 MiB. The app was always started through `explorer.exe`, so the engine ran outside the agent
terminal's job (no `no-breakaway` warning in `shell.log`). Running work was a real Run session
started over the engine's WebSocket (`project.add`, `thread.create` without a message,
`runConfig.set`, `runSession.start`). The installer was driven through UI Automation.

| Check | Result |
| --- | --- |
| Fresh silent install | ✔ Exit 0, no prompt. Files, Start menu entry and uninstall entry as above. |
| `--installer-status` with a Run going | ✔ Exit code 1. |
| Silent install over running work | ✔ Exit 2; engine, Run, shell and every file unchanged. |
| Interactive install, **Cancel** | ✔ The prompt "Mythra Code Beta: 1 run is still working." with Yes/No/Cancel; Cancel quit setup, and the engine, the shell and the Run kept going. |
| Interactive install, **No** (stop) | ✔ The shell quit on the event (≈100 ms), `drain(stop)` stopped the Run, the engine's verified exit came 0.3 s later, then every file was replaced. No `mythra-*` or Run process was left. |
| Interactive install, **Yes** (wait), Run ending by itself after 40 s | ✔ The details showed "asked the engine (pid …) to wait" and "still waiting: 1 running (10s)"; the engine exited when the Run ended (17 s), then setup installed. |
| No running work | ✔ No prompt; the idle engine was stopped and setup went on. |
| Hard limit | ✔ `--installer-drain … wait 5` returned 22 after 5.2 s and left the engine draining with its Run (nothing killed). A following install with **No** logged "drain(wait) upgraded to drain(stop)" and completed. |
| Interactive uninstall with a Run going | ✔ Same prompt worded for uninstall; **No** stopped the Run, then the folder, shortcuts and uninstall entry went. The details end with "Kept your threads and settings in C:\Users\…\.mythra\code-beta, and the voice key in Credential Manager." `mythra.db`, logs and outputs were still there. |
| Silent uninstall with a Run going | ✔ Refused: files and uninstall entry stayed. |
| Silent uninstall, app open, engine just drained by hand | ✔ The still-open shell had already started a new engine (the race the shell-first order exists for); the uninstaller quit the shell, stopped that engine and removed everything, including the folder. |
| 1.x | ✔ `%LOCALAPPDATA%\Mythra Code\` and its uninstall entry untouched throughout. |

Not checked: the "app still open" (20) and "engine not answering" (21/201) paths, which need an
old shell without the quit event or a hung engine; the reinstall page's "uninstall before
installing" on a real upgrade between two versions, and `/UPDATE` (checked in M7.5, below); the
wait-timeout prompt inside setup (only the helper's exit code, at a 5 s limit). An installer window
left open on its Finish page keeps `%LOCALAPPDATA%\Mythra Code Beta` as its working directory, so an
uninstall run meanwhile leaves the empty folder behind (PLATFORM-028); that only happened in QA.

## Verified on the PC for the window frame (2026-12-20)

Windows 11 Home 10.0.26300 at 96 DPI. Port 5173 was held by another agent's `dev:ui`, so instead of
`pnpm desktop:dev` the shell was built with `tauri build --debug --no-bundle --config
src-tauri/tauri.dev.conf.json`: the dev identity, serving the built `apps/web` from
`http://tauri.localhost`. `MYTHRA_HOME` pointed it at a data root seeded by the fake UI engine.
Clicks and drags were real mouse input. Shots in light and dark, restored and maximized, are in
`%LOCALAPPDATA%\mythra-dev\shots\chrome\`.

| Check | Result |
| --- | --- |
| Frame | ✔ No native title bar. The app-drawn buttons sit in the toolbar's caption zone, and the shadow and rounded corners stay. |
| Minimize, maximize, restore | ✔ Maximized fills the work area (1920×1048, taskbar visible) and the glyph turns to Restore. Restore brings back the earlier size. |
| Snap Layouts | ✔ Hovering the app-drawn maximize button opens Windows 11's layouts flyout, and the button shows its hover. The target answers `HTMAXBUTTON` (9) and follows the button when the window is maximized. |
| Drag | ✔ The toolbar and the brand row move the window, and a double-click maximizes and restores. Drags still work after a double-click or a plain click (PLATFORM-031). The toolbar's buttons stay buttons. |
| Resize | ✔ The left, right and bottom edges (tao) and the top edge (Tauri's strip) hit-test as resize borders and resize the window. |
| Close | ✔ The app-drawn Close quits like the system's close: the engine logged `drain(wait)` and shut down, and no process was left. Keep running in the tray takes the same function but wasn't tried by hand. |
| Full-size viewer | ✔ The caption buttons stay above it and work; it can be maximized while open. The app behind it is inert, Tab stays inside, ← and → step, and Esc closes it and gives focus back. |
| Ctrl+K palette (rebuilt after merging main) | ✔ The brand row's ⌕ opens the palette without moving the window, and the row's empty space still drags it. With the palette open, the caption buttons stay above its scrim, and Maximize and Restore work. |

## Verified on the PC for visuals in the built app (2026-12-20)

Windows 11 Home 10.0.26300, WebView2 159.0.4402.72. The shell was built with `tauri build --debug
--no-bundle --config src-tauri/tauri.dev.conf.json` against the shared Cargo target. `MYTHRA_HOME`
pointed it at a fake engine seeded with the dev-ui threads plus one QA thread: an agent page sent
through `mythra_show`, and two hostile probes written as fenced `html`. No paid provider turn ran.
Checks inside the frames went through WebView2's debugging port. Shots in light and dark are in
`%LOCALAPPDATA%\mythra-dev\shots\visuals-built\`.

| Check | Result |
| --- | --- |
| Chart, Mermaid diagram, agent page | ✔ All three draw inline and full size, in light and dark. Every frame, the hidden Mermaid renderer included, has `src="http://mythra-frame.localhost/"`, `sandbox="allow-scripts"` and no `srcdoc`. Before the fix all three stayed at "Drawing the chart…". |
| Inside a frame | ✔ `location` is the host page and `origin` is `null`. `parent.document`, `localStorage`, `document.cookie` and `top.location` throw `SecurityError`. `fetch` to the web and to `http://ipc.localhost` fails, and a WebSocket to 127.0.0.1 never opens. |
| The shell's IPC from a frame | ✔ Tauri's IPC script is there (PLATFORM-033), but `invoke('engine_connection')` and `invoke('shell_window_toggle_maximize')` got no answer, and the window didn't change. A raw `chrome.webview.postMessage` did nothing. |
| A frame navigating to the app | ✔ `location = "http://tauri.localhost/"` ended on an error page (`frame-src`). |
| Reports to the app | ✔ The frames' heights (320, 209 and 152 px), a thrown error ("Its script reported an error: …") and a blocked fetch ("This page tried to load data from example.com. Visuals have no network access.") all reach the app. |
| The document goes in once | ✔ A visual that counts messages got none from the app after it loaded. Writing the document fires `load` again, and before the fix that load sent the document into the visual a second time. |
| Theme switch | ✔ Switching light to dark live rebuilt each visual in a new frame. |
| Browser fallback | ✔ The same UI in headless Chrome, with Vite started the way `pnpm dev:ui` starts it: the three visuals draw from `srcdoc` with `sandbox="allow-scripts"`. |
| Quit | ✔ The app-drawn Close, then "Stop them and quit": the engine drained and exited, and no process was left. |

## Verified on the PC for M7.5 (2026-12-21)

Windows 11 Home 10.0.26300, WebView2 159.0.4402.72, with RivaTuner's overlay running. The builds are the
staging kit's (about 30.2 MB each), next to an installed 1.37.3 and beta. Shots of the real app, light and
dark, and of its questions are in `%LOCALAPPDATA%\mythra-dev\shots\updates\`.

| Check | Result |
| --- | --- |
| `pnpm staging:drill` ([what it proves](../../docs/operations/update-drill.md)) | ✔ Passed 10 times out of 11 on this code, twice with fresh builds, the last time merged with M4 and M5. The one failure was 1.37.3's: the overlay crashed its web view before it offered the update, and 1.x doesn't recover (PLATFORM-021). The drill opens it again now, and passed 7 times out of 7 since. From the click to a working new version: 11–19 s from 1.37.3 to 2.0.0, 15–27 s from 2.0.0 to 2.0.1 with its files being scanned, 17–28 s to 2.0.2 with work to stop. Setup leaves exactly the files of a fresh install. |
| Settings › General › Updates | ✔ "You have the latest version."; without the feed, "Couldn't check for updates. Check your connection and try again."; "Version 2.0.2 is available." with "Update to 2.0.2…". That button opens the question: "Not now" changes nothing, "Update and restart" installed 2.0.2. |
| Tray | ✔ "Check for updates…" turns into "Update to 2.0.2…". |
| Toast | ✔ It arrives in the notification center. Its popup never showed on this PC (probably Do Not Disturb), so clicking it wasn't tried. |
| "Wait, then update" with a Run that ends by itself | ✔ The old version went on until the command ended by itself. Then 2.0.2 installed and opened, with the thread still there. |
| Nothing newer, and a download that isn't there | ✔ "You have the latest version, 2.0.1." and "The update couldn't be downloaded. Check your connection and try again." |
| The downloaded setup | ✔ Gone from `%TEMP%` a minute after the new version had started (PLATFORM-040). |
| Uninstalling right after the app closed, 10 times | ✔ Nothing was left, 10 times out of 10 (PLATFORM-025). |
| WebView2's browser process ended (PLATFORM-021) | ✔ A new window within seconds, 9 times, 6 of them while the app was starting. The shell and the engine were the same processes, the new page reached both, the Snap Layouts target was over the maximize button, and the taskbar button kept its dot. One of the 6 was a real crash in the overlay (`RTSSHooks64.dll`). |
| The page's process ended | ✔ Reloaded in place, still in Settings. |
| The third crash in two minutes | ✔ The window closed and the app asked. After "Not now" the app stayed in the tray, and starting it again made a new window. "Open it again" did too. |
| A crash while the window is hidden | ✔ Nothing appeared until the app was opened again. |

Not checked: a click on the toast's popup; a click on the tray's entry (the drill uses `--update`, which
calls the same function); an engine that doesn't stop during an update, which shows an error and changes
nothing; a download that breaks off halfway.

## Verified on the PC for notifications (2026-12-22)

Windows 11 Home 10.0.26300. A debug build with an identity of its own, on a fake engine with scripted
agents: a run with two checks, and one that asks for approval. A hook that isn't in the code wrote each toast
to `shell.log` instead of showing it, and played the click on the last one through `notify::navigate`. The
window was put in front with a real mouse click.

| The window | What was told | After the click |
| --- | --- | --- |
| In front, on the thread | ✔ Nothing: not its approval, and not that it finished | |
| In front, on another thread | ✔ One "Approval needed" | ✔ The thread, with the request on screen |
| On the thread, behind another window | ✔ One "Approval needed" (and "Follow-up started", because the script sent the message, not the window) | |
| In the tray | ✔ One "Approval needed" and one "Finished", and nothing more when the page was reloaded | ✔ The finished run's Receipt, although the Inbox had news too. A reload later doesn't go there again |
| Minimized | ✔ One "Checks failed", for a run with one check failed and one passed | ✔ Its Receipt |
| In the tray, the page still loading | | ✔ The thread |
| In the tray, opened without a click | | ✔ The Inbox, as before |

Not checked: a click on a real toast's popup. What a click calls was, and it's the same function.

## Verified on the Mac (2026-12-24, macOS 27.0.1, M4)

The signed beta with a data root of its own, driven with `--qa`; real turns with Claude Haiku.

| Check | Result |
| --- | --- |
| Signed and notarized | ✔ `Accepted`, stapled, `spctl`: `source=Notarized Developer ID`. The engine starts with no Node on the PATH and only `allow-jit`. |
| First launch | ✔ The welcome scene with its music, before any input, then every step of the setup. |
| A thread | ✔ Models listed, a permission asked for, files written; file links and Show in Finder open Finder; charts and diagrams drawn, in light and dark. |
| Undo, Redo, Receipt, Keep, Land | ✔ With the Git that comes with macOS. No `.DS_Store` in the commit (PLATFORM-106). |
| Search, scroll, terminal | ✔ ⌘K finds words in conversations; scrolling up keeps its place; zsh opens in the thread's folder. |
| The app killed with SIGKILL | ✔ The engine lives on; the next start attaches in about 1 ms, on the same thread. |
| Close, Dock Quit | ✔ Both leave nothing running. With "keep running", the app stays in the menu bar and `open` brings it back. |
| GitHub sign-in | ✔ Opens the browser and takes only the right answer back; Cancel works. With a real account: signed in, only the scopes `repo` and `workflow`, private repositories listed, and Sign out removes the keychain entry. |

| Full screen, ⌘W, ⌘Q | ✔ ⌃⌘F there and back, and the header closes the gap for the three buttons, which macOS hides. ⌘W and ⌘Q, sent as key events, leave nothing running. |
| `--installer-status`, `--installer-drain` | ✔ The number of running agents; then the app and its engine gone, with exit code 0 (PLATFORM-107). |
| Microphone | ✔ macOS asks, with our text. Not answered: only someone at the Mac can. |
| Notification | ✔ macOS shows its question whether the app may send any. The notification after it wasn't seen, for the same reason. |
| Opening a downloaded copy | ✔ A notarized staging build with a download's quarantine mark: Gatekeeper accepts the disk image and the app, and shows its usual "downloaded from the Internet" question. |

Not tried: macOS before 27, an Intel Mac (not built), a click on the menu bar icon, how the disk image's window looks.
