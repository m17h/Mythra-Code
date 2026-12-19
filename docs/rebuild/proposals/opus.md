# Mythra Code 2.0: rebuild proposal (Opus)

Author: Claude Opus 5.5, 2026-12-19. Independent proposal; to be reviewed against the Astra proposal
and merged into `docs/rebuild/PLAN.md`.

Research behind it: the 1.37.3 source (README, roadmap, `docs/`, `src/lib/engine`, `src-tauri/src`),
the live 1.x data on this PC (`%APPDATA%\com.kiwi.harness`, read-only), T3 Code at `f012147a`
(architecture, provider, testing and user docs), Agent Relay's on-disk layout and settings, and
Mythra Work's catalog entry for Mythra Code.

---

## 1. Product thesis

### What working with agents should feel like in 2027

Agents are cheap now, and your attention is the scarce part. A developer in 2027 runs 5–15 agent runs a day
in parallel, across Claude and GPT, on two machines. Generating code isn't what slows them down. These three things do:

1. **Saying precisely what "done" means**, so a run can be judged without rereading the conversation.
2. **Knowing which of fifteen runs needs you now**, and only those.
3. **Trusting and landing the result**: checks actually ran, another model looked at it, and it merged cleanly.

T3 Code sets a high bar, and it gets a lot right: the server/client split, event-sourced state, honest
provider capabilities, recorded replay tests, phone and remote access. But its unit of work is the
**conversation**. You still find out what happened by opening threads and reading timelines,
"verified" means the agent *said* it ran the tests, and the plan that defines the work lives
somewhere else. It is also enormous (10+ providers, 40k files, workflows engine, issue trackers,
tunnels), which a single maintainer can't and shouldn't match.

**Mythra Code's unit of work is the outcome**: a task with a definition of done that lands as a
verified change. Conversations still exist, one click away, but the app is organized around
deciding and landing.

### Five ideas that make it better than T3 Code, not a clone

1. **Plans are the spine.** A plan is a Markdown file in the repo with checkboxes. That is exactly how this
   rebuild is being run. Mythra parses `PLAN.md`-style files (headings = milestones, `- [ ]` =
   items, `[P]` = can run in parallel), shows them as a board, and dispatches items to agents:
   one item or a batch, each in its own worktree, provider chosen per item. When the work lands, the tick
   is committed with the change. There's no proprietary workflow language: plans are plain files
   that agents and humans both edit.
2. **The Desk, not a chat list.** Home is a queue of what needs you, ordered by what it unblocks:
   questions/approvals → failed checks → finished runs to review → running. Every finished run
   produces a **Receipt**: a three-line outcome, files and diff stats, checks that *Mythra* ran, risk
   flags (tests deleted or skipped, lockfile/dependency changes, CI or secrets files touched, very large diff),
   the agent's own structured report, and any second-opinion findings. You act from the receipt:
   **Land, Request changes, Hand off, Discard**. It's keyboard-first (`j/k`, `Enter`, `L`, `R`).
3. **Verified by default.** Each project declares its checks (detected once, confirmed by you, stored
   in `mythra.json`). After a run stops, the engine runs them in the run's worktree and records real exit codes and
   output. "Done" means the checks passed or you overrode them on purpose. One click sends the failures back to the
   same agent.
4. **Two providers, used together.** You pay for both Claude and GPT, so use both. **Second opinion**
   runs a read-only review of a finished run's diff on the *other* provider and pins the findings to
   diff lines in the receipt (per project: off / plan items only / always). **Race** dispatches one task to
   two providers in sibling worktrees, then shows the two receipts side by side so you can land one. **Hand off** continues a
   thread on another provider in the same worktree, with a deterministic handoff document built from
   the database, so no lossy model summary is involved.
5. **Your setup, everywhere (Agent Relay).** Every agent in Mythra, on every machine, sees the same
   skills and instructions, and you can see exactly what each one will get before you send. A skill
   picker works even for providers with no native skills support.

The engine runs as its own process and keeps working when the window closes, with phone access. In T3 Code
that's table stakes, so it's the foundation here, not a differentiator.

### What I would NOT build (for 2.0)

- **No terminal, file editor, file browser or in-app web preview.** "Open in editor" and "Open in terminal"
  launch your own tools at the worktree path. Mythra is not an IDE.
- **No workflow language, automations, schedules, crews or Mythra-managed sub-agent bridge.** Provider-native
  sub-agents are shown in the timeline. Mythra's own parallelism comes from Plans and Race.
- **No first-class OpenRouter, LM Studio or custom OpenAI endpoints.** Because Mythra uses your own Codex
  config, any provider you set up in `~/.codex/config.toml` shows up in the model list anyway.
- **No API key storage at all.** Providers own their own sign-in. Mythra shows which auth source is in use.
  That also removes the keychain code and the Windows 2,560-byte credential cap.
