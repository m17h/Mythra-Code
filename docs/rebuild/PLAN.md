# Mythra Code 2.0: the plan

This is the single plan for rebuilding Mythra Code from scratch. Tick a box in the same change that
completes it. If the plan is wrong, fix the plan in its own change. Don't work around it.

**Where this came from.** Two planners, GPT-6.3 Astra and Claude Opus 5.5, wrote independent
proposals and then reviewed each other's. This merges them. Background reading, in order:

1. [BRIEF.md](BRIEF.md)
2. [proposals/astra.md](proposals/astra.md) and [proposals/opus.md](proposals/opus.md)
3. [reviews/astra-on-opus.md](reviews/astra-on-opus.md) and [reviews/opus-on-astra.md](reviews/opus-on-astra.md)

Where this plan and those documents disagree, this plan wins.

**Status:** agreed. Morgan answered most of the decisions on 2026-12-19; see
[section 9](#9-decisions-for-morgan). Work can start on M0.

---

## 1. What we're building

Agents are cheap now; Morgan's attention is the scarce part. He runs many agents at once, across Claude and
GPT, on two machines. What slows him down is:

- saying what "done" means;
- knowing which run needs him now;
- trusting a result enough to keep it.

T3 Code gets a lot right. It has a separate server, event-sourced state, honest provider capabilities,
handoffs, delegation across machines, and phone access. Mythra Code 2.0 treats all of that as table stakes.
But T3's unit of work is the **conversation**: you find out what happened by reading threads, and
"verified" means the agent *said* it ran the tests.

**Mythra's unit of work is a task with a definition of done, judged on evidence that Mythra collected itself.**

### The five ideas that set it apart

1. **Done criteria that persist.** Pin a sentence, a command, or a manual check from any message
   to the task. A pinned item is versioned, and every attempt inherits it. Only two things satisfy
   a criterion: results Mythra observed, or Morgan's explicit sign-off. An agent claiming "done" never does.
   There's no form to fill in before the first prompt.
2. **Receipts backed by evidence.** When a run stops, Mythra runs the project's approved checks itself.
   It records the exit codes and output against the exact tree hash.
   - The Receipt shows the outcome, files changed, checks with their results, and risk flags (tests deleted or
     skipped, dependency or lockfile changes, CI or secret files touched, a huge diff).
   - It also shows the agent's own structured report, kept visibly separate from what Mythra observed.
   - If the files change afterwards, the verdict goes **stale**. History is kept, and an override never
     shows as a pass.
   - For reproduction checks, the Receipt shows *base* against *attempt*: "Base failed · A passed · B passed,
     test removed".
3. **The Desk.** Home is a queue of what needs Morgan, across both machines, in this order:
   questions and approvals, failed checks, attempts ready to review, then running work. It's keyboard-first
   (`j/k`, `Enter`). Every action starts from a Receipt: **Keep**, **Request changes**, **Try another approach**
   (a sibling attempt at the original base, even after the first one finished), **Hand off** (to the other
   provider, with an editable, deterministic briefing), and **Discard**.
4. **Your setup, everywhere (Agent Relay).** Every agent on every machine sees the same skills and
   instructions. A "What this agent sees" panel shows exactly what a given provider will load before you send.
5. **Plans that dispatch work.** Markdown checkbox plans, like this file, show up as a board. You
   can send items to agents, and Mythra ticks an item on the base branch after its work lands. This comes
   late and stays thin, but it's how Mythra gets built once it's usable.

**The acceptance demo** is how 2.0 is judged:
- Leave two attempts running and close the app.
- Open it on the other computer.
- In under a minute, without reading either transcript, explain which attempt fixed the bug, which one
  changed a test, and what's still unverified.
- Edit a file and watch the relevant verdict go stale.

Run the same exercise in T3 Code for comparison.

### Also in 2.0 (Morgan, 2026-12-19)

- **Run button.** Each project gets a saved Run command, plus an optional "Before each run" setup command.
  "Find run command" has a model suggest one; finding never launches or installs anything.
  - Run executes in the thread's checkout, worktrees included, and its output shows in a Run panel.
  - Agents can start, stop and read Run through the agent tools. They need approval unless the thread has
    full access.
  - Nothing else on the market does this well, and Morgan loves it. It's a signature feature, not a
    leftover.
- **Voice input.** Dictation into the composer, using Morgan's own OpenAI or OpenRouter API key. That key is
  kept in the OS keychain, like every secret Mythra stores. It's a short key, so the old Windows credential-size
  problem doesn't apply.
- **Managed sub-agents across all providers.** This is a fundamental feature. An agent, during its own
  run, can start child agents on any provider and model, for example "have two Opus agents review this and
  a GPT agent write the tests". Each child runs in the shared checkout or in its own worktree.
  - Children appear as linked child threads. Their results flow back to the parent as tool results.
  - The parent can wait on them, check their status, cancel them, or send them follow-ups.
  - Stop cascades to the children, and children inherit the parent's permission ceiling.
  - Before a paid child launches, Mythra shows its cost source and scope.
  - **Model it on T3 Code's orchestration** (`delegate_task`, child threads, `task_status`,
    `task_cancel`, thread send/read). M0.11 studies how T3 does it.
- **Agents keep their terminals.** Claude Code and Codex run shell commands themselves, as they always
  have. Their commands and output show in the Work log.
- **An optional terminal panel for the user** (xterm). It's off until opened and runs in the thread's
  checkout. **Links in the output are clickable:** local server URLs such as `http://localhost:5173` open in
  the browser, and file paths open in the editor. The same link detection applies to Run output.
- **A Usage panel with estimated API costs.** It shows usage per provider, model, project and thread,
  with an estimated dollar cost from a maintained pricing table. Subscription usage shows the provider's
  reported limits. Its history covers all of the user's AI usage on this computer, inside Mythra or not,
  for any date range, with every token kind (decisions/0012).
- **Spending limits:** off by default, and available only for models billed to an API key. They warn at
  80% of a daily, monthly or per-thread budget, then pause new paid turns.

### Added by Morgan, 2026-12-19 (later in the day)

- **Easy project creation and setup.** Making a project, and getting it set up the way the user wants, is
  a guided flow, not just picking a folder:
  - new folder or Git repo, or an existing one;
  - project instructions;
  - default agents and models;
  - permissions;
  - checks and the Run command;
  - skills.

  The user can re-run or edit any of it later.
- **Easy project instructions.** View and edit a project's AGENTS.md, CLAUDE.md and their layers in one
  place, with the global layer from Agent Relay shown read-only. Mythra keeps the two files consistent when
  the user wants that.
- **Per-project agent configuration.** Default provider and model for each role (main, reviewer, tests
  and so on), permission mode, which skills are enabled, sub-agent limits, and the follow-up policy.
  Projects can share these settings as presets.
- **Agents can launch other threads in a project and follow up on them.** This is in addition to
  sub-agents. An agent can start a new top-level thread in the same project, on any provider. The
  launching thread records a **follow-up**: what to check and when ("when it finishes", "in 30 minutes",
  "when its checks pass"). Mythra wakes the launching thread at that moment with the other thread's status,
  so the agent actually follows up. Follow-ups show on the Desk and in both threads.
- **Customizable appearance, as in T3 Code:** themes, accent colour, fonts and density, all built on the
  design tokens.
- **Intuitive, fast, beautiful, fun.** Delight is a requirement, not polish for later.

### Not in 2.0, but planned for right after

These are **deferred, not cut**. The architecture leaves room for each of them.

- **Automations and schedules.** These need the engine running in the background, which 2.0 already
  supports.
- **Other providers** beyond Claude, Codex, OpenRouter and Cursor, only if an existing harness gives them
  agent abilities; no harness of our own (decisions/0008, 0010).

