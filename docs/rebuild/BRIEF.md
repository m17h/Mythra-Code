# Mythra Code rebuild: brief

This is the shared starting point for planning a ground-up rebuild of Mythra Code.
Everyone working on the plan reads this first.

## What Morgan wants

- Rebuild Mythra Code from scratch **in this project** (`C:\Users\puzzl\.t3\projects\mythra-code`,
  on Windows), instead of the old checkout on the MacBook.
- When the local build feels good, push it to the same GitHub repo
  (`m17h/Mythra-Code`), replacing the old code completely, and ship it as a release
  that existing installs **auto-update into**.
- Keep from the old app only: the **logo**, the **app icon**, and the **animated logo
  shown on new threads**. Copies are in `legacy/brand/`. Everything else is open.
- Be ambitious: build something that can rival T3 Code. That means rethinking what working
  with coding agents should look like now, not cloning an existing tool.
- Idea from Morgan: detect the user's installed **Agent Relay** (from Mythra Work) so models run
  in Mythra Code automatically know where the user's skills and instructions live.
- Do it properly. The plan lives in this repo with checkboxes we tick as work lands.

## Facts about the old app (v1.37.3)

Reference clone (read-only, for looking things up; do not copy code wholesale):
`C:\Users\puzzl\AppData\Local\Temp\claude\774f009a9c14831d\4c404288-3a11-48ec-b57b-ab99b78c7f38\scratchpad\old-mythra-code`

- Stack: **Tauri 2** (Rust backend, ~110k lines across `src-tauri/src/*.rs`) + **React 19 / Vite /
  Zustand** frontend (~158k lines). It grew by accretion; Morgan is fine discarding it.
- Providers: OpenAI via Codex App Server, Claude via Claude Code CLI headless, Cursor via ACP,
  OpenRouter and LM Studio via Codex App Server. Users bring their own subscriptions/keys.
- Features that shipped (for awareness, not as a requirement list): projects + chats, isolated git
  worktrees per thread, checkpoints/restore per run, provider handoff, activity inbox, run summaries,
  sub-agents, skills, automations, spending limits, terminal (xterm), voice input, browser
  companion for phone, themes, tray, PR creation.
- Old `README.md`, `roadmap.md`, `docs/` explain the feature set and past decisions.

## Prior assessment (Opus 5.5, 2026-12-18, on the MacBook)

Morgan asked whether a from-scratch version could be better. The answer: yes, clearly, with caveats.

- The old app is ~300k lines from 694 commits in five months (first commit 2026-07-17), with 566
  Tauri commands. It grew one session at a time and was never redesigned as a whole.
- **Core design flaw:** the engine that runs turns, sub-agents, queues, workflows, schedules and
  checkpoints lives in the window's JavaScript (`src/lib/engine/*`), not a background process.
  `docs/architecture/backend-split.md` is mostly workarounds for window reloads. A fresh design
  should start with the engine as its own process, with desktop, phone and LAN all as clients.
- `src/App.tsx` is 11,571 lines (~580 hooks); `src-tauri/src/lib.rs` is 13,272 lines. Hard for any
  model to change safely; fixes kept regressing.
- Data had two sources of truth (SQLite plus localStorage caches).
- Too many features for one maintainer (theme CSS sanitizer, skill catalogs, language tools,
  spelling, transcription, preference learning, LAN/mobile companion, pricing history, crews,
  workflows, scheduling, five providers).
- **Risks of a rebuild:** much of the value is in hard-won provider details (Codex App Server
  quirks, Claude stream-json and billing checks, Cursor ACP, Windows keyring size cap, rustup
  hard-link fix, and hundreds more) that a rebuild must rediscover; no tests existed to prove
  parity; second systems tend to bloat; the provider layer is messy because the problem is.
- Its advice: cut features deliberately, put the engine in its own headless process behind a
  typed interface, write down provider quirks so the knowledge outlives the code, and start a
  true rebuild with a spec, not code.

Morgan has now chosen a true rebuild. The plan must answer these risks, not ignore them.

## Update continuity (preferred, not required)

**Update from Morgan (2026-12-19):** asking users to uninstall the old app and install the new one
is acceptable if that makes the new app better. The focus is building the best app possible.
Do not let the old updater constrain the stack, identifier, or architecture. If seamless
auto-update is cheap with the chosen design, take it; if it costs anything meaningful, drop it
and plan a clean "please reinstall" path instead (e.g. a final 1.x release that points users to
the 2.0 download). Either way, handle the old app's leftover data sensibly.

For reference, existing installs run the **Tauri v2 updater plugin**. For them to update into
the new app automatically:

- Updater endpoint they poll: `https://github.com/m17h/Mythra-Code/releases/latest/download/latest.json`
  (one manifest with `darwin-aarch64` and `windows-x86_64`).
- Bundle identifier: `com.kiwi.harness`. Product name: `Mythra Code`.
- Two updater signing keys (minisign), which must not change:
  - macOS pubkey in old `src-tauri/tauri.conf.json`; private key on the **MacBook**
    (`~/.tauri/openkiwi-updater.key`).
  - Windows pubkey in old `src-tauri/tauri.windows.conf.json`; private key on **this PC**
    (`%USERPROFILE%\.tauri\openkiwi-windows-updater.key` + DPAPI password file).
- macOS releases need Apple Developer ID signing + notarization, which only the MacBook has.
  Old flow: the Mac builds macOS locally and drives the Windows build over SSH on this PC.
- New version must be > 1.37.3 (a 2.0.0 is natural).
- Whatever the new app is built with, the artifacts in `latest.json` must be something the old
  Tauri updater can install (macOS `.app.tar.gz` + signature, Windows NSIS setup + signature),
  and first launch must cope with old app data on disk (migrate, import, or ignore cleanly).
- Platforms: Apple silicon macOS and Windows x64.

## Agent Relay (part of Mythra Work)

- Separate desktop app (`m17h/agent-relay` public downloads; source lives in the private
  `m17h/mythra-work` repo, local checkout at `C:\Users\puzzl\.t3\projects\mythra-work`).
- Keeps skills and global instruction files (CLAUDE.md, AGENTS.md) in sync across machines.
- Library on disk: `~/.mythra/library`. It links skills into `~/.claude/skills` and `~/.codex/skills`.
- Installs a built-in skill at `~/.claude/skills/agent-relay/` (with `.agent-relay-builtin`
  marker and `scripts/relay.sh|relay.ps1 sync|status`).
- App data: `%LOCALAPPDATA%\com.mythra.agentrelay`, `%APPDATA%\com.mythra.agentrelay`.

## Reference points

- T3 Code (the app this conversation is running in) is the bar to beat. It's open source
  (github.com/pingdotgg/t3code). Study what it gets right and where agent workflows still hurt.
- Morgan works across a MacBook and this Windows PC, often running several agents in parallel
  across providers (Claude, Codex/GPT, others).

## Process

1. Two planners (GPT-6.3 Astra and Claude Opus) each write an independent proposal in
   `docs/rebuild/proposals/`.
2. Each reviews the other's proposal in `docs/rebuild/reviews/`.
3. The coordinating agent merges both into `docs/rebuild/PLAN.md`: one plan with checkboxes,
   open questions for Morgan, and a clear first milestone.
