# Astra review of Opus

**Take Opus’s Desk, Receipts, TypeScript engine and smaller feature budget. Make the unit of review a particular attempt against a particular definition of done.** A user should be able to send one ordinary prompt, leave, and come back to a defensible decision. My proposal gave the evidence too little prominence in the first build. Opus makes users wait until M6 to see the best part of his.

I checked the v1.37.3 reference clone, installed T3 Code 0.1.11 server bundle, Mythra Work and Relay on this PC, and the upstream sources linked below. These are source and filesystem findings. I haven’t tested signed installers, Mac or phone behavior, or paid provider sessions.

## 1. Product and checks

**Adopt the Desk as the return screen and the Receipt as the review screen.** Put blocking decisions first, then failed checks and work ready to review. Show host, checkout, blocking question, what changed since review and the next action. Give a new thread immediate composer focus. Keep Opus’s keyboard navigation and risk flags, especially deleted tests and changed dependency files.

The strongest case for Plans first is that Morgan already coordinates work in Markdown. A checked-in plan outlives the app and lets multiple agents share intent. But a checkbox cannot distinguish two attempts, partial success or a test that passed before another edit. T3’s installed server already models `proposed_plan` and `sourcePlanRef`. [Mythra 1.x already recorded check exit codes](https://github.com/m17h/Mythra-Code/blob/v1.37.3/docs/features/run-summary.md#L15), even after the files changed. The advantage worth proving is knowing **which version still satisfies each requirement**.

Let users pin a sentence, manual criterion or command to any task. Link an optional Markdown item to that task. One receipt per attempt shows the reviewed snapshot, agent claims, observed checks, manual decisions and explicit overrides separately. A changed requirement or tree makes the relevant evidence stale. Keep historical results. An override never displays as a pass.

Adopt automatic checks after approval. Discover candidates from project files, then save the approved command, working directory, setup and input hashes outside the checkout. A changed package script can change what an unchanged `npm test` executes. Require renewed consent for changed check definitions. Run on a disposable copy of the captured candidate, add a same-host baseline for comparisons, record toolchain, exit status, bounded logs and mutations. A worktree shares Git metadata and host access. Explain that trust decision before setup runs. Opus’s in-place checks are faster and reuse dependencies, but can modify the files under review or measure an editor’s later changes.

## 2. Scope and landing

**Cut more than either proposal.** Ship Claude and Codex, external editor and terminal launch, ordinary folders, managed worktrees, inline feedback, editable handoff, and a deliberate second attempt from the same base. Keep provider-reported usage. Defer my managed children and Opus’s automatic cross-provider reviews, Race orchestration, batch dispatch, MCP plan writes, automatic merging and PR creation. Keep the shared cuts on IDE features, schedules, catalogs and extra providers. Show omissions before upgrade. Never redirect local inference to a cloud service.

The best case for Race and Land together is that they close the whole loop in one interaction. They also introduce a second bill, a second disclosure of source and a write to a moving target branch. First ship **Keep** as a recorded choice, with an explicit reviewed commit on the attempt branch. Preserve siblings. Carry forward [v1’s editable briefing, separate checkout and stale-source refusal](https://github.com/m17h/Mythra-Code/blob/v1.37.3/docs/features/provider-handoff.md). A deterministic excerpt can still omit a decision. Preview exactly what crosses accounts.

## 3. Engine and packaging

**I would switch to TypeScript on pinned Node 24 with a thin Tauri shell.** Opus wins on maintaining two fast-changing providers. The installed T3 bundle passes an executable path into the Claude SDK, and its SDK implements `supportedModels()` from initialization. Use the [public SDK methods](https://code.claude.com/docs/en/agent-sdk/typescript), including `initializationResult()`, instead of depending on Opus’s proposed `list_models` request. Share validated schemas with the UI. Use long-lived streaming sessions only while account, settings and checkout bindings remain valid.

Rust’s strongest case is one self-contained executable with direct control over Windows jobs, file locks and process lifetimes. Opus’s compile-time comparison lacks a benchmark. [Node’s DatabaseSync](https://nodejs.org/api/sqlite.html#class-databasesync) blocks its calling thread. Use a dedicated database worker, bounded queues and a serialized writer. Prove Stop and approvals stay responsive during a large import. Budget a small native helper if descendant ownership requires one. Reconsider Rust before building both adapters if packaging or process control fails.

- [Tauri supports target-specific binaries](https://v2.tauri.app/develop/sidecar/). Its shell plugin [tracks command children](https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/shell/src/commands.rs#L241) and [kills tracked children on exit](https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/shell/src/lib.rs#L151-L159). Launch independently from native bootstrap with separate standard handles. [Windows ignores CREATE_NO_WINDOW alongside DETACHED_PROCESS](https://learn.microsoft.com/en-us/windows/win32/procthread/process-creation-flags). Test shell death, simultaneous launches, provider grandchildren and cancellation on installed builds.
- [Node 24’s entitlement file](https://github.com/nodejs/node/blob/v24.x/tools/osx-entitlements.plist) includes both proposed memory permissions. That does not establish the minimum required. Tauri’s [bundler signs sidecars](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-bundler/src/bundle/macos/app.rs#L90-L121) and [applies configured entitlements while signing](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-bundler/src/bundle/macos/sign.rs#L49-L65). Inspect the final nested and outer signatures, avoid granting V8 permissions to the shell unnecessarily, notarize and launch on Apple silicon without system Node.
- On Windows, block new dispatch, drain work, flush and wait for the verified engine instance. Abort replacement if still busy. An NSIS hook killing by executable name could terminate another profile’s work.

## 4. Client protocol and remote access

**Adopt one versioned JSON-RPC WebSocket protocol.** Authenticated loopback locally, optional SSH forwarding for Morgan’s existing desktop aliases, optional [Tailscale Serve HTTPS](https://tailscale.com/docs/reference/tailscale-cli/serve) for a responsive phone view. A tunnel supplies reachability. Mythra still authorizes each action. Defer push, installation as a PWA and automatic network configuration.

My native IPC design gives stronger OS peer checks and avoids a browser-reachable local port. SSH alone also avoids another service for two configured desktops. Maintaining two transports and requiring a phone SSH client costs more than that buys here. Conversely, making Tailscale mandatory adds setup to an already working desktop route.

Keep the bootstrap secret inside the native host. Issue short-lived client tickets. Require exact Host and [Origin checks](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html), single-use pairing with host confirmation and revocation that disconnects clients and invalidates queued actions. Give the phone one thread and view access by default. Grant replies or individual decisions separately. Exclude host controls, credentials and agent tools from the proxied surface. Bind cursors to engine generation, topic and grant. Resnapshot on restart, overflow or scope change.

Keep Opus’s N and N−1 compatibility window. Subscribe with a snapshot watermark captured in the same read transaction. Deduplicate commands by authenticated principal and command ID, reject reuse with a different payload, and require an expected revision for decisions. Test two clients answering the same approval while one reconnects.

## 5. Relay, isolation and billing

**Default to restricted configuration with trusted Relay context. Offer native user settings explicitly per host and project.** Opus’s strongest point is fidelity. Existing sign-in, hooks, MCP servers, plugins and skills all work together, and an injected index cannot reproduce native tool behavior. But loading every project’s executable settings to find instructions is a poor default.

I checked [Mythra Work’s resolver](/C:/Users/puzzl/.t3/projects/mythra-work/src-tauri/src/uninstall/agent_relay.rs:52) and local settings. Claude uses `~/.claude/skills`. Codex uses `~/.agents/skills` and `~/.codex/AGENTS.md`. Both skill roots contain the marker and PowerShell helper. The library’s skills directory and state link registry are empty here, even with Git sync enabled. Detect configuration, helper, deployed skills and last known sync independently. A marker proves neither freshness nor coverage. Defer Sync now. Running a sync script changes state outside Mythra.

- Start Codex in a dedicated profile by default. [Codex scans user and repo skill roots](https://developers.openai.com/codex/skills/), so a private home alone proves little. Query [skills/list](https://developers.openai.com/codex/app-server/) for the actual checkout, refresh on invalidation, and supply only missing approved context. Deduplicate links and copies, flag conflicting names and distinguish discovered, provider-reported and explicitly supplied inputs. Test a unique skill and instruction exactly once with and without Relay.
- For Claude, explicitly set sources, hooks, memory and MCP policy. [Empty setting sources still leave other inputs](https://code.claude.com/docs/en/agent-sdk/claude-code-features), including global config and managed policy. T3’s capability probe disables hooks and normally enforces strict MCP. Keep passive discovery separate from runtime initialization.
- Adopt provider-owned credentials. Check the running session before releasing a prompt. [v1 found an overriding API key alongside subscription metadata](https://github.com/m17h/Mythra-Code/blob/v1.37.3/src-tauri/src/lib.rs#L2369-L2390). Hold queued sends on identity or billing changes. Test real Windows login against [v1’s credential-size failure](https://github.com/m17h/Mythra-Code/blob/v1.37.3/src-tauri/src/lib.rs#L4172-L4182). [Anthropic distinguishes direct use of unmodified Claude Code from third-party subscription routing](https://code.claude.com/docs/en/legal-and-compliance). Verify the exact SDK flow before promising subscriptions. Keep login with the provider.

In restricted mode, preview the trusted global file and a bounded skill index for missing layers. Expand selected content when the runtime cannot read the original path. Never paste both providers’ global instructions into one prompt. If the destination account, host or instruction hashes change during handoff, reopen the preview.

## 6. Delivery and recovery

**Reject blanket one-time RPC retry.** Automatic recovery is appealing when a shared server dies mid-session. Retry safe reads. For writes, a lost reply can follow accepted work. A client command receipt cannot deduplicate a second provider call. Persist intent before I/O, distinguish unsent, accepted and uncertain delivery, and reconcile by runtime generation, session and turn. Freeze dependent work on uncertainty. [v1 already documented this race](https://github.com/m17h/Mythra-Code/blob/v1.37.3/docs/features/remote-lan.md#L584-L592).

Thread actors alone also permit two threads to edit the same folder. Lease the physical checkout before starting a writer. If the engine dies while a provider survives, quarantine the checkout until ownership and process state are established. Test two paths to one folder through a Windows junction.

Latch Stop during startup. [Completion can precede the start reply](https://github.com/m17h/Mythra-Code/blob/v1.37.3/src/lib/engine/turnDispatch.ts#L43-L54). Never interrupt another turn. Claim each approval once. Scope shared Codex processes to compatible profiles and reconcile every affected thread after failure. Also correct the cut list. [Codex model/list](https://developers.openai.com/codex/app-server/) defaults to the startup provider. Other configured providers require explicit selection and testing. Configuration alone cannot promise OpenRouter or LM Studio parity.

## 7. Limits and tests

**Adopt Opus’s enforced dependency boundaries, pure lifecycle reducer, quirk IDs and exceptions with reasons.** Warn at 400 lines, fail handwritten modules at 600 and tests at 900, exempt generated code and fixtures. Keep 150-line entry and 250-line route targets advisory. Hard route caps catch gradual growth, but splitting hooks into files can conceal the same oversized owner. Review who can initiate effects and who owns state.

Propose an explicit v2 decision to restore automation given [v1’s disabled gates](https://github.com/m17h/Mythra-Code/blob/v1.37.3/README.md#L256). Measure Opus’s 90-second local target separately from platform CI. Keep scrubbed provider replay, real subprocess fakes, temporary Git repos, database failure injection, reconnect races and compatibility fixtures. Engine-only tests are cheap and stable but miss focus loss, duplicate sends and stale approvals in real webviews. Keep a small interaction suite on both platforms and a long-thread latency benchmark. Report live provider and signed-build results separately.

## 8. Milestones and upgrade

**Move the first usable build to M2.** Opus is right to expose signing risk immediately. A complete 1.x rehearsal first would cheaply reveal installer incompatibility before distribution decisions harden, but Morgan explicitly accepts reinstalling.

1. **M0** — Write the decision demo, collect the highest-risk fixtures and package the actual Node bundle on both targets. Exercise SQLite and SDK loading without an installed development toolchain.
2. **M1** — A fake process asks for approval. Kill the shell, reconnect, answer once, then simulate engine death after dispatch. Show uncertainty without repeating the send.
3. **M2** — On Windows, run a real Codex edit in a managed checkout with Relay preview, approval, Stop, reattach, diff, one approved check, Desk and Receipt. Keep the branch or request a correction. Use this build on Mythra itself.
4. **M3–M4** — Add Claude, Mac daily use, handoff, same-base comparison and optional plan links. Demonstrate that editing a test invalidates a reviewed result. Then prove cross-machine review, restricted phone access and release recovery.

Keep existing identifiers where cheap given [Mythra Work’s catalog](/C:/Users/puzzl/.t3/projects/mythra-work/src-tauri/catalog.json:12). Rehearse privately with synthetic data. A second Mac login can still share `/Applications`. Prefer disposable environments. If reinstalling, separate the v2 feed and keep a final 1.x bridge manifest available at the old latest URL. Otherwise promoting v2 can strand old clients or offer the wrong installer.

Use a [consistent SQLite backup](https://www.sqlite.org/howtocorrupt.html) and opt-in archive import. [v1 persistence](https://github.com/m17h/Mythra-Code/blob/v1.37.3/src-tauri/src/persistence.rs#L339-L395) tracks chunked Claude **and Cursor** history plus legacy rows that can be newer. Reading only `kiwi.claudeThread.*` loses data. Preserve missing paths, report gaps, leave credentials and worktrees untouched and never promise native resume from metadata alone.

## 9. Gaps in both plans

- **Same-user authority.** A full-access agent can read user-only token files and alter local evidence. Keep desktop authority out of agent environments, prevent privileged actions through report tools, and label checks as host observations. Stronger tamper resistance requires a separate security boundary.
- **Concurrent plan edits.** Two worktrees can tick the same item or overwrite a reordered list. Bind dispatch to item identity and source revision. Revalidate before a proposed tick, show the patch and require resolution on ambiguity.
- **Retention and deletion.** Define one inventory for transcripts, attachments, logs, private Git refs and disposable checkouts. Show disk cost, protect active and reviewed snapshots, and explain what survives deletion in provider stores and backups. Test interrupted cleanup and low disk space.