### Not planned

Each of these is listed in the release notes.

- **IDE features:** no editor or file browser. "Open in editor" and "Open in terminal" launch your own
  tools.
- **Orchestration:** no crews, workflow language or saved workflows (decisions/0010).
- **Providers:** 2.0 ships Claude, Codex, OpenRouter (through Codex) and Cursor (through its own agent CLI)
  (decisions/0010). LM Studio and custom endpoints for *agents* work only through the user's own Codex
  config, as best effort.
- **Importing 1.x data:** 2.0 starts fresh; 1.x keeps its own data (decisions/0011).
- **Sign-in:** providers handle sign-in for agents. Mythra shows which auth source is in use and refuses
  ambiguous billing.
- **Comparison features:** no automatic second opinions (only on request), no Race at dispatch (Try another
  approach replaces it), and no hiding provider names during a comparison.
- **Everything else:** no free-form custom CSS theme editor, language servers, spell check, preference learning, i18n,
  Linux or Intel Macs (anonymous usage counts are the one exception to no telemetry: decisions/0023). No home-made LAN discovery or pairing crypto. No native mobile app; the
  phone gets a web view.
- **Feature budget:** adding anything not in this plan means deferring something else, or getting
  Morgan's sign-off recorded in `docs/decisions/`.

---

## 2. Architecture

```
 Desktop shell (Tauri 2, Rust, thin)              Phone / other machine
   window · tray · updater · notifications           (web view / desktop UI)
   deep links · starts or attaches to the engine            │
          │ engine.json + /health                           │ Tailscale Serve (HTTPS) or SSH -L
          ▼                                                 ▼
 mythra-engine (TypeScript, Node 24 sidecar) ◀── WebSocket (JSON-RPC) on loopback only
   store (SQLite, dedicated DB worker) · thread actors · lifecycle reducer
   git (worktrees, snapshots, diffs, keep/land) · checks runner · receipts · relay · plans
          │ stdio, via mythra-spawn (tiny Rust helper: Job Objects / process groups)
          ▼
   Claude Code (official Agent SDK → user's installed claude)   codex app-server   ACP (2.1)
```

### Decisions

- **The engine is its own process.** It keeps running when the window closes, reloads or crashes.
  - **Start-up:** the shell reads `engine.json`, calls `/health`, and attaches to a live engine of the same
    version. A live engine of an older version is drained before it's replaced. If no engine is running,
    the shell starts one, detached from the window.
  - **One engine per user and profile,** enforced by an OS file lock.
  - **Idle exit:** the engine stops after 10 idle minutes with no clients, no running work, and nothing
    waiting on a decision. The exception is "Keep running in background", which phone access needs.
  - **Closing the window** quits the app and the engine by default; a setting keeps it running in the tray
    instead (decisions/0007). Closing it while agents work asks once: leave them running, stop them and
    quit, or cancel.
- **Engine: TypeScript on Node 24 LTS (pinned), bundled with esbuild, shipped as a Tauri sidecar.**
  The reason is the Claude Agent SDK, which is TypeScript-only and tracks the control protocol that
  1.x hand-rolled and kept breaking. The engine and the UI also share one schema package.
  - **The choice is conditional on the M0 spike** (M0.8–M0.10). If the spike fails, we switch to Rust
    before any engine code exists.
  - **SQLite:** use `node:sqlite` if the spike shows it's stable on Node 24; otherwise use `better-sqlite3`.
    Either way, all database access goes through a dedicated worker, so a big import never blocks Stop or
    approvals.
- **`mythra-spawn`:** a Rust helper of about 150 lines. On Windows it puts each provider process tree in
  a Job Object that kills the whole tree on close; on macOS it uses process groups. Processes are never
  killed by image name or by a stale PID.
- **Shell: Tauri 2, kept thin** (under about 1.5k lines of Rust). It handles windows, the tray, the
  updater, notifications, deep links and engine bootstrap. Electron would add about 150 MB and solve nothing
  that the engine split hasn't already solved.
  - Mythra Work and Agent Relay are Tauri too.
  - macOS needs version 13 or later, for a modern WKWebView.
- **UI:** React 19, Vite, TanStack Router, Tailwind v4 with Radix primitives, TanStack Virtual for the
  timeline, and Shiki for code. The same build runs in the desktop webview and is served by the engine as
  the phone view.
- **Monorepo:** pnpm workspaces, strict TypeScript, Biome, Vitest. Plain TypeScript with Zod; no Effect.

```
apps/desktop          Tauri shell + mythra-spawn
apps/engine           entry: wires packages, HTTP/WS server, lifecycle
apps/web              React UI (desktop + phone)
packages/protocol     Zod schemas, PROTOCOL_VERSION, wire fixtures
packages/core         store, migrations, actors, lifecycle reducer, tasks/attempts/receipts
packages/provider-kit adapter interface, normalized events, recorder, replay + contract suites
packages/provider-claude · provider-codex · (provider-acp in 2.1)
packages/git          worktrees, snapshots, diffs, keep/land, checks runner
packages/relay        Agent Relay + skills/instructions resolution
packages/plans        plan parser, item identity, tick-after-land
packages/client       connection, subscriptions, client store
```

### Domain model

- A **Project** is a folder.
- A **Task** is a request plus its pinned done criteria, anchored to a starting snapshot.
- A task has one or more **Attempts**. Each attempt owns a checkout (a managed worktree by default) and a chain
  of provider sessions.
- Each send is a **Run**. Each finished run produces a **Receipt**.
- A **Hand off** forks the attempt at a named snapshot.
- An ordinary chat is a task with one implicit attempt and no criteria, so it costs nothing extra.
- Mythra's IDs are independent of the CLIs' session IDs.

### Persistence: one source of truth

- **The data:** the engine's SQLite database (`~/.mythra/code/mythra.db`, WAL) is the only durable state. The
  engine is the only writer.
- **How a change is written:** every change is a command, handled in one transaction that writes the domain
  rows, a command receipt and an ordered change record. Changes are published only after commit, and text
  is batched about every 50 ms.
- **What lives elsewhere:**
  - Large outputs and attachments are files addressed by their digest.
  - Git owns the source.
  - Provider-native history is used only for resume, never to draw the UI.
  - Clients store nothing durable, including drafts. `localStorage` holds only view preferences.
- **Migrations and failures:** migrations are numbered, run forward only, and back up the database first.
  The engine refuses a database with a newer schema. A full disk stops new dispatch and says so.

### Execution rules (the regressions we refuse to repeat)

- **Send states:** a send is `queued → starting → running → stopping → terminal`. Delivery is recorded as
  **never sent**, **accepted** or **delivery unknown**. On uncertainty, dependent work freezes and Morgan
  sees a retry choice. Nothing is ever replayed silently.
- **Checkout leases:** one active run per thread and one writer per physical checkout. The lease is checked
  by resolved path, so junctions and symlinks count. If the engine dies while a provider survives, the
  checkout is quarantined until ownership is established.
- **Queues** are bound to their context: account, model, permissions and checkout. That context is checked
  again at dispatch, and any change holds the queue.
- **Requests:** each approval or question can be claimed once, atomically. Stop is latched during startup.
  Completion can arrive before the start reply.
- **Write RPCs are never retried blindly.** Only safe reads are retried. Writes persist their intent before
  any I/O and are reconciled by runtime generation, session and turn.

### Provider layer

- **The adapter interface:** detect, models, capabilities, open or resume, send (yielding normalized events),
  steer, interrupt, respond, close. The UI reads **capabilities**, never provider names, and unknown
  permission requests fail closed.
- **Claude:** the official Agent SDK, pointed at the user's installed `claude`. One long-lived streaming
  session per active thread, and only while its account, settings and checkout bindings stay valid. Models
  come from the SDK's public `supportedModels()` / `initializationResult()`. The billing source is checked
  before user content is sent, and a subscription combined with an overriding `apiKeySource` is refused.