- No cost estimates, pricing catalogs or spending limits. Only the usage and rate limits that providers report.
- No voice input, theme editor (light/dark plus accent only), language servers, spell checking, preference learning, i18n,
  telemetry, Linux or Intel Macs.
- No home-made LAN discovery or TLS pairing protocol. Remote access goes over Tailscale.
- No native mobile app. The phone gets a PWA served by the engine.
- **Feature budget rule:** adding anything not on the milestone list means deferring something
  else or getting Morgan's explicit sign-off, recorded in `docs/decisions/`.

---

## 2. Architecture

### Process model

```
 Desktop shell (Tauri 2, Rust, <1.5k lines)        Phone / other machine
   window · tray · updater · notifications           (PWA or desktop UI)
   deep links · spawns & supervises engine                  │
          │ spawn (detached) + engine.json                  │ HTTPS via Tailscale Serve
          ▼                                                 ▼
 mythra-engine (Node 24 LTS sidecar, TypeScript)  ◀── WS /ws · HTTP /app · HTTP /mcp
   store (node:sqlite, WAL) · thread actors · lifecycle state machine
   git (worktrees, checkpoints, land) · checks runner · receipts · plans · relay
          │ stdio
          ▼
   claude (Agent SDK → user's installed Claude Code)   codex app-server   ACP agents (2.x)
```

- **The engine is its own OS process**, spawned by the shell *detached* (Windows:
  `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW`; macOS: `setsid`), so closing,
  reloading or crashing the window never touches running work.
- **One engine per user.** The engine takes an OS file lock on `~/.mythra/code/engine.lock` and writes
  `engine.json` (pid, port, version, local token; user-only permissions). On launch the shell reads `engine.json` and calls
  `/health`. If the engine is alive and the same version, it connects. If it's alive but older, it asks it to drain and exit when idle,
  then starts the new one. If it's dead, it spawns a fresh engine.
- **Lifetime.** The engine stays up while any turn is running or queued, or any client is connected.
  Otherwise it exits after 10 idle minutes, unless "Keep running in background" is on (needed for
  phone access; it adds a login item). Quitting from the tray asks whether to stop running agents.
- **Crash recovery.** On startup, any turn still recorded as `running` whose process is gone becomes
  `interrupted` with a visible **Resume** action. Nothing is replayed silently.

### Stack choices (chosen on merit, not for the old updater)

- **Engine: TypeScript on Node 24 LTS, shipped as a sidecar binary.** Every protocol this app speaks is
  TypeScript-first: the Claude Agent SDK, Codex app-server's generated TS bindings, and the ACP SDK. Using the
  Agent SDK (pointed at the user's installed `claude` via `pathToClaudeCodeExecutable`, the way T3 Code
  does) removes a whole class of hand-rolled stream-json bugs that the 1.x Rust host
  accumulated. The engine and UI share one schema package. Vitest runs in milliseconds, where `cargo test`
  takes minutes on Windows, which matters when every task is one agent session. Built-in `node:sqlite` means
  **no native modules**, so packaging stays trivial. Node rather than Bun because Node has the most
  reliable child-process and pipe behaviour on Windows. Plain TypeScript and Zod, **not Effect**: agents
  make fewer mistakes in plain code, and the protocol is small.
- **Shell: Tauri 2, kept thin.** I compared it with Electron on merit. Once the engine runs out of process,
  the shell only does windows, tray, updater, notifications and deep links. Electron would add
  ~150 MB and a second runtime and buy nothing the engine split hasn't already solved. The WebView2
  throttling problems in `backend-split.md` came from running the engine *inside* the renderer.
  Tauri also matches Morgan's other apps: Mythra Work detects and uninstalls apps by Tauri NSIS
  conventions, and Relay and Work are Tauri. The one real downside is WKWebView on macOS. To limit it,
  set `LSMinimumSystemVersion` 13.0 (modern Safari; every Apple-silicon Mac can run it) and dogfood on both OSes.
- **UI: React 19 + Vite + TanStack Router, Tailwind v4 + Radix primitives, TanStack Virtual for
  the timeline, Shiki for highlighting.** The same build loads in the desktop webview (bundled assets) and
  on the phone (served by the engine at `/app`). A small `platform` adapter detects Tauri.
- **Monorepo:** pnpm workspaces, TypeScript strict, Biome, Vitest, esbuild (engine bundle).

```
apps/desktop      Tauri shell (Rust) + tauri.conf.json + NSIS hooks
apps/engine       engine entry: wires packages, HTTP/WS server, lifecycle
apps/web          React UI (desktop + PWA)
packages/protocol     Zod schemas: commands, queries, topics, events; PROTOCOL_VERSION
packages/core         store, migrations, thread actors, lifecycle reducer, receipts, plans
packages/provider-kit adapter interface, normalized events, process utils, recorder, replay + contract suites
packages/provider-claude · provider-codex · provider-acp (2.x)
packages/git          worktrees, checkpoints, diffs, land, checks runner
packages/relay        Agent Relay + skills/instructions discovery
packages/import-v1    one-way reader for Mythra Code 1.x data
packages/client       connection, subscriptions, client store (shared by desktop and PWA)
```

