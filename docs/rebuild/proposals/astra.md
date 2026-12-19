# Mythra Code 2.0 · Astra proposal

**Build the fastest way to decide which agent's work to keep.** In 2027 I expect generating another implementation to be cheap. Understanding three plausible implementations, a test failure on the other computer and a half-finished change from yesterday will still cost Morgan an afternoon. Optimize for time from returning to a project to making a justified decision.

## 1. The experience

Start in an ordinary thread. The existing animated mark sits over a focused composer, with project, computer, checkout, model, billing and permission visible. Pick a folder and send. A narrow left rail holds searchable projects and work needing attention. The center shows the conversation, collapsing routine tool output into a searchable work log. A right pane opens only for evidence or review. Keep the logo, icons and reduced-motion behavior in `legacy/brand/`. Design everything else afresh.

The bar is high. I inspected the installed T3 Code 0.1.11 Electron and Node bundles, including the Effect provider registry, command receipts, SQLite orchestration events and projections, checkpoint service and WebSocket scopes. T3 already offers [multi-model worktrees](https://t3.codes/docs/thread-sidebar), [delegation across machines](https://t3.codes/docs/subagents), [portable history](https://t3.codes/docs/portable-handoffs) and [turn diffs with inline comments](https://t3.codes/docs/diffs). Mythra 1.37.3 itself had saved diffs, project check receipts, editable handoffs and an inbox. Invest in four improvements that work together.

1. **Make the user's definition of done survive every turn.** Pin a sentence, command or manual check from any message to the thread header. For “Fix duplicate sends on reconnect”, pin “one provider call after reload” and the reproduction command. Keep requirements editable and versioned. Every attempt inherits them. A reply can propose completion. Only observed results or Morgan's explicit manual sign-off can satisfy a check. No form before the first prompt.
2. **Compare the work under the same conditions.** Choose *Try another approach* even after the first agent finishes. Start a sibling at the original Git base with the same request and checks, hiding the first answer by default. One review pane aligns base, A and B by requirement and changed path. Show “Base failed · A passed · B passed, test removed” with links to the exact output and test diff. Let Morgan hide provider names until choosing. Pay for a second run only on explicit dispatch.
3. **Carry decisions across providers.** Select a failing check or annotate a hunk, then choose *Continue from here*. Preview an editable handoff containing the request, pinned decisions, rejected approaches, unresolved checks, selected excerpts and snapshot identity. Show destination account and changed instructions. A fresh Claude thread can inherit Codex's exact files without inheriting its whole story. Preserve the original and the reason for switching. No background summarizer, hidden token spend or replay of quoted skill commands.
4. **Show what changed since review.** Across hosts, group work by the next human action. A card might say “Mac · B needs permission to install dependencies” or “Windows · reviewed patch changed in two files”. Return directly to those files. Remember the reviewed snapshot per user. Surface a still-running agent's question independently of run status. Opening a card never accepts work. Keyboard actions advance to the next decision.

**Acceptance demo.** Leave two attempts running, close the desktop, return on the other computer and explain in under a minute which fix reproduced the bug, which changed the test and what remains unverified, without reading either transcript. Then change a file and watch the relevant verdict go stale. Benchmark this against the same exercise in T3.

**Scope.** Ship Codex and Claude end to end. Support Git and ordinary folders, drafts, image attachments, editable queues, stop, supported steering, search, inline feedback, one level of linked child work, local commits and opening the checkout in an editor or terminal. Defer Cursor, OpenRouter, LM Studio, PR automation, embedded browser/terminal, schedules, workflow builders, voice, catalogs, pricing history, custom CSS and language servers. No automatic provider routing, recursive crews, silent paid helpers or cloud account. Publish the omissions before asking anyone to upgrade.

## 2. Architecture

**Choose Rust/Tokio for the headless engine and Tauri 2 with React, TypeScript and Vite for the desktop.** The engine's difficult work is process supervision, ordered I/O, filesystem identity, credential access and transactional state. A self-contained executable is easy to launch without a browser or installed Node runtime. The desktop needs a [system webview and native shell](https://v2.tauri.app/concept/process-model/), tray, pickers and notifications. Shipping Chromium would make sense for a browser product. Here I would spend that engineering budget testing WebView2 and WKWebView. Reusing the updater is a bonus. Revisit the renderer alone if the long-thread benchmark fails.

### Lifetime and authority

A task groups alternative attempts anchored to one starting snapshot. Each attempt owns a checkout binding and a chain of provider threads. Each send creates a run. A handoff forks at a named snapshot. A child is a linked task. Ordinary chat uses the same structure with one implicit attempt. Keep these IDs independent of CLI session IDs.

Bundle `mythrad` as a [target-specific external binary](https://v2.tauri.app/develop/sidecar/). Native bootstrap connects first, otherwise starts it independently of the shell's process lifetime, with null standard handles and rotating redacted diagnostics. A per-user, per-profile OS lock elects the sole writer. Wait for a versioned handshake, handling two simultaneous launches. Use a private Unix socket on macOS and a [SID-restricted named pipe](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights) rejecting remote clients on Windows. Check peer identity. No webview shell execution permission.

Closing the window drops the renderer. Killing the entire shell leaves work running. Reopening reattaches. Explicit Quit offers wait, cancel and quit, or leave running. Exit after five idle minutes without clients, hosting, work or pending decisions. No privileged service. Sleep can suspend work. Supervise provider descendants with Windows Job Objects and macOS process groups, bound stdin writes and drain both output pipes after direct child exit. After engine death, establish ownership before cleanup. Never kill by image name or stale PID.

**One durable authority.** One engine owns one local SQLite database in WAL mode, with a serialized writer and paged read connections. Tables hold projects, checkouts, tasks, attempts, threads, runs, messages, requests, drafts, queue entries, provider bindings, snapshots, checks, decisions, device grants and command receipts. Use immutable files for large attachments and outputs referenced by digest. Store secrets in OS vaults. Git owns source. Native provider history is recovery evidence. No client database, localStorage mirror or mandatory replay of years of events.

A transaction changes domain rows, records the command outcome and appends a compact ordered change record. Publish after commit. Batch text for up to 40 ms, flushing before requests and terminal events. Bound slow subscribers and resnapshot on overflow. A disk-full error halts new dispatch and displays potentially missing output. Back up before schema changes and refuse newer schemas.

**One protocol.** Rust enums generate checked TypeScript bindings and wire fixtures. Length-framed JSON locally, the same messages over WebSocket remotely. `Hello` negotiates major, minor, host ID and capabilities. `Subscribe(scope, afterSeq)` returns a consistent snapshot with watermark or retained changes followed by live updates. Filter on the host. Expired cursors force a fresh snapshot. Commands include host, client command UUID, resource ID and expected revision. Derive identity from the connection. Deduplicate by principal and UUID, reject changed payloads, return the original receipt on retries. Only a few Tauri bridge methods transport requests, subscriptions and native actions.

**Execution.** Persist `queued → starting → running → stopping/terminal`. Requests have their own blocking flag and one atomic answer claim. Reserve one active run per thread and one writer per physical checkout before provider I/O. Bind the queue to the preceding success, checkout, account generation, model, permissions, input hashes and originating grant. Revalidate at dispatch. Changed context or failure holds the queue. Distinguish *never sent*, *accepted* and *delivery unknown*. A crash between pipe write and confirmation cannot guarantee exactly-once execution. Match runtime generation, session and turn before reconciling. Expire stale approvals, preserve the starting snapshot and require explicit retry on ambiguity. Silence alone proves nothing.

A parent may propose a bounded child task. Show cost source, scope and checkout before launch. Children use the same run path, inherit a permission ceiling, cannot fan out and return linked evidence. Stop cascades to active children. Surface provider-native children separately when observable. Disable native delegation where necessary to enforce the selected policy.

### Files and verification

Default parallel edits to distinct managed Git worktrees pinned to a displayed commit. Shared folders serialize writers. Warn when uncommitted changes would be excluded. Capture HEAD, index and working tree separately with a temporary Git index and private snapshot refs, covering tracked and nonignored untracked files. Preserve staged state, never stage into the user's index. Explain ignored files, shared repository metadata and outside edits. Block unsupported submodules, conflicts, partial captures and oversized copies from exact comparison. Non-Git folders get conversation and activity with no rollback promise.

Keep turn intervals distinct from the cumulative diff against the task base. Recreate an immutable snapshot in a new worktree for handoff or recovery. Verify the reconstructed contents before dispatch. Never reset the source. *Keep* records the selection and opens its branch for review and explicit commit. No implicit merge, push or sibling deletion. List retained disk cost and require confirmation before cleaning verified, owned, disposable trees.

Run user-approved checks in separate disposable checkouts of the base and each candidate. Store the approved command in the engine. Pin reproduction scripts by digest and flag changes to referenced tests or package scripts for review before rerunning. Compare on one host. Record tree, command, test-input changes, host, tool versions, time, exit code and bounded output. Mark mutations, missing dependencies, changed tests and different environments visibly. An exit code is evidence about that invocation only. Invalidate current status on drift, retaining historical results. Worktrees share Git state and commands can access the host. Require project trust and explicit setup approval. Never claim sandboxing or infer correctness from green output.

### Provider boundary

Adapters implement probe, account and model discovery, open/resume, start, event stream, answer, steer, interrupt and close. Return capabilities per runtime version, model and account. Hide unsupported controls and refuse unsupported policies. Normalize lifecycle, text, tool, question, approval, usage and error events, preserving scoped IDs. Retain only redacted diagnostics for unknown frames. Unknown permission requests fail closed.

- **[Codex App Server](https://developers.openai.com/codex/app-server/).** Discover installed CLI and the Mac ChatGPT runtime. Isolate `CODEX_HOME` by profile. Initialize stdio RPC, check `account/read` against the selected method, page the live model list and distinguish reading a thread from resuming it. Restart before changing startup-only config. Buffer completion arriving before the start reply. Correlate approval variants and nonblocking questions. On Windows exercise a real browser login with a large token bundle. Require compatible encrypted `secret_auth_storage` to avoid the 2,560-byte generic credential limit.
- **[Claude Code](https://code.claude.com/docs/en/cli-reference).** Run unmodified `claude -p` with bidirectional `stream-json`, verbose and partial events. Start cold and resume explicitly. Scrub conflicting key and cloud overrides. Check that same process's initialize response before sending user content. A subscription field can coexist with an overriding `apiKeySource`. Refuse ambiguous billing. Correlate control requests, reconcile streamed blocks with final messages, distinguish child and intermediate results, and wait for terminal evidence and bounded drain.
- **Both.** Support subscription and explicit API billing. Never switch on failure. Lock account changes during use, including children. Report unavailable usage as unknown. Keep keys out of arguments, logs and renderer state. Verify current [Claude distribution conditions](https://code.claude.com/docs/en/legal-and-compliance) before shipping.
- **Preserve deferred knowledge now.** Cursor ACP cached login may lack verified account data. Suppress load replay before prompt, flush `session/update` before responses and match live permission IDs. OpenRouter and LM Studio use separate Codex Responses routes. Preserve tool schema ordering during OpenRouter transformations and distinguish streamed local requests, optional tokens and explicitly trusted remote URLs.

These cases come from v1's `src/lib/engine/{turnDispatch,queueRecovery,codexRecovery}.ts`, `src-tauri/src/{lib,provider_auth,cursor,openrouter_relay}.rs` and the recovery guides. Record observations as versioned hypotheses until reproduced.

Keep a Windows launch fixture for spaces, Unicode, inherited handles and rustup proxies installed as hard links. Preserve the invoked tool name even when file identities match. Distinguish a missing toolchain component from an absent executable. Only explicit interactive login may open a console.

### Other computers and phone

Start with an opt-in loopback gateway over [OpenSSH local forwarding](https://man.openbsd.org/ssh.1) on trusted devices. Desktop uses an existing user-selected SSH alias with strict host checking. Phone opens a responsive thread view through its tunnel. No LAN listener, discovery, hosted relay or key copying. SSH access itself can grant broad machine privileges. Recommend forwarding-only credentials for companion devices.

Require short-lived single-use pairing plus host confirmation, exact Host/Origin validation, rate limits and revocable sessions. Default to view. Grant trusted desktops per-project prompt, stop and single-decision rights separately. Phone sessions expire after 20 minutes, limited to one thread and nonsecret answers. Keep credentials, persistent grants, restore and Git writes local to the host UI. Recheck grants on every action and queued send. Revocation disconnects immediately. Show offline status and prohibit offline execution. Merge activity in memory by host ID. Files, accounts and Relay paths stay on the executing machine.

## 3. Agent Relay

Use a read-only resolver on each host. Matching Mythra Work's `src-tauri/src/uninstall/agent_relay.rs`, read only `libraryPath` and enabled agents' `skillsDir` and `globalFilePath` from `com.mythra.agentrelay/settings.json` under Roaming AppData or macOS Application Support. Validate `library.json` and inspect recorded link targets and modes from `state.json`. Fall back to `~/.mythra/library` and look for `agent-relay/.agent-relay-builtin` under Claude, Codex and `~/.agents/skills`. This PC points Codex skills at the last path and instructions at `~/.codex/AGENTS.md`. A marker alone proves neither setup nor sync health.

Show detected roots, enabled skills and outgoing layers on first use. Once trusted, automatically include a compact index of names, descriptions and locations, with bounded skill text available by explicit mention or a read-only skill tool. Support providers without tools by expanding selected text before dispatch. Deduplicate links by resolved identity and copies by recorded origin and digest. Reject escapes, cycles and ambiguous names. Never crawl peer folders or execute sync scripts automatically.

Read fresh global and actual checkout instructions per turn. Respect configured homes, `AGENTS.override.md`, Claude project and local files. Use one owner per layer, native discovery where verified and explicit injection for missing layers such as isolated Codex globals. Show native versus supplied context, provider differences and changed hashes. Never silently concatenate both global files. Cap individual files at 128 KiB and combined explicit context at 256 KiB. Block unreadable required inputs with a repair action. With Relay absent or disabled, ordinary provider files and manually trusted skill roots work independently.

Use `CLAUDE.md` plus `CLAUDE.local.md` for Claude, `AGENTS.md` for Codex and both future Codex routes, and global `AGENTS.md` with native project discovery for Cursor. A new adapter must pass a fixture with a unique instruction and skill visible exactly once.

## 4. Distribution and old data

**Attempt in-place delivery because the chosen shell already produces compatible installers.** Limit extra work to one rehearsal per OS and straightforward packaging fixes. If compatibility requires engine changes, inherited storage semantics or risky installer tricks, take the reinstall path. The 1.x client automatically checks and offers an update. Installation still follows its existing user action.

1. Keep production `Mythra Code`, `com.kiwi.harness`, `mythra-code.exe`, installation scope and `createUpdaterArtifacts: true`. Pin the full public keys from v1's base and Windows Tauri configs, respectively minisign IDs `DD284475A9B7D48F` and `FBBBEF8C64354E4D`. Dev builds use a different identity, database, socket, vault namespace and no stable feed.
2. Build both targets from one clean commit. MacBook coordinates Windows via configured SSH. On Apple silicon sign nested engine then app with Developer ID, notarize, staple and verify. Repack the stapled app and sign the final `MythraCode_2.0.0_aarch64.app.tar.gz` with `~/.tauri/openkiwi-updater.key` and Keychain password. Separately notarize and staple the DMG. Windows x64 builds NSIS `MythraCode_2.0.0_x64-setup.exe` here using `%USERPROFILE%\.tauri\openkiwi-windows-updater.key` and adjacent `openkiwi-windows-updater-password.xml` under the owning DPAPI account. Updater signing does not confer Authenticode. Keep secrets on their machines. Verify transferred hashes.
3. Generate one [Tauri manifest](https://v2.tauri.app/plugin/updater/) at `https://github.com/m17h/Mythra-Code/releases/latest/download/latest.json`. Set `version` to `2.0.0`, migration notes, RFC 3339 `pub_date` and `platforms` entries `darwin-aarch64` and `windows-x86_64`, each with exact `url` under `https://github.com/m17h/Mythra-Code/releases/download/v2.0.0/` and corresponding trimmed `.sig` contents as `signature`. Verify final bytes against both old clients' own platform keys.
4. Privately serve identical signed bytes and a URL-adjusted manifest over HTTPS. Use disposable OS snapshots with a 1.37.3 build differing only in endpoint. Test rejection of wrong signatures, installation, restart, a single app entry, engine launch, old-data preservation and a subsequent private 2.x update. For 2.x drain all work, refuse new starts, flush and exit the engine before replacing files. Never test against public latest. Only on explicit release authorization upload both targets to one draft, verify assets, then publish as latest. Fix forward with a higher version.
5. **Fallback.** Give v2 its own identity `com.mythra.code` and `latest-v2.json` feed. Release a final signed 1.x bridge from preserved history with export and reinstall instructions. Keep its unchanged `latest.json` pointing at versioned bridge assets on every subsequent latest release. Never serve v2 installers to old clients in this mode. Finish active work, export outside app data, quit, uninstall while retaining data, install from DMG or NSIS and select the archive.

**First launch either way.** Start a clean `v2/state.sqlite3` and separate runtime homes. Look for `com.kiwi.harness/openkiwi.sqlite3` in the old app-data location or a selected export. Offer a [SQLite backup](https://www.sqlite.org/backup.html) from a read-only source including committed WAL data. Preview and import selected `app_state` project names/paths and available `local_transcript_*` history as inert searchable archives. Deduplicate by source and original ID. Report gaps including provider-only history. Skip corrupt or newer sources without blocking startup. Leave old storage, worktrees and refs untouched. Ignore WebView caches. Never restore trust, credentials, pending work, approvals, pairings or schedules. Explain reconnect and missing features before first send.

## 5. Quality rules

Separate Cargo crates for domain, wire, storage, process supervision, adapters, Git, context, engine and shell. Domain knows no I/O. Adapters emit observations and never write SQLite. Only the engine authorizes effects. UI features consume a generated client and selectors. No provider imports in components. Enforce import direction and a 400-line review warning, 600-line maximum for handwritten modules, 150 lines for entrypoints. Split by responsibility. Exempt generated files and fixtures.

The old README disabled automated gates, although targeted test files exist. Reintroduce a small suite explicitly for v2. Every provider incident gets one redacted reproducer, affected runtime/OS, observed frames, invariant, owner, last passing versions and removal condition under `docs/providers/`. Prefer real subprocess fakes, temporary repositories, SQLite fault injection and protocol replay to extensive UI snapshots. Keep paid live tests opt-in. Separate simulated coverage from signed builds and owner testing.

## 6. Delivery order

Each checkbox is one session. Within each milestone, **P** tasks can proceed concurrently after preceding unmarked prerequisites. Finish the milestone demo before advancing.

### M0 · A written contract and two empty packages

- [ ] Specify the reconnect demo, scope exclusions, state transitions and wire examples.
- [ ] **P** Scaffold the Rust workspace, fake runtime and dependency checks.
- [ ] **P** Scaffold the desktop and import only approved brand files.
- [ ] **P** Record the v1 public release metadata and a quirk inventory while references exist.
- [ ] Package a dev shell and engine handshake on Windows.

### M1 · A fake turn finishes with no window

- [ ] Implement profile locking, authenticated local transport and attach-or-start.
- [ ] **P** Add transactional run rows, command receipts and change cursors.
- [ ] **P** Build a scripted child that fragments output, asks and exits early.
- [ ] **P** Exercise the Windows process launcher and descendant cleanup fixtures.
- [ ] **P** Render a paged transcript and persistent draft against wire fixtures.
- [ ] Connect dispatch, stream, stop and single-answer claims.
- [ ] Add queue revalidation and crash-boundary replay tests.
- [ ] Kill and reopen the shell mid-turn on both operating systems.

### M2 · Daily use with one provider

- [ ] Add trusted projects, checkout identity, writer leases and account policy.
- [ ] **P** Implement Codex discovery, private profile, login and model enumeration.
- [ ] **P** Build composer controls, attachment preview and editable queue.
- [ ] **P** Capture before/after Git states without modifying the index.
- [ ] Implement Codex start, stream, finalization and resume.
- [ ] Replay early completion, stale approvals and failed billing checks with recorded wire fixtures.
- [ ] Wire approvals, steering and interruption into the desktop.
- [ ] Exercise a real edit, large Windows login and interrupted session.

### M3 · Two providers share a reviewable task

- [ ] Define attempt lineage, pinned requirements and revision invalidation.
- [ ] **P** Implement Claude initialization and billing refusal fixtures.
- [ ] **P** Document deferred providers with scrubbed ACP and Responses examples.
- [ ] **P** Implement Relay discovery with absent, moved, copied and linked fixtures.
- [ ] **P** Create isolated branches and reconstruct staged and untracked changes.
- [ ] Add Claude streaming, controls, stop and explicit resume.
- [ ] Integrate context preview, skill resolution and duplicate-layer tests on both runtimes.
- [ ] Send a reviewed handoff and demonstrate stale-source refusal.
- [ ] Connect child proposal, scoped dispatch, cancellation and result links.

### M4 · A decision backed by reproducible checks

- [ ] Persist approved check definitions and execute a baseline in a disposable tree.
- [ ] **P** Run candidates, detect test changes and mark stale results.
- [ ] **P** Align diffs, comments and blind comparison by path.
- [ ] **P** Build search, work log and next-decision navigation.
- [ ] Add Keep, open externally, reviewed local commit and safe cleanup.
- [ ] Run the duplicate-send exercise and record time, mistakes and missing evidence.

### M5 · Review from the other computer and phone

- [ ] Implement loopback pairing, session scopes and host revocation.
- [ ] **P** Add desktop tunnel management, host switching and combined activity.
- [ ] **P** Build the restricted responsive view with expiry and reconnect.
- [ ] Race two answers, revoke queued work and test a dropped tunnel.
- [ ] Demonstrate Windows ↔ Mac control and one physical phone session.

### M6 · A releasable 2.0.0

- [ ] **P** Build read-only archive import with WAL, duplicates and corruption fixtures.
- [ ] **P** Build Mac signing and stapled archive packaging.
- [ ] **P** Build Windows NSIS signing and verify engine replacement.
- [ ] **P** Profile eight streams and a 10,000-message thread on each webview. Target p95 input response below 100 ms and bounded queues.
- [ ] Generate and verify the joint manifest and private HTTPS feed.
- [ ] **P** Rehearse Windows upgrade, interrupted download and second update.
- [ ] **P** Rehearse Mac upgrade, Gatekeeper launch and second update.
- [ ] If needed, prepare the final 1.x export and reinstall bridge.
- [ ] If using the bridge, verify export, uninstall, fresh install and import on each OS.
- [ ] Record live provider results, known omissions, recovery instructions and Morgan's release decision.
- [ ] Once authorized, replace the repository tree preserving history, verify the candidate commit and publish both platforms together.

## 7. Decisions for Morgan

- **Provider loss is the largest release risk.** Do Cursor, OpenRouter or local-only users need day-one support? I would keep two providers and use the bridge if existing users depend on omitted features. Never convert local inference to a cloud account.
- **Check execution runs repository code.** Is explicit per-project trust plus approval of each saved command sufficient? I recommend this boundary for personal machines and no unattended scheduling.
- **Remote convenience costs engineering time.** Is a phone tunnel acceptable for 2.0? Prove frequent real use before building native pairing or push infrastructure.
- **Regression coverage changes v1 policy.** Approve the narrow offline suite and two-platform release rehearsal as the rebuild baseline. Keep paid calls and publishing under Morgan's control.