- **Codex:** `codex app-server` over stdio, using generated TS bindings. A server process is shared only
  between compatible profiles. Models come from `model/list`, skills from `skills/list`.
- **Quirks:** every known quirk gets an ID in `docs/providers/*.md`. Each entry records the symptom, the
  handling, the fixture that proves it, the last versions where it passed, and a removal condition. Code
  that handles a quirk cites it (`// quirk: CLAUDE-012`), and a check fails if a citation points to a
  missing quirk or an active quirk isn't cited anywhere. **The quirks are harvested from 1.x in M0, before
  any adapter is written.**

### Agent tools

The engine serves `/mcp` with a session token for each run:

- `mythra_report` returns a structured outcome: summary, what was verified, risks and follow-ups.
- `mythra_plan_read` (2.0 later) reads a plan.

Claude receives these tools through the SDK; Codex receives them through its config for that thread. Tools
can't take privileged actions such as Keep or Land. The one exception: a parent agent answers its own
sub-agents' approvals and questions, within its own access level (decisions/0006).

Checks are labeled as observations made on the host. They are not tamper-proof against a full-access agent,
and the UI says so honestly.

### Files, checks and Git

- **Worktrees:** parallel attempts get managed worktrees by default, pinned to a displayed commit. A
  shared folder is used by one writer at a time. Non-Git folders get conversation only, with no rollback
  promise.
- **Snapshots** use a temporary Git index and private refs. They never touch `HEAD`, the user's index or
  ignored files. Each turn's interval and the cumulative diff against the base are kept separately.
- **Checks:** suggested from project files and approved by Morgan, then stored by the engine with their
  input hashes. If the definition changes, it has to be approved again.
  - **Candidate checks** run in the attempt's own worktree after the agent stops, with snapshots before and
    after to catch mutations.
  - **Reproduction checks** run on the base and on the attempt, each in a disposable tree.
  - Each result records the tree, command, toolchain, exit code and bounded output.
- **Worktree cost** is handled explicitly. There's a setup-command contract, shared caches (pnpm store,
  `sccache`), short paths on Windows, a disk budget on the Desk, and garbage collection for snapshot refs.
- **Keep** records the choice and makes a reviewed commit on the attempt branch. **Land** is one button
  (decisions/0010): merge into my branch, or push and open a PR via `gh`. Checks run first, a conflict
  aborts with nothing changed, and the worktree is cleaned up afterwards; with Plans it also ticks the
  plan item on the base. There's no implicit merge, push or deletion.

### Client protocol and remote access

- **One protocol for every client:** WebSocket with JSON-RPC, listening on **loopback only**.
  - `hello` negotiates the protocol version (the engine supports N and N−1), capabilities and host ID.
  - Each subscription returns a snapshot with a watermark, then deltas. On restart, overflow or a scope
    change, the engine sends a fresh snapshot.
  - Commands carry a client UUID and an expected revision. Duplicates are recognized by principal and UUID,
    and a reused UUID with a different payload is rejected.
- **Local security:** a token in a file only the user can read. The engine checks Host and Origin exactly,
  and the bootstrap secret stays in the shell.
- **Remote access:**
  - **Tailscale Serve** is the default for the phone: it gives real HTTPS, so Web Push works later.
  - **SSH local forwarding** is supported between Morgan's desktops.
  - The engine itself never listens beyond loopback.
- **Pairing:** single-use and confirmed on the host. Device tokens are revocable and scoped by action:
  view, answer, stop, send. Elevated actions need confirmation again. Revoking a device disconnects it and
  cancels its queued actions. Credentials, Keep/Land and settings never leave the host UI.

---

## 3. Agent Relay

- **Detection** works the way Mythra Work's `src-tauri/src/uninstall/agent_relay.rs` does, so use that as the
  reference.
  - It reads `com.mythra.agentrelay/settings.json` for `libraryPath` and each agent's `enabled`, `skillsDir`
    and `globalFilePath`. On this PC, Codex's skills are in `~/.agents/skills` and its instructions are in
    `~/.codex/AGENTS.md`.
  - It validates `library.json` and reads `state.json`, including `linkRegistry` and `instructionsBlock`.
  - It looks for the `.agent-relay-builtin` marker in `~/.claude/skills`, `~/.codex/skills` and
    `~/.agents/skills`.
- **What detection reports:** whether Relay is configured, whether the helper is present, which skills are
  deployed, and the last known sync, each separately. A marker alone proves neither setup nor freshness, and
  "Relay active" doesn't mean any skills are present.
- **Invocation modes:** respect Relay's `defaultInvocation` and `manualMode`. Skills that are manual-only
  never go into an automatic index. Confirm what these fields mean from the Relay source.
- **How agents see skills** (D1, decided): **native**. Claude runs with
  `settingSources: user, project, local`, and Codex runs with the user's own `CODEX_HOME`. Each provider has
  an **Isolated** switch.
  - Explicit injection is used only for layers a provider can't discover itself. It's capped at 128 KiB per
    file and 256 KiB in total.
  - A fixture checks that every skill and instruction is visible **exactly once**.
- **What this agent sees:** a per-thread panel listing the instruction files and skills each provider will
  load, where each came from, and Relay's status. **Sync now** runs the Relay helper only when Morgan clicks
  it, never automatically.
- **Mythra follows folder changes live** (Morgan, 2026-12-19).
  - It watches Relay's `settings.json` and `state.json`. When the user moves the library or a skills folder,
    or turns an agent on or off, Mythra resolves the folders again straight away.
  - New sessions get the new folders, and running sessions get them on their next turn.
  - If a configured skills folder isn't one that a provider scans natively, Mythra gives that provider a
    skills index with absolute paths, so agents always know where to look.
- **Mythra only reads Relay.** It never writes to the Relay library or the skill folders.
- **Without Relay,** the same discovery runs on the standard folders. Settings shows one hint about Agent
  Relay that can be dismissed.

---

## 4. Shipping, updates and 1.x data

- **Keep 1.x's identity values, because it costs almost nothing.** That means identifier `com.kiwi.harness`,
  product name `Mythra Code`, binary `mythra-code`, the two minisign updater keys, the same `latest.json`
  endpoint, and NSIS in `currentUser` mode.
  - This lets 1.x auto-update into 2.0, and a manual 2.0 install still replaces 1.x in place.
  - Mythra Work's catalog keeps recognising the app.
  - A **continuity test** checks these values byte for byte.
- **Dev builds and betas run alongside 1.x.**
  - Dev builds use their own identity and data root and have no update feed.
  - Betas use `com.mythra.code.beta` with their own data root, so Morgan can dogfood 2.0 while 1.x keeps
    working. They have no update feed either: a newer beta's installer is run over the old one.
- **Release tooling** has each machine sign its own half, so there's no Windows build over SSH.
  - `release:build` runs on the Mac (sign, notarize, staple) and on the PC (NSIS plus updater signature).
  - `release:publish` merges `latest.json`, verifies both signatures against the public keys in the repo, and
    publishes a **prerelease**, which real installs can't see.
  - `release:promote` makes it the latest release.
- **Updating the 2.x engine** first stops new dispatch, then drains work and waits for the engine PID it
  has verified, and only then installs. It never kills a process by its name.
- **The update drill** checks that installs move to the next version by themselves: the update installs, the
  app relaunches, the engine starts, a second update works, and a fresh install works. It has two parts.
  - **The staging drill** (M7.5) runs whenever something it covers has changed, and before every release. Its
    builds have an identity and a data root of their own, 1.37.3 is rebuilt from this repo's history, and the
    feed is on the same machine, so it needs no staging repo, second account or VM.
  - **The release-time drill** (M7.10) runs on the published files, between publish and promote. They have the
    real identity, so it needs a separate user account.
  - **Fallback if it fails:** a final 1.38.0 banner saying "Download Mythra Code 2", released from the Mac,
    while `latest.json` keeps serving the 1.x bridge.