### Provider adapter layer

One interface, with capabilities declared honestly. The engine and UI read **capabilities**, never provider names.

```ts
interface ProviderAdapter {
  id: ProviderId;                       // "claude" | "codex" | "acp:<agent>"
  detect(): Promise<Install>;           // binary, version, auth source; passive, never starts MCP/hooks
  models(): Promise<ModelInfo[]>;       // live catalog (Claude: list_models control request; Codex: model/list)
  capabilities(model): Capabilities;    // steer, interrupt, resume, approvals, questions, permissionModes, mcp, skills
  open(session: SessionSpec): Promise<Session>;  // cwd, model, permission mode, mcp servers, resume id
}
interface Session {
  send(input: TurnInput): AsyncIterable<NormalizedEvent>;
  steer?(text): Promise<void>; interrupt(): Promise<void>;
  respond(requestId, answer): Promise<void>; close(): Promise<void>;
}
```

`NormalizedEvent` is a closed union: `turn.started`, `text.delta`, `text.done`, `reasoning.delta`,
`tool.started|updated|done` (kind: `command | edit | read | search | web | mcp | subagent | other`),
`request.approval`, `request.question`, `plan.updated`, `usage`, `turn.ended` with
`status: completed | interrupted | failed` and `error.kind: usage_limit | auth | crash | protocol | unknown`.

Rules carried over from 1.x and T3 Code, all of which become contract tests:

- Every terminal path settles open tools, sub-agents and requests.
- Stop is gated on the provider's turn-started signal.
- Work that outlives a turn (background sub-agents, queued steers) holds the turn open until the provider says it's done.
- Permission modes are the provider's own; Mythra never fakes one by auto-answering approvals.

**Claude:** one long-lived streaming-input session per active thread. That gives native steering and no
per-turn spawn, which replaces 1.x's warm-pool workaround.
**Codex:** one shared `app-server` process with automatic restart and a one-time RPC retry, using the user's own `CODEX_HOME`.

### Persistence: one source of truth

The **engine's SQLite database (`~/.mythra/code/mythra.db`) is the only durable state.** The engine is
the only writer. Every change goes through its thread's actor (a serialized mailbox) as a command, in one
transaction that writes the events, the projection rows and a command receipt for idempotency. Deltas are published only after commit.
Clients persist nothing about the domain. Even drafts live in the engine. `localStorage` holds only
throwaway view preferences such as panel widths. The provider-native stores (Claude session JSONL, Codex
rollouts) are referenced by session id for resume and never read to draw the UI.

Main tables:

- `projects`, `threads`, `turns`, `items` (the timeline)
- `events` (normalized provider events, pruned after 30 days)
- `receipts`, `check_runs`, `plan_links`, `requests` (approvals and questions)
- `drafts`, `settings`, `devices`, `command_receipts`, `imports`

Migrations are numbered, forward-only and tested on fixture databases.

### Client protocol

- **Transport:** WebSocket `/ws`, JSON-RPC 2.0 framing. The first call is `hello {protocol, client{kind,version,id}, token}`, answered by
  `{engineVersion, protocol, capabilities}`. The engine supports protocol N and N-1. An older client gets an
  "update this device" screen instead of failing in strange ways.
- **Calls:** commands (`thread.create`, `turn.send`, `turn.steer`, `turn.stop`, `request.answer`,
  `receipt.land`, `plan.dispatch`, and so on) each carry a client-generated `commandId`, so retries are safe. Queries
  return paged, bounded data (`thread.items`, `diff.file`).
- **Subscriptions:** `sub {topic, since?}` for `desk`, `projects`, `thread/<id>`, `settings`. The engine
  sends a snapshot, then deltas with a per-topic sequence number. On reconnect with `since`, it catches up from an in-memory ring,
  or sends a fresh snapshot. Streaming text is merged into one delta every 50 ms per thread.
- **Security:**
  - Locally the engine listens on `127.0.0.1` with a random port, requires the token, and rejects bad `Origin` headers
    (a browser page could otherwise reach the local socket).
  - Paired devices get revocable tokens with scopes: `view`, `act`, `full`.
  - The engine also serves `/mcp` (streamable HTTP, token per session) for agents. The tools are
    `mythra_report` (structured outcome: summary, what was verified, risks, follow-ups), `mythra_plan_read` and
    `mythra_plan_update_item`.

### Desktop, phone and other machines

- **Desktop** loads bundled UI assets and connects to the local engine. It uses Tauri commands only for shell features.
- **Phone:** "Access from other devices" runs `tailscale serve` in front of the engine. That gives real HTTPS, which a PWA
  and Web Push both need. Pairing works by scanning a QR code with a one-time code, which issues a device token. The phone installs the PWA and gets
  push notifications for "needs you" items. Its main screens are Desk, Receipt and Approvals.
- **Other machines:** the desktop UI can add another machine's engine (Tailscale URL plus pairing). The
  sidebar groups everything by machine. Each thread lives on exactly one machine, and nothing falls back to the local machine.
  If Tailscale isn't installed, the app explains how to set it up. There's no home-made LAN protocol.

---

## 3. Agent Relay integration

**Detection** (in `packages/relay`, passive, re-checked on file changes):

1. Read `{APPDATA | ~/Library/Application Support}/com.mythra.agentrelay/settings.json` for
   `libraryPath`, `agents.{claude,codex}.{enabled, skillsDir, globalFilePath}` and `sync.git.enabled`.
2. Validate the library: `library.json` (`version`, `skills`, `options`) plus `skills/` and `machines/`.
3. Check for the helper skill at `~/.claude/skills/agent-relay/` with its `.agent-relay-builtin` marker. It provides
   `scripts/relay.ps1 | relay.sh sync|status`.

The result is one of `active`, `installed-not-set-up` or `absent`.

**Making skills and instructions available to every provider:**

- **Claude** runs with `settingSources: ["user", "project", "local"]`, so Claude Code loads
  `~/.claude/skills` (where Relay links its skills), `~/.claude/CLAUDE.md` and project files
  natively. This **reverses 1.x's isolation** (`--setting-sources ""`) on purpose: Mythra runs your
  agent the way you configured it. A per-provider "Isolated" switch brings back the old behaviour.
- **Codex** uses the user's own `CODEX_HOME`, not 1.x's private one. Codex then reads `~/.codex/skills`,
  `~/.agents/skills` and `~/.codex/AGENTS.md` natively, and sign-in is shared with the Codex CLI.
- **Providers without native skills** (ACP agents): Mythra adds a short **skills index** to the
  session instructions (name, description and absolute `SKILL.md` path for each skill), which the
  agent reads when needed. It also prepends the global `AGENTS.md`. The index is built from the Relay
  library, plus any other skill folders, deduplicated by real path.
- **Skill picker** (`/` in the composer): lists every discovered skill, marked with which providers
  load it natively. Picking one inserts an explicit reference, "Use the `<name>` skill at `<path>`", which
  works with any provider.
- **"What this agent sees" panel**, per thread: the instruction files and skills that this provider will load, with the
  Relay sync status. **Sync now** runs the Relay helper script and shows its report.
- Mythra is **read-only** towards the Relay library and the skill folders. It never writes or links skills itself.

**When Relay is absent,** the same discovery runs straight on `~/.claude/skills`, `~/.codex/skills`,
`~/.agents/skills` and the global instruction files. Nothing breaks, and there's simply no library or Sync
button. Settings shows one line you can dismiss: "Keep skills and instructions in sync across your machines
with Agent Relay", linking to the Mythra Work download.

---

## 4. Update continuity and old data

**Verdict: with this stack, auto-update from 1.x is cheap, so take it, but behind a go/no-go test run
in Milestone 1.** It costs little because the shell is Tauri 2 either way. Continuity only requires keeping
values that are invisible to users:

- identifier `com.kiwi.harness`, product name `Mythra Code`, main binary `mythra-code`
- the two minisign updater keys (already one per machine)
- the same endpoint URL, Windows NSIS in `currentUser` mode, and asset names
  `MythraCode_<v>_aarch64.app.tar.gz` and `MythraCode_<v>_x64-setup.exe` (each with a `.sig`)

Keeping `com.kiwi.harness` is even an advantage: Mythra Work's catalog finds Mythra Code by that bundle id,
by `mythra-code.exe` and by `HKCU\Software\kiwi\Mythra Code`. If the test run fails in a way that would take more than
about two sessions to fix, switch to the reinstall path below. Nothing else in this plan depends on that choice.

### Shipping 2.0.0 through the updater

- **Config:** `apps/desktop/src-tauri/tauri.conf.json` carries version `2.0.0`, the values above, the macOS pubkey copied
  exactly, and `createUpdaterArtifacts: true`. `tauri.windows.conf.json` carries the Windows pubkey exactly. A
  **continuity test** in `pnpm check` asserts the identifier, product name, binary name, both pubkeys and
  the endpoint byte for byte, so an agent cannot change them by accident.
- **Sidecar:** the Node 24 binary (pinned version and SHA-256) ships as `externalBin` `mythra-engine`, with the engine
  bundle as a resource.
  - **macOS:** sign it with hardened runtime plus `com.apple.security.cs.allow-jit` and
    `allow-unsigned-executable-memory` (V8 needs both), then notarize the whole app. This happens on the MacBook.
  - **Windows:** an NSIS `installerHooks` `NSIS_HOOK_PREINSTALL` stops `mythra-engine.exe`, because a running
    sidecar locks its file and the update would fail.