- **1.x data isn't imported** (decisions/0011). 2.0 starts empty, and 1.x's data stays on disk, untouched.
  The release notes say so.
- **Authenticode:** reinstalling means every user sees SmartScreen's "Unknown publisher" warning, now with a
  sidecar executable too. Decide before 2.0 whether to buy signing (decision D6).

---

## 5. Design

**Morgan, 2026-12-19: the UI starts from scratch.** No rule, layout, name or pattern from 1.x carries over.
The only things kept are the logo, the app icon and the animated logo on new threads (`legacy/brand/`).
Don't open the old UI for reference.

Process:

1. **Explore before building (M0.12).** Make three to four distinct design directions as clickable
   prototypes of the key screens: new thread, a running thread, Desk, Receipt, and Run. Morgan picks one,
   or a mix.
2. **Write the chosen direction down** as tokens, primitives and a short rules file in `docs/design/`, so
   every agent builds from the same system.
3. **Review on screens, not in prose.** UI work is shown as screenshots of the real app, in light and dark,
   on both platforms. Morgan's reactions become rules in `docs/design/`.

(The 1.x rules are kept in `legacy/design/` only as history. Don't treat them as requirements.)

---

## 6. Quality rules

- **Boundaries,** enforced by dependency-cruiser in `pnpm check`:
  - `apps/web` imports only `client` and `protocol`.
  - `core` never imports a provider.
  - Providers import only `provider-kit` and `protocol`.
  - `git`, `relay` and `plans` don't import the engine.
- **File sizes:** handwritten modules warn at 400 lines and fail at 600. Tests fail at 900. Entry points
  should stay under 150 lines and routes under 250, but those two are advisory. Generated files are exempt,
  and any other exception needs a reason in `scripts/size-exceptions.json`.
- **State:** the lifecycle is one pure reducer with table tests. The UI shows the state the engine reports and
  never infers it from timers.
- **Tests exist to help development, never to hold a release hostage.** 1.x tests were removed after
  releases took four hours, and once failed to finish in three to four days. These rules exist so that
  can't happen again:
  - **The release scripts run no tests, audits or QA steps.** They build, sign, upload and publish, and
    nothing else.
  - **Each release step has a hard time limit.** If a step hits it, the step stops with its name and the
    log. Nothing waits indefinitely.
  - **A flaky test is deleted or quarantined the same day.** Never retry it, and never wait on it.
  - **The whole suite must finish in under 90 seconds.** A test that pushes it over gets cut.
  - **Each test has to earn its place** by guarding a real bug or a known provider quirk. There are no
    coverage targets and no UI snapshot tests.
- **Tests** (Morgan approved these on 2026-12-19, provided they stay worthwhile):
  - lifecycle tables;
  - provider replay of scrubbed real transcripts;
  - an adapter contract suite;
  - subprocess fakes that fragment output and exit early;
  - SQLite fault injection and crash-boundary replay;
  - Git safety on temporary repos;
  - a Windows launch fixture (spaces, Unicode, rustup hard links, `PATH` for GUI apps);
  - ~~the importer against a scrubbed fixture~~ (no importer since decisions/0011);
  - protocol N/N−1;
  - the continuity test;
  - a small interaction suite in real webviews;
  - a benchmark for long threads.
- **Test budget and CI:** `pnpm check` must finish in under 90 seconds on the PC. CI runs on Windows and
  macOS for pull requests, but it's advisory and never blocks a release. Paid live tests are opt-in only.
- **Rules for agents** (in the new `AGENTS.md`):
  - Run `pnpm check` before handing back.
  - Don't change the continuity values.
  - Any change to provider events comes with a fixture.
  - Tick the plan box in the same change as the work.
  - Do one item per session.
- **Build hygiene and disk space** (Morgan, 2026-12-19). This PC must not slowly fill up with build output.
  - **One shared Cargo target directory** for every checkout (`CARGO_TARGET_DIR`, set in
    `.cargo/config.toml` or the scripts). Worktrees never get their own multi-GB `target/`.
  - **pnpm**, whose content-addressed store hard-links packages, so extra worktrees cost almost nothing.
  - **`pnpm clean`** removes `dist/`, bundles, staged sidecars, Vite caches and stale Tauri bundles.
    **`pnpm clean:deep`** also prunes the pnpm store and old Cargo artifacts.
  - **Worktrees and branches are removed after they merge.** The coordinator does this at the end of
    every wave.
  - **Installer builds keep only the latest alpha** on disk. Older ones are deleted when a new one is
    built.
  - Snapshot refs and Mythra's own app-managed worktrees get garbage collection and a disk budget (see
    section 2).

---

## 7. Milestones

### Alpha 1 (Windows only)

The goal of the first big build run. Mac testing comes later.

Alpha 1 is an installable Windows build (`com.mythra.code.beta`, installed next to 1.x) that Morgan can use
for real work:

- The engine runs out of process and survives closing the window.
- Codex and Claude both work: streaming, approvals, Stop, steer and queue.
- Projects and worktree threads; diffs; checks the engine runs itself; a basic Desk and Receipt.
- **Managed sub-agents across providers.**
- **Run** with clickable links; the optional terminal panel; **voice** dictation.
- Agent Relay detection and "What this agent sees".
- A Usage panel with estimated costs.
- The new UI, built from the chosen design direction.

Alpha 1 covers M0 (without the Mac items), M1, M2, M3 (without the Mac items), and the M4 tasks for sub-agents
and usage.

Each `- [ ]` is sized for one agent session. Tags:

- **[P]** can run in parallel with the other [P] items in the same milestone once that milestone's unmarked
  prerequisites are done.
- **(PC)** and **(Mac)** mark tasks that must run on that machine.

Finish each milestone's demo before starting the next milestone.

### M0 · Foundations, quirk harvest and the stack spike
Deliverable: the repo builds, `pnpm check` passes, the specs and quirk registries exist, and the go/no-go
for the TypeScript engine is recorded.

- [x] M0.1 Monorepo skeleton: pnpm, TS strict, Biome, Vitest, boundary and size checks, `pnpm check`. Rename branch to `main`.
- [x] M0.2 New `AGENTS.md` + `CLAUDE.md`, docs layout, glossary, `docs/decisions/` seeded from this plan.
- [x] M0.3 [P] `docs/spec/product.md`: tasks, attempts, done criteria, receipts, Desk, the acceptance demo, the cut list.
- [x] M0.4 [P] `docs/spec/protocol.md` + `packages/protocol` schemas and wire fixtures for the core entities.
- [x] M0.5 [P] `docs/spec/lifecycle.md`: run, request and delivery state machines.
- [x] M0.6 [P] Quirk harvest, Claude: old `lib.rs`, `claude_warm.rs`, `provider_auth.rs`, engine docs, plus T3 provider docs.
- [x] M0.7 [P] Quirk harvest, Codex, platform and Git: old `codexEvents.ts`, `engine/codex*`, `turnDispatch.ts`, `queueRecovery.ts`, process launch, worktree and checkpoint code.
- [x] M0.8 [P] (PC) Spike: Node 24 sidecar in a Tauri shell, started detached and surviving the window closing, with `engine.json`, `/health` and `mythra-spawn` Job Objects. Measure cold start (target under 1 s) and `node:sqlite` on Node 24.
- [x] M0.9 [P] (Mac) Spike: a signed sidecar with the minimum entitlements, notarized, launching on Apple silicon without a system Node.
- [x] M0.10 Spike: an Agent SDK session against the installed `claude`, plus a `codex app-server` handshake, from the packaged engine. Write the go/no-go in `docs/decisions/0001-engine-stack.md`.
- [x] M0.11 [P] T3 Code audit against the current release: list what it does now that 2.0 must match or deliberately skip.
- [x] M0.12 [P] Design exploration: 3–4 distinct directions as clickable prototypes (new thread, running thread, Desk, Receipt, Run). Morgan picks one.
- [x] M0.13 Write the chosen direction down in `docs/design/`: tokens, primitives, rules. Needs M0.12.