- **2.x update flow in the shell:**
  1. Check on launch and every 6 hours.
  2. If turns are running, show "Update ready, restarts when agents are idle".
  3. Ask the engine to drain and exit, and wait for its pid.
  4. `downloadAndInstall`, then relaunch.

  The flow never interrupts work.
- **Release tooling v2: each machine signs its own half.** There's no SSH-driven Windows build anymore.
  - `pnpm release:build <v>` runs on each machine. It builds and signs that platform with that machine's updater key,
    uploads to a **draft** release, and attaches a partial manifest.
  - `pnpm release:publish <v>` runs on either machine. It merges `latest.json` (`darwin-aarch64`, `windows-x86_64`),
    **verifies both signatures with minisign against the pubkeys in the repo config**, uploads the manifest
    and publishes as a **prerelease**.
  - `pnpm release:promote <v>` flips it to latest.

  GitHub's `releases/latest` (which 1.x installs and Mythra Work's API check both use) ignores
  prereleases, so a prerelease is invisible to real installs.

### Verifying safely before release

1. **Staging repo:** a public, releases-only `m17h/Mythra-Code-Staging` holds every alpha, beta and rc.
2. **Staging 1.x client:** build `1.37.3` from the old tag on each machine, changing one line: the updater endpoint becomes
   `https://github.com/m17h/Mythra-Code-Staging/releases/download/<tag>/latest.json`. It has the same keys,
   identifier and NSIS template.
3. **Isolated test installs:** install it in a **second local user account** on the PC and on the MacBook. A
   `currentUser` install keeps both the app and its data fully separate from Morgan's real setup. Copy Morgan's real 1.x data into
   that account to exercise the importer.
4. **Update drill**, written up in `docs/operations/update-drill.md`, covering:
   - the update installs
   - the app relaunches
   - the engine starts
   - 1.x data is imported
   - a second update (2.0.0-rc.1 → rc.2) works
   - a fresh install from the DMG and setup.exe works
5. **Final 2.0.0:** publish to the real repo as a **prerelease**, point the staging client at
   `.../Mythra-Code/releases/download/v2.0.0/latest.json`, and repeat the drill on the exact bits
   that will ship. Then `release:promote`.
6. **If 2.0.0 turns out bad after promotion:** `gh release edit v1.37.3 --latest` stops new
   installs from taking it straight away. Then fix forward in 2.0.1. An update can't be rolled back once installed.

### Fallback: the clean reinstall path

If the drill is a no-go, ship a final **1.38.0** from the old checkout on the MacBook. It adds only a banner
saying "Mythra Code 2 is a new app — download it" and nothing else. 2.0 then ships as a normal download. With the
same identifier, running the 2.0 installer replaces 1.x in place (same NSIS registry key on Windows, same
`.app` on macOS), so no uninstall step is needed in either case.

### First run with old data

Old data stays where it is (`{APPDATA}/com.kiwi.harness`, `~/Library/Application Support/com.kiwi.harness`) and is
never modified. New data goes to `~/.mythra/code`.

**Automatic one-way import on first run:**

- The engine copies `openkiwi.sqlite3` plus its `-wal` and `-shm` files to a temp folder and opens the copy read-only.
- It imports:
  - `kiwi.projects` (name, path, pinned), skipping paths that no longer exist
  - `kiwi.knownThreads`, `threadProjects` and `pinnedThreads` as **legacy threads** (title, provider, cwd, updatedAt)
  - `kiwi.claudeThread.*` transcripts as read-only timelines
- **Continue** on a legacy Claude thread resumes the real session (`resume: <session-id>` in the
  same cwd). Legacy Codex and Cursor threads lived in 1.x's private stores, so they continue through **Hand off** instead.
- The import is recorded in `imports` and is idempotent. A report says what came over and what didn't: automations,
  crews, checkpoints, themes, spending limits, paired devices, and any old worktrees (listed with their paths).

**Cleanup:** Settings → *Mythra Code 1.x data* shows the size and offers **Move to Trash**. That also removes the
old `com.kiwi.harness` keychain entries and the private `codex-home`, which holds an old ChatGPT login. A separate
PR in mythra-work updates the catalog's data groups to add `~/.mythra/code`.

---

## 5. Quality strategy

How this avoids 1.x's regressions:

- **Module boundaries, enforced.** dependency-cruiser runs in `pnpm check`:
  - `apps/web` imports only `client` and `protocol`.
  - `core` never imports a provider package; providers register through `provider-kit`.
  - Provider packages import only `provider-kit` and `protocol`.
  - `git` and `relay` are pure libraries with no engine imports.
- **File-size limits, enforced:**
  - Source files warn at 400 lines and **fail at 600**. Tests fail at 900.
  - Route components stay under 250 lines, and `App.tsx` under 150.
  - Exceptions need a line in `scripts/size-exceptions.json` with a reason.

  Without these limits you get an 11,571-line `App.tsx`.
- **The lifecycle is one pure reducer.** Thread and turn states and their transitions live in one place, with
  table-driven tests. The UI renders what the engine says the state is. It never infers state from timers.
- **Tests worth having** (the rest gets proven in the PR and not kept):
  1. Lifecycle reducer tables.
  2. **Provider replay tests:** real transcripts recorded with `MYTHRA_RECORD=1` (secrets scrubbed), replayed
     through the adapter into snapshots of normalized events.
  3. **Adapter contract suite**, which every adapter must pass: start, stream, early Stop, Stop mid-tool, approval round trip,
     question, process crash, usage limit, resume.
  4. **Git safety** on temporary repos: worktree create/remove, checkpoint capture/restore never touching
     `HEAD`, the index or ignored files, and land aborting on conflict.
  5. Importer on a scrubbed fixture of a real 1.x database.
  6. Protocol compatibility between versions N and N-1.
  7. The continuity test from section 4.
  8. Three end-to-end flows driven through the engine with the scripted fake provider: send → receipt → land,
     approval, and reconnect resume.

  There are no UI snapshot or cosmetic tests. **Budget: `pnpm check` under 90 s on the PC.** Flaky tests get
  quarantined the same day, with an issue. CI runs on GitHub Actions (`windows-latest`, `macos-latest`) for PRs.
- **Provider quirks get documented with IDs.** `docs/providers/{claude,codex,acp,platform,git}.md` hold entries in
  this form: `CLAUDE-012 — title; seen in <version/date>; symptom; handling; proof (fixture/test);
  status active|obsolete`. Code that handles a quirk cites it (`// quirk: CLAUDE-012`), and
  `scripts/check-quirks` fails if a cited ID is missing or an active quirk isn't cited anywhere.
  `docs/providers/compat.md` records the tested minimum versions; the engine warns below them.
  **Milestone 0 harvests these quirks from the old code before any adapter is written.** Examples found while
  researching this proposal:
  - a Claude result envelope missing after `end_turn`
  - steers dropped when a result is held
  - background sub-agents outliving `result`
  - empty thinking blocks unless the display is set by a flag
  - `--resume` replaying the first system prompt
  - the 32,767-character Windows command line limit
  - GUI apps on Windows missing Git and npm on `PATH`
  - Codex reserving built-in provider ids
  - terminal base64 chunks splitting UTF-8 sequences
  - billing surprises from an ambient `ANTHROPIC_API_KEY`
- **Rules for agents** (`AGENTS.md`, with `CLAUDE.md` pointing to it):
  - Run `pnpm check` before handing back.
  - Never change the continuity values.
  - Any provider event change comes with a fixture.
  - Every feature names its reverse action (archive/unarchive, land/undo).
  - Update the plan checkbox in the same PR that does the work.

---

## 6. Milestones

Each `- [ ]` is sized for one agent session. **[P]** means it can run in parallel with the other [P] items in
the same group once the items it depends on are done. Machine-bound items are tagged **(Mac)** or **(PC)**.

### M0 — Spec, skeleton, quirk harvest
Deliverable: the repo builds, `pnpm check` passes, and the specs and quirk registries exist.
- [ ] M0.1 Monorepo skeleton: pnpm, TS strict, Biome, Vitest, size and boundary checks, `pnpm check`.
- [ ] M0.2 `AGENTS.md`/`CLAUDE.md`, docs layout, glossary, `docs/decisions/` with the decisions in this proposal.
- [ ] M0.3 [P] `docs/spec/protocol.md` plus `packages/protocol` schemas for the core entities.
- [ ] M0.4 [P] `docs/spec/product.md` and `lifecycle.md`: Desk, Receipt, Plans, the state machine.
- [ ] M0.5 [P] Quirk harvest, Claude (old `lib.rs`, `claude_warm.rs`, `provider_auth.rs`; T3 provider docs).
- [ ] M0.6 [P] Quirk harvest, Codex app-server (old `codexEvents.ts`, `engine/codex*`, provider contract).
- [ ] M0.7 [P] Quirk harvest, platform and git (process launch, Windows paths and args, the worktree and checkpoint contracts).

### M1 — Prove the ship path
Deliverable: a hello-world `2.0.0-alpha.1` with the engine sidecar, which a staging 1.37.3 install updates into on both OSes, plus a go/no-go note.
- [ ] M1.1 Tauri shell skeleton with the continuity values and the continuity test; brand icons from `legacy/brand`.
- [ ] M1.2 (PC) Node sidecar packaging: pinned Node plus checksum, `externalBin`, detached spawn, `engine.json`, `/health`.
- [ ] M1.3 (PC) NSIS preinstall hook that stops the engine; check that uninstall leaves `~/.mythra/code` alone.
- [ ] M1.4 (Mac) Sign the sidecar with JIT entitlements, notarize, set `LSMinimumSystemVersion` 13.0.
- [ ] M1.5 Release tooling v2: `release:build`, `release:publish` (with minisign verification), `release:promote`, `release:status`.
- [ ] M1.6 Staging kit: staging repo, the 1.37.3-staging build recipe, and the second user account on each machine.
- [ ] M1.7 Update drill on (PC) and (Mac); write up `update-drill.md` and the go/no-go decision.