### M1 · A fake turn that survives everything
Deliverable: a scripted fake provider asks for approval. The shell is killed and reopened, the approval is
answered exactly once, and an engine crash after dispatch shows "delivery unknown" without resending.

- [x] M1.1 [P] Store: DB worker, migration runner, backup before migrate, refusal of a newer schema, schema v1.
- [x] M1.2 [P] Lifecycle reducer and its tables.
- [x] M1.3 [P] `provider-kit`: interface, normalized events, process utilities through `mythra-spawn`, recorder, replay harness, contract suite.
- [x] M1.4 Thread actors and the command bus: transactions, publish after commit, command receipts, expected revisions, checkout leases.
- [x] M1.5 WebSocket server: hello and version, token, Host/Origin, watermarked subscriptions, resnapshot, bounded subscribers.
- [x] M1.6 [P] Scripted fake provider that fragments output, asks, exits early and completes before the start reply.
- [x] M1.7 Engine lifecycle: lock, attach-or-start, idle exit, drain, crash recovery to `interrupted` or `delivery unknown`.
- [x] M1.8 [P] Minimal web client: paged transcript, persistent draft in the engine, approval card.
- [x] M1.9 Kill-and-reopen tests on both OSes, (PC) then (Mac).
  - [x] (PC) The engine, the app and a provider killed mid-turn, mid-approval, mid-Keep and Land,
    mid-check, mid-review, mid-migration and with sub-agents at work: `apps/engine/src/kill-*.test.ts`
    and `src/mcp/restart.test.ts`, real processes with fake providers. `scripts/leak-guard` fails any
    test file that leaves a process running. The paid live version is `pnpm live:smoke --paid`.
  - [x] (Mac) The same tests on macOS (Apple silicon).

### M2 · First usable build: Codex on Windows
Deliverable: Morgan can do real work in it. That means a real Codex edit in a managed worktree, with a
streaming timeline, approvals, Stop, a queue, reattaching after the window closes, a diff, one approved check,
a basic Desk and Receipt, and native Relay loading. **From here on, Mythra is built with Mythra wherever
practical.**

- [x] M2.1 [P] Codex detect, version, auth source, `model/list`, rate limits, and app-server supervision without blind write retries.
- [x] M2.2 Codex thread start/resume, turns, item normalization, approvals, interrupt, steer.
- [x] M2.3 (PC) Record and scrub Codex replay fixtures, including the large Windows login. Pass the contract suite.
- [x] M2.4 [P] Projects, trust, worktree create/list/remove (setup command, short paths), and the shared-folder writer lease.
- [x] M2.5 [P] Snapshots via a temporary index and private refs; per-turn and cumulative diffs; untracked and binary files.
- [x] M2.6 [P] `packages/relay`: detection, resolution, invocation modes, dedupe by real path. Codex runs with the user's `CODEX_HOME`, with the Isolated switch.
- [x] M2.7 [P] App frame: routing, layout, light/dark/accent theme, the animated logo on new threads, the sidebar grouped by project.
- [x] M2.8 [P] Timeline: virtualized, with streaming text, a condensed one-line run plus the Work log, and command output.
- [x] M2.9 [P] Composer: send, queue, steer, stop, images, model/permission/effort pickers.
- [x] M2.10 Checks runner v1: suggest from project files, approve, run after the agent stops, record against the tree hash, detect mutations.
- [x] M2.11 Basic Receipt (diff stats, checks, risk flags) and Desk (needs you / ready / running), with Keep making a reviewed commit.
- [x] M2.12 Shell: tray counts, notifications, open in editor/terminal.
- [x] M2.13 [P] Run v1: saved Run and "Before each run" commands per project, run in the thread's checkout, a Run panel with live output, Stop, and survival across a window close.
- [x] M2.14 Morgan's release-candidate test on the PC replaces the dogfood week (decisions/0014): findings become plan items, then a re-scope review. Done through Morgan's rounds on the dev build (0017, 0019, 0021).

### M3 · Claude, the Mac, and two providers
Deliverable: Claude and Codex both work end to end on both machines, with Hand off between them.