### M2 — Engine core
Deliverable: a headless engine that takes protocol calls and streams a scripted fake turn end to end.
- [ ] M2.1 [P] Store: `node:sqlite`, migration runner, schema v1.
- [ ] M2.2 [P] Lifecycle reducer plus its tables.
- [ ] M2.3 [P] `provider-kit`: interface, normalized events, process utilities (PATH fix, tree kill, stdin prompts), recorder, replay harness, contract suite.
- [ ] M2.4 Thread actors and the command bus (transactions, publish after commit, `commandId` receipts). Needs 2.1 and 2.2.
- [ ] M2.5 WS server: hello/auth/version, JSON-RPC, topics with sequence numbers and resume, Origin check. Needs 2.4.
- [ ] M2.6 [P] Scripted fake provider. Needs 2.3.
- [ ] M2.7 Engine lifecycle: lock, idle exit, drain-for-update, crash recovery. Needs 2.4.

### M3 — Providers
Deliverable: Claude and Codex threads work through the engine, including approvals, steering, Stop and resume after a restart, and they pass the contract suite on recorded replays.
- [ ] M3.1 [P] Claude: binary resolution (including Windows shims), version, auth source, model list.
- [ ] M3.2 Claude: Agent SDK streaming session, normalization, approvals and questions, steer, interrupt.
- [ ] M3.3 Claude: resume, usage-limit classification, a "subscription only" switch that clears API-key env vars.
- [ ] M3.4 [P] Codex: app-server supervision (restart plus one retry), initialize, `model/list`, rate limits.
- [ ] M3.5 Codex: thread start/resume, turns, item normalization, approvals, interrupt, steer.
- [ ] M3.6 (PC) Record and scrub replay fixtures for both providers and connect them to the contract suite.
- [ ] M3.7 [P] Mythra MCP at `/mcp` (`mythra_report`, plan tools), added to both providers' sessions.

### M4 — Git layer (all [P] after M2.3)
Deliverable: worktrees, checkpoints, diffs, landing and checks, tested on temporary repos.
- [ ] M4.1 [P] Worktrees: create (branch `mythra/<slug>`, setup command, short paths), list, remove with safety checks.
- [ ] M4.2 [P] Checkpoints through a temporary index and hidden refs; per-turn diff; undo a turn.
- [ ] M4.3 [P] Diff service: cumulative and per-turn, file stats, untracked and binary files, large-file limits.
- [ ] M4.4 [P] Land: commit, then squash or merge into base (abort on conflict) or push and open a PR via `gh`; tick the plan item in the landing commit.
- [ ] M4.5 [P] Checks runner and `mythra.json` (checks, setup, plan globs); detect candidate checks.

### M5 — Desktop UI core
Deliverable: an app Morgan can use daily: projects, threads, timeline, composer, approvals, settings.
- [ ] M5.1 Client runtime, routing, layout, theme (light/dark/accent), animated logo on new threads.
- [ ] M5.2 [P] Sidebar (grouped by machine and project), new-thread flow (worktree by default), Scratch project.
- [ ] M5.3 [P] Virtualized timeline: streaming text, grouped tools, command output, edits, sub-agent activity.
- [ ] M5.4 [P] Composer: send, queue, steer, stop, images, model and permission pickers, skill picker.
- [ ] M5.5 [P] Approval and question cards.
- [ ] M5.6 [P] Shell: tray counts, notifications, deep links, update UI, open in editor/terminal.
- [ ] M5.7 [P] Settings: providers, Relay, project config, diagnostics export.

### M6 — The Mythra layer
Deliverable: Desk, Receipts, Plans, Second opinion, Race, Hand off.
- [ ] M6.1 Receipt builder: diff summary, checks, `mythra_report`, risk-flag heuristics (table-tested).
- [ ] M6.2 [P] Desk view and keyboard flow.
- [ ] M6.3 [P] Receipt view: diff with pinned findings; Land, Request changes, Hand off, Discard.
- [ ] M6.4 [P] Plans: parser (headings, checkboxes, `[P]`), board view, item↔thread links, single and batch dispatch.
- [ ] M6.5 [P] Second opinion: read-only review on the other provider; findings land in the receipt.
- [ ] M6.6 [P] Race: two providers in sibling worktrees, comparison view, land one and archive the other.
- [ ] M6.7 [P] Hand off: deterministic handoff document; continue on another provider in the same worktree.