- [x] M3.1 [P] Claude detect: binary resolution including Windows shims, version, auth source, and billing refusal fixtures.
- [x] M3.2 Claude Agent SDK streaming session: normalization, approvals and questions, steer, interrupt, sub-agent activity.
- [x] M3.3 Claude resume, usage-limit classification, and the `settingSources` policy (D1).
- [x] M3.4 (PC) Record and scrub Claude replay fixtures; pass the contract suite.
- [x] M3.5 [P] `/mcp` agent tools: `mythra_report` with per-run tokens, plus Run start/stop/read and the checks tools (approval unless full access), wired into both providers.
- [x] M3.9 [P] "Find run command": a model inspects the project and suggests Run/Before-each-run commands without launching anything.
- [x] M3.10 [P] Voice input: dictation into the composer via the user's OpenAI or OpenRouter key (stored in the OS keychain), with push-to-talk and a visible recording state.
- [x] M3.11 Managed sub-agents, engine side: the tool surface in `docs/spec/subagents.md` over `/mcp` (`mythra_delegate`, `mythra_delegate_targets`, `mythra_task_status`, `mythra_task_cancel`, `mythra_thread_send`, `mythra_thread_read`); child threads linked to the parent; shared or worktree isolation; any provider and model; inherited permission ceiling; cascading Stop; results delivered back to the parent turn.
- [x] M3.12 [P] Managed sub-agents, UI: child threads nested under the parent; a persistent, hideable Agents window listing every active sub-agent, each opening its thread in the main window with a back control (design feedback rules 20 and 21); opening and steering a child; no sub-agent approvals for the user (decisions/0006); cost source shown for paid launches.
- [x] M3.13 [P] Optional terminal panel (xterm + node-pty in the engine) in the thread's checkout, with clickable URLs and file paths; the same link detection in Run output.
- [x] M3.14 [P] Usage panel: provider-reported usage and limits, plus a pricing table and estimated cost per provider, model, project and thread.
- [x] M3.15 Spending limits for API-key billing only, off by default: warn at 80%, pause new paid turns at the limit.
- [x] M3.16 [P] Project setup flow: create or adopt a folder or repo; guided setup of instructions, agents, permissions, checks, Run and skills; re-runnable.
- [x] M3.17 [P] Project instructions manager: layered view and editing of AGENTS.md and CLAUDE.md (global read-only via Relay), with optional sync between the two files.
- [x] M3.18 [P] Per-project agent configuration and presets: role defaults (provider, model), permissions, skills, sub-agent limits, follow-up policy.
- [x] M3.20 [P] Appearance settings: themes, accent, fonts and density on the design tokens.
- [x] M3.19 Thread launch and follow-ups: `mythra_thread_launch` and `mythra_followup_*` tools; follow-up records with conditions (on finish, after a time, when checks pass); waking the launching thread; follow-ups on the Desk.
- [x] M3.21 [P] Visuals in the chat: `mythra_show` and fenced html/svg/mermaid blocks rendered as sandboxed timeline items (inline, full size, source), plus inline images from agents (generated, screenshots, tool results) (decisions/0007).
- [x] M3.22 [P] Generated thread titles: on by default, the model chosen in Settings, never overwriting a title the user edited (decisions/0007).
- [x] M3.24 [P] Sub-agent guidance: a Settings text box on how and when to use other models as sub-agents, added to every delegating agent's instructions; chat instructions override it (decisions/0008).
- [x] M3.23 [P] Closing the window: a setting, Quit (default) or Keep running in the tray; quitting while agents work asks once (decisions/0007).
- [x] M3.6 [P] "What this agent sees" panel and skill picker, plus the exactly-once fixture for both providers.
- [x] M3.7 Hand off: an editable, deterministic briefing; continue on the other provider; refuse a stale source.
- [x] M3.25 [P] OpenRouter as a provider through Codex: the model provider in each thread's config override (never the user's `config.toml`), the voice OpenRouter key reused from the keychain, its model list, API-key billing with costs and spending limits (decisions/0010).
- [x] M3.26 [P] Cursor as a provider through `cursor-agent` (ACP): `packages/provider-cursor`, its quirk registry, scrubbed fixtures, the contract suite, capabilities and permission modes (decisions/0010).
- [x] M3.27 [P] Chats without a project: a private working folder, no project tools, in the sidebar and the new-thread flow (decisions/0010).
- [x] M3.28 [P] Undo this turn: restore the checkout to the snapshot before a turn, from that turn in the chat, refusing while work runs (decisions/0010).
- [x] M3.29 [P] @ file mentions in the message box: pick a file from the thread's checkout and pass it to the agent (decisions/0010).
- [x] M3.30 [P] Bulk cleanup: an edit mode to select threads, chats and projects (with Select all) and remove them in one click, from Mythra only, never the user's files; warn about unkept changes and running work (decisions/0010).
- [x] M3.31 Fix: a checkout lease stays held while any sub-agent of its turn group still works (lifecycle.md §6). Today `leaseState(row, own)` counts only the parent turn, so the checkout reads free once the parent turn ends, and Keep, a check or Undo could start under a working sub-agent. Found by M3.28; a bug fix in existing behaviour, not new scope.
- [x] M3.32 [P] API-key billing for Claude and Codex: in Settings › Providers, choose the provider's own sign-in or an API key saved in the OS keychain; Claude gets it as `ANTHROPIC_API_KEY` only on that choice (CLAUDE-001), Codex through the thread's model-provider override, never `codex login`, `auth.json` or `config.toml`; costs and spending limits apply (decisions/0011).
- [x] M3.33 [P] Remove the 1.x importer: `packages/import-v1`, core `import/`, the Mythra 1.x settings panel, the `oldData` protocol surface and `removedBefore`; migrations stay forward-only (decisions/0011).
- [x] M3.34 API-key follow-ups (decisions/0011): on a Claude key, Full access never asks and Edit files asks exactly what Claude's own Edit files mode asks (CLAUDE-077); OpenRouter shows "Key rejected" like Claude and Codex; the usage display for the active provider shows OpenRouter's remaining credits.
- [x] M3.35 Usage history (decisions/0012): index the user's whole AI usage for Claude, Codex, OpenRouter and Cursor (provider logs read-only, OpenRouter's API), every token kind, estimated API cost for all of it; any date range (presets past 90 days, all time, custom from–to; by day, week or month), with graphs and breakdowns by provider, model and project.
- [x] M3.36 Usage page order (Morgan, 2026-12-21): plan-limit bars as a small row at the top, then the usage history as the page's main part, with an "API key" billing filter in place of the separate API-spend chart; spending limits move to Settings › Providers beside the API-key choice and show only for a provider billed to a key.
- [x] M3.37 Plan limits, clearer and never blank (Morgan, 2026-12-21): each plan's windows (5-hour, weekly, per-model) as aligned, labelled rows that read at a glance; a "remaining or used" preference for every limit and budget, defaulting to remaining; last-known limits kept in the store and shown with their age instead of disappearing, read again at once on start, on a billing switch and after a turn; sub-agents of a key-billed turn count as API key.
- [x] M3.38 More than one Claude and Codex account (decisions/0013): add, name and remove accounts, each signed in through the provider's own login into a Mythra-only folder (the user's own sign-in stays the first account, untouched); a default account and a per-thread choice; when a plan limit stops a turn, a one-click "Continue on <other account>" that carries the conversation over, never automatic; Usage shows each account's limits and history.
- [x] M3.8 (Mac, after the PC green light; decisions/0014) Mac pass: build, sign locally, fix platform gaps.

### M4 · The evidence layer (what makes Mythra better than T3)
Deliverable: the acceptance demo passes on one machine.

- [x] M4.1 Done criteria: pin from any message, versioned, inherited by attempts, with explicit manual sign-off.
- [x] M4.2 Staleness: invalidate verdicts when the tree or a criterion changes; keep history; overrides never display as passes.
- [x] M4.3 [P] Try another approach: a sibling attempt at the original base, with the same request and criteria.
- [x] M4.4 [P] Reproduction checks: base vs. attempt, each in a disposable tree, scripts pinned by digest, and flags on edited tests.
- [x] M4.5 [P] Full Receipt: side-by-side attempts, findings pinned to diff lines, inline comments, Request changes.
- [x] M4.6 [P] Full Desk: ordering, keyboard flow, a disk budget, rate-limit headroom before any extra paid run.
- [x] M4.7 [P] Second opinion, only on request: a read-only review on the other provider, with findings in the Receipt.
- [x] M4.8 Land: one button on the Receipt, "Merge into my branch" or "Push and open a pull request" via `gh`; checks re-run first, abort on conflict, the local base updates once the PR merges, then safe worktree cleanup and the retention inventory (decisions/0010).
- [ ] M4.9 Run the acceptance demo in Mythra and in T3 Code; record the time taken, mistakes and missing evidence.
  - [x] (PC) Both apps, with real agents, on one machine: the app was closed and opened again on this PC. Times,
    mistakes, missing evidence and what to fix: [docs/research/acceptance-demo.md](../research/acceptance-demo.md).
  - [ ] (Mac) The step "open it on the other computer": it needs M6's pairing, so it runs as M6.7, after the green
    light (decisions/0014).

### M5 · Plans
Deliverable: this `PLAN.md` shows up as a board, and items can be sent to agents from it.

- [x] M5.1 `packages/plans`: parser (headings, checkboxes, `[P]`, tags), item identity, source revision.
- [x] M5.2 [P] Board view; links between items and tasks; done criteria seeded from item text.
- [x] M5.3 [P] Single and batch dispatch, each item in its own worktree.
- [x] M5.4 Tick after landing, on the base branch, revalidating the item first. Show the patch and require a decision if anything is ambiguous.

### M7 · Release 2.0
Order (decisions/0014): every PC item and M4, M5 first; then Morgan's test (M7.8); then the Mac items (M0.9, M1.9 on the Mac, M3.8, M7.4); then M7.9 and M7.10 on Morgan's word. 2.0 is published for macOS and Windows at the same time (Morgan, 2026-12-23): the Mac items must leave the Mac build running as well as the PC's before M7.10. The oldest macOS is 14.5 (Morgan, 2026-12-24, [0022](../decisions/0022-agents-across-threads-and-the-inbox.md)).
Deliverable: 2.0.0 promoted to latest, with 1.x installs updated or clearly told to reinstall.

- ~~M7.1 Import 1.x automatically on first run~~ Dropped by decisions/0011; M3.33 removes the importer.
- [x] M7.2 [P] Release tooling (PC now, Mac halves after the green light): `release:build` (Mac/PC), `release:publish` with minisign verification, `release:promote`, `release:status`.
  - [x] (PC) All four commands, with the Windows half built and signed, and both platforms checked and put in
    one feed ([releasing.md](../operations/releasing.md)). Tried as dry runs only. The hook for signing for
    Windows too is there and off, until D6 is decided.
  - [x] (Mac) The Mac's half: `HALVES.macos` in `scripts/release/build.mjs`, with M7.4.