### M7 — Relay and skills (M7.1 can start right after M0)
Deliverable: Relay detected, per-provider "what this agent sees", Sync now.
- [ ] M7.1 [P] `packages/relay`: detection, skill discovery with real-path dedupe, file watching.
- [ ] M7.2 Provider wiring: Claude setting sources, Codex user home, skills index for ACP, the "Isolated" switch.
- [ ] M7.3 [P] UI: "What this agent sees" panel, skill picker data, Sync now, the hint shown when Relay is absent.

### M8 — Import 1.x ([P] with M6)
Deliverable: the first run imports 1.x projects and threads; the old-data panel works.
- [ ] M8.1 Importer on a temporary copy, idempotent, tested on a scrubbed fixture database.
- [ ] M8.2 [P] Legacy thread view; Continue (Claude resume, Hand off for the others).
- [ ] M8.3 [P] Old-data panel with Move to Trash (including keychain entries); PR to the mythra-work catalog.

### M9 — Remote (can slip to 2.1)
Deliverable: the phone PWA works over Tailscale, and the MacBook UI can drive the PC's engine.
- [ ] M9.1 Pairing (QR plus code), scoped device tokens, revocation.
- [ ] M9.2 [P] `tailscale serve` integration, status and guidance.
- [ ] M9.3 [P] PWA: manifest, service worker, mobile Desk/Receipt/Approvals, Web Push.
- [ ] M9.4 [P] Multiple machines in the desktop UI.

### M10 — ACP adapter (can slip to 2.1)
- [ ] M10.1 Generic ACP adapter following the spec strictly, Cursor Agent detection, contract suite.

### M11 — Release 2.0
Deliverable: 2.0.0 promoted to latest.
- [ ] M11.1 Two-week dogfood of 2.0.0-beta on both machines through the staging channel; triage.
- [ ] M11.2 [P] Rewrite the README and user docs; release notes that list what was dropped and why.
- [ ] M11.3 Push to `m17h/Mythra-Code` without a force push: `git merge --allow-unrelated-histories -s ours origin/main`
      keeps the new tree and keeps the 1.x history reachable. Tag `v1-final`.
- [ ] M11.4 Publish 2.0.0 as a prerelease, run the drill on the exact artifacts, promote, watch issues for 72 h.
- [ ] M11.4-alt (only if M1.7 is no-go) Ship 1.38.0 from the old checkout (Mac) with the "Get Mythra Code 2" banner.

Rough size: about 65 sessions. The critical path is M0 → M1 → M2 → M3 → M5 → M6 → M11, and M4, M7 and M8 run alongside it.

---

## 7. Risks and open questions

### Risks

1. **Provider churn.** Claude Code and the Codex app-server change every week. *Mitigation:* the SDKs,
   isolated adapters, replay fixtures, tested minimum versions, and a recording mode for capturing new behaviour quickly.
2. **Anthropic policy on third-party apps driving subscription sign-ins.** *Mitigation:* Mythra drives the user's own
   installed Claude Code (as 1.x and T3 Code do), shows the auth source, and supports API-key billing configured
   in Claude Code itself.
3. **Node sidecar signing and notarization on macOS.** This is front-loaded in M1.4. The fallback is `bun --compile`, or
   Node SEA with the same entitlements.
4. **Locked files during a Windows update.** *Mitigation:* the drain-before-install flow plus the NSIS hook, both covered by the drill.
5. **Second-system bloat.** *Mitigation:* the "not building" list, the feature budget rule, file-size and boundary checks.
6. **Users losing 1.x features** (Cursor, OpenRouter/LM Studio as first-class providers, terminal, automations, voice,
   spending limits). *Mitigation:* say so plainly in the release notes; Codex config and ACP cover some of it; M10 brings Cursor back.
7. **The rebuild is long** (about 65 sessions) and only Morgan reviews it. *Mitigation:* parallel [P] items and the
   Desk/Receipt flow itself. Mythra should be usable for building itself from M6.

### Open questions for Morgan

1. Do you approve the cut list? The big ones are the terminal, automations and schedules, crews, first-class OpenRouter and
   LM Studio, voice, and spending limits.
2. Cursor in 2.0 (M10 becomes mandatory) or 2.1?
3. 1.x had tests disabled at your request. Do you approve the small, fast suite (under 90 s) plus CI described in section 5?
4. Can we create a public, releases-only `m17h/Mythra-Code-Staging` repo for update drills?
5. Should agents run with your own Claude and Codex config (hooks, MCP servers, skills) by default? Relay needs that, and it
   reverses 1.x's isolation.
6. Is `~/.mythra/code` the right data location (next to Relay's `~/.mythra/library`)?
7. Is Tailscale-only remote access acceptable for the phone and the second machine in 2.0?
8. Should the engine keep running after the window closes while agents are working (the proposed default)?
9. Git history: keep 1.x history under the new `main` (proposed, no force push) or start fresh?