- [x] M7.3 [P] (PC) NSIS: drain-then-install flow, uninstall that leaves `~/.mythra/code` intact, beta identity.
- [x] M7.4 [P] (Mac, after the green light) Signing, notarizing and stapling the app with its sidecars, and the DMG.
- [x] M7.5 Staging kit and update drill on (PC) now and (Mac) after the green light, plus the fallback 1.38.0 bridge if needed.
  - [x] (PC) `pnpm staging:drill`: a staging 1.37.3 updates itself to 2.0, 2.0 updates itself twice, then a fresh
    install ([update-drill.md](../operations/update-drill.md)). It passes, so nothing calls for the bridge yet; the
    drill on the published files (M7.10) has the last word.
  - [x] (Mac) The same drill with a staging `.app`. It passes, so no bridge from this side either.
- [x] M7.6 [P] Performance: 8 parallel streams and a 10,000-message thread on both webviews; input p95 under 100 ms.
  - [x] (PC) `pnpm perf` measures it in the real window on WebView2 (opt-in, never in `pnpm check`). The
    numbers before and after are in PROGRESS.md.
  - [x] (Mac, after the green light) The same on WKWebView, which has no debugging port: `pnpm perf` drives it
    through the shell's test driver (`mac/driver.rs`).
- [x] M7.7 [P] README, user docs, and release notes that list what was dropped and why.
- [x] M7.8 Release candidate: the coordinator judges the PC build ready, Morgan tests it and gives the green light or files findings (decisions/0014). The Mac items follow the green light. Morgan gave the green light on the dev build on 2026-12-23, with no separate installer test. The Mac items wait until Morgan says the release is ready.
  - Findings from Morgan's look at the dev build, 2026-12-22 ([0017](../decisions/0017-dev-build-findings-round-1.md)):
  - [x] F1 A new project is always a Git repository; a switch makes a private GitHub repository, named after the project unless the user renames it.
  - [x] F2 The sidebar footer shows the plan left, and dollars only for API-key billing; never a meaningless $0.00. Hovering it lists every plan's 5-hour and weekly limits, and any of them can be pinned.
  - [x] F3 A two-pane model picker (providers, then their models) with starred Favorites at the top, kept by the engine.
  - [x] F4 No Project/Chat switch on the new-thread screen; New thread offers Chat or a project.
  - [x] F5 The first send glides the composer down while the logo and heading fade.
  - [x] F6 OS settings never change the app: motion, light or dark, contrast, fonts, and date and number formats are Mythra's own.
  - [x] F7 Sign in to GitHub in Mythra: the browser opens, GitHub asks to authorize Mythra Code, and it's done. New projects' private repositories use it instead of `gh`, and a new project gets the account's name and no-reply address when Git has none.
  - [x] F8 Settings › Providers redesigned so it can be scanned: each provider's state at a glance, details a click away.
  - [x] F9 Automatic thread titles on by default: the newest GPT Luna, else the newest Haiku, else off.
  - [x] F10 More fonts, all built in, for Interface, Code and a new Chat font, with the same list for all three.
  - [x] F11 "What is Agent Relay?" in Settings › Agent Relay when it isn't installed, with a link to mythra.work.
  - [x] F12 The Inbox drops its list of keyboard shortcuts; the shortcuts button shows them.
  - [x] F13 The top favorite is the default model for new threads (drag to reorder, marked Default); the picker shows only providers that are set up, each with its real logo.
  - [x] F14 Choosing an effort keeps the model picker open; right-click sets the default effort (Medium to start).
  - [x] F15 The composer glides up or down when a notice under it appears or closes (the voice key notice first).
  - [x] F16 The right-click menu drops Back, Refresh, Save as, Print, Inspect and Share; editing and spelling stay.
  - [x] F17 Share saves a thread as one self-contained HTML file that looks like the thread in the app.
  - [x] F18 Feedback: select part of an agent's answer and attach it to the next message as quoted context; copy and paste work everywhere.
  - Findings from Morgan's second look, 2026-12-22 ([0019](../decisions/0019-dev-build-findings-round-2.md)):
  - [x] G1 The model picker's effort explanation is replaced by one line: right-click a level to make it the default.
  - [x] G2 Every sub-agent goes through Mythra and shows in the app; the Agents panel lists only the viewed thread's sub-agents, and new ones glide in.
  - [x] G3 Agents can show better-looking HTML and CSS in the chat, with the sandbox as strict as before.
  - [x] G4 Files an agent mentions are links that show the file in File Explorer or Finder.
  - [x] G5 New Claude models (Opus 5.6, Sonnet 5.6) appear in the model picker.
  - [x] G6 Settings › Updates: check for Mythra updates, and update Claude Code and Codex.
  - [x] G7 The Inbox has no subtitle.
  - [x] G8 Project instructions are edited and saved in the app, with a switch between AGENTS.md and CLAUDE.md.
  - [x] G9 A project's access level can be changed later, for its new threads.
  - [x] G10 The project menu has Show in File Explorer and Remove from Mythra (the folder stays).
  - [x] G11 In a thread, the usage footer shows that thread's provider unless the user switches it.
  - [x] G12 A welcoming first-run flow: connect a provider, optionally GitHub, a first project, and a short tour of how to work in Mythra; everyone sees it once on first opening the new version (upgraders get "Welcome to the new Mythra Code"); skippable, resumable, rerunnable.
  - [x] G13 The animated logo's `>` blinks in light mode too, and every so often the logo's pieces drift apart and back together, as on the original website; hover stays as it is.
  - [x] G14 An animated welcome scene opens onboarding: flowers seen from above form the Mythra logo, which turns to leaves, grass, circuits and drafting tools, then settles.
    - [x] Play Paper Waltz and its sound effects in sync with the scene (Morgan, 2026-12-24, [0019](../decisions/0019-dev-build-findings-round-2.md)).
  - [x] G15 Agents' pages get interactive charts, links that open in the browser after a prompt, a picture of themselves for the agent, updates in place, and project images.
  - [x] G16 Web and localhost links in the chat open in the browser, and agents on every provider can ask the user questions.
  - Asked for by Morgan, 2026-12-23 ([0021](../decisions/0021-threads-run-and-first-frames.md)):
  - [x] H1 Search finds thread titles and the text of conversations, in two clearly separate sections; archived threads aren't searched.
  - [x] H2 Signing in to GitHub in Mythra is enough for everything: push, pull requests and merging them, publishing an existing project, and cloning a repository as a new project; LFS files upload when Land pushes.
  - [x] H3 Every project is a Git repository, set up by Mythra when needed; a new thread starts from the latest code on GitHub, warns about uncommitted changes, and can start from a chosen branch.
  - [x] H4 Land notices the user's own uncommitted edits before running checks and offers to commit them or set them aside.
  - Asked for by Morgan, 2026-12-24 ([0022](../decisions/0022-agents-across-threads-and-the-inbox.md)); tested on Windows, the Mac checked once at release:
  - [x] I1 Agent Relay's logo next to its name in Settings › Agent Relay.
  - [x] I2 When the user asks, an agent can start agents in other threads, which can have sub-agents of their own.
  - [x] I3 When the user asks about another thread, an agent can find and read it.
  - [x] I4 The transcript shows the agents working for the thread, as many as fit, with a count of the rest.
  - [x] I5 The Inbox lists threads that need the user (questions, approvals) or finished unseen, drops them once seen anywhere or working again, has a closed-by-default Working section with every working thread, and the sidebar's Inbox shows the unseen count.
  - [x] I6 Settings limit sub-agents working at once per thread and on the whole machine, to any number or none.
  - [x] I7 The transcript shows agents at work as a small line in the chat history, not a panel over the composer; the Agents sidebar on the right has the detail.
  - [x] I8 A setting turns the sidebar into the inbox: threads that need the user or finished unseen show there, working ones fold away. Off by default; the Inbox page stays as it is.
  - [x] I9 The welcome waits for a click: "Click anywhere to start" over still water that the cursor stirs like a stick through a pond; the click hits the water there at once, like a drop, its ripples spread until they're gone, and then the flower is sketched.
  - Asked for by Morgan, 2026-12-26 ([0023](../decisions/0023-anonymous-usage-counts.md)):
  - [x] I10 Anonymous usage counts: a random install ID and one report a day (version, OS, turns per provider and model), on by default with a switch in Settings › Privacy and a line in setup, sent to Morgan's own Cloudflare Worker with a private dashboard.
- [x] M7.9 Push to `m17h/Mythra-Code` without a force push: `git merge --allow-unrelated-histories -s ours origin/main` keeps the new tree and the 1.x history. Tag `v1-final`.
- [ ] M7.10 Publish 2.0.0 as a prerelease, run the drill on the exact artifacts, promote it once Morgan says go, then watch for 72 hours.
  - 2026-12-26: published, tried over Morgan's own 1.37.3 on the PC and the Mac (Morgan's choice instead of a second account), promoted, and a real 1.37.3 updated itself over the live feed. Ticked once 72 hours pass without trouble.
  - At release, refresh the README, release notes and user guide, Mythra Work's info tab about Mythra Code, and the mythra.work website (Morgan, 2026-12-23).

### First update after 2.0
Asked for by Morgan, 2026-12-29 ([0024](../decisions/0024-always-on-counts-and-sign-in-again.md)).

- [x] U1 [P] Usage counts for everyone: no switch in Settings or setup and no `DO_NOT_TRACK`; both still say exactly what is sent.
- [x] U2 [P] Sign in and Sign in again for the user's own Claude Code, Codex and Cursor sign-in: one click opens the browser, from Settings › Providers, setup, and a thread stopped by a signed-out provider.
- [x] U3 The user guide, README and release notes say both.
- [x] U4 Release 2.0.1, with mythra.work and the About page in Mythra Work saying the counts are always on.
  - 2026-12-29: out on Morgan's word, without a real sign-in in a test build first. The staging drill passed. No real sign-in
    has been completed with 2.0.1 yet, for any of the three providers, and Cursor's login has never been run.

### Next version
Asked for by Morgan, 2026-12-29 ([0025](../decisions/0025-sidebar-usage-follows-or-stays.md)). Released only on Morgan's word.

- [x] U5 [P] A new chat no longer says it has its own private folder or what needs a project.
- [x] U6 [P] The sidebar's Usage row: *Switch automatically* or a picked line, always by the parent thread's model, with OpenRouter's credits.
- [x] U7 [P] Cursor's plan usage, read from its CLI's `/usage` screen, on the Usage page and in the sidebar.
- [x] U8 The user guide, README and release notes say all three.
- [ ] U9 Cursor's usage on a Mac, and Cursor builds that ship as one program. Waits for a signed-in, updated Cursor on Morgan's Mac;
  the read is written but unproven on the local branch `t3/cursor-usage-macos-untested` (CURSOR-001, CURSOR-034). It doesn't hold up the release.
- [x] U10 Release 2.1.0, with mythra.work and the About page in Mythra Work.
  - 2026-12-29: out on Morgan's word. The staging drill passed 40 steps; its last one only saw the web cache of Morgan's own
    open app change, which that app does by itself every five minutes. Not seen in a release build: Cursor's usage and a real OpenRouter key's credits.

### After 2.0 (planned, not cut)
- Other machine and phone access, M6 below (decisions/0008).
- Automations and schedules, running in the background engine.
- Other providers beyond those in 2.0, only through an existing harness, never our own (decisions/0008, 0010).
- Phone Web Push, and installing the phone view as an app.

#### M6 (after 2.0) · Other machine and phone
Deliverable: the MacBook UI drives the PC's engine and vice versa, and approvals work from the phone.

- [ ] M6.1 Pairing confirmed on the host, scoped revocable device tokens, revocation that disconnects.
- [ ] M6.2 [P] Tailscale Serve integration, status and guidance; SSH-forward host profiles for desktops.
- [ ] M6.3 [P] Multiple machines in the desktop UI: sidebar and Desk grouped by machine, no silent fallback to the local machine.
- [ ] M6.4 [P] Responsive phone view: Desk, Receipt, Approvals.
- [ ] M6.5 Two clients answering one approval while one reconnects; a dropped tunnel; revocation of queued work.
- [ ] M6.6 [P] Delegation to the other machine: `mythra_delegate` targets a paired host, and the child runs on that machine's engine.
- [ ] M6.7 Acceptance demo across machines.


---

## 8. Risks

| Risk | Mitigation |
| --- | --- |
| Provider churn (Claude Code and Codex change every week) | Official SDK and typed bindings, isolated adapters, replay fixtures, tested minimum versions, a recording mode |
| Node sidecar packaging or process control fails | The M0 spike decides before any engine code exists; Rust is the fallback |
| Anthropic policy on third-party apps using subscriptions | Drive the user's own unmodified Claude Code through the official SDK, show the auth source, check the current terms before shipping |
| Losing hard-won 1.x knowledge | Harvest quirks in M0, before any adapter; every quirk has an ID and a fixture |
| Second-system bloat | The cut list, the feature budget rule, size and boundary checks, the re-scope review at M2.14 |
| A long rebuild with one reviewer (~70 sessions) | Parallel [P] items, the usable build at M2, building Mythra with Mythra |
| Users losing 1.x features | Release notes say so plainly; OpenRouter (through Codex) and Cursor are back in 2.0 (decisions/0010); LM Studio stays out |
| Worktrees eating disk and time on Windows | Setup contract, shared caches, disk budget, ref garbage collection |

---

## 9. Decisions for Morgan

### Decided (2026-12-19)

- **D1. Agents run with Morgan's own Claude and Codex setup,** with an Isolated switch per provider. Skills,
  CLAUDE.md/AGENTS.md, MCP servers and hooks load the way they do in the CLIs.
- **D2. The UI starts from scratch.** Nothing from the 1.x UI carries over except the logo, the app icon and
  the animated new-thread logo. See section 5.
- **D4. Tests come back, as long as they're worthwhile and never block a release.** See section 6.
- **Scope changes:**
  - The Run button and voice input are in 2.0.
  - Automations and schedules are deferred to right after 2.0, not cut.
- **Release dates are Morgan's call.** The plan has a re-scope review after the first usable build, but no
  dates.
- **D3. Managed sub-agents across all providers are in 2.0** and part of Alpha 1. They're modeled on T3 Code's
  orchestration.
- **D5. Spending limits are kept,** off by default and only for API-key billing. The Usage panel with
  estimated API costs is in 2.0.
- **The optional user terminal panel is in,** with clickable links.
- **Build hygiene:** a shared Cargo target, pnpm, clean scripts, and worktrees removed after merge. See
  section 6.
- **Alpha 1 is Windows only.** Mac testing comes later.

### Open

- **D6. Windows code signing.** Write-up done: [research/windows-signing.md](../research/windows-signing.md).
  Deferred by Morgan (2026-12-23): 2.0 ships unsigned on Windows, like 1.x, and signing is decided another time.
- **D7. Remote access over Tailscale for the phone, and SSH or Tailscale between desktops.** Assumed yes.
- **D8. Data location `~/.mythra/code`** (next to Relay's `~/.mythra/library`). Assumed yes.
- **D9. Git history.** Keep 1.x history reachable under the new `main`, with no force push. Assumed yes.
