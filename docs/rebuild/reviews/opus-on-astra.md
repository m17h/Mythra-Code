# Opus on Astra

Reviewer: Claude Opus 5.5, 2026-12-19. This reviews `proposals/astra.md` against `BRIEF.md` and my own
`proposals/opus.md`.

**Checked on disk before writing:**

- Agent Relay: `%APPDATA%\com.mythra.agentrelay\settings.json` and `state.json`; the `~/.agents`, `~/.claude`
  and `~/.codex` skill folders; `~/.mythra/library/library.json`; and Mythra Work's
  `src-tauri/src/uninstall/agent_relay.rs`.
- Old app (1.x): its updater pubkeys, the `persistence.rs` schema, its Codex-home code and README, and the live 1.x data
  folder.
- This PC: the installed Codex 0.177.1 binary, Tailscale, `sshd`, and `node:sqlite` on the installed Node.

## 1. Where Astra is better

1. **Relay resolution: Astra is right, and I was partly wrong.**
   - What's on this PC: Relay's Codex target is `skillsDir: ~/.agents/skills` with
     `globalFilePath: ~/.codex/AGENTS.md`. The built-in helper, with its `.agent-relay-builtin` marker, sits in both
     `~/.claude/skills/agent-relay` and `~/.agents/skills/agent-relay`.
   - What I got wrong: my code path read `skillsDir` from settings, so it would have resolved this. But my prose
     repeated the brief's `~/.codex/skills`, and my helper check only looked under `~/.claude`.
   - Adopt Astra's resolver:
     - per-agent `skillsDir` and `globalFilePath`;
     - the `linkRegistry` in `state.json`;
     - the marker checked in all three roots;
     - `agent_relay.rs` (415 lines, already tested) as the reference;
     - the rule that "a marker alone proves neither setup nor sync health".
   - Also: the library here holds zero skills right now (`"skills": {}`). "Relay active" must not mean "skills
     present".
2. **Evidence goes stale.** Astra binds checks and review state to a snapshot and marks verdicts stale when files
   change. My Receipts had no invalidation, so a green receipt for a tree that changed afterwards would be a lie.
   Adopt: every check run and receipt records the tree hash. A change makes it stale, and the history is kept.
3. **Base versus candidate.** "Base failed · A passed · B passed, test removed" proves that a fix actually reproduces and fixes the bug.
   My checks only ran in the run's own worktree. Adopt this for checks marked as reproductions, together with pinning
   reproduction scripts by digest and flagging edits to the tests they reference.
4. **Try another approach, at any time.** This beats my Race, which can only fork at dispatch. Starting a sibling at
   the original base *after* seeing the first result is the more common need. Keep my side-by-side receipts.
5. **Delivery honesty.** Adopt Astra's states, of which my "interrupted → Resume" is only a subset:
   - every send is `never sent`, `accepted` or `delivery unknown`;
   - queues are bound to their context and revalidated at dispatch;
   - an answer to a request can be claimed once, atomically;
   - nothing is replayed silently.
6. **Process supervision.**
   - Adopt Astra's rules: Windows Job Objects and macOS process groups; drain both pipes; establish ownership after
     the engine dies; never kill by image name or a stale PID.
   - My NSIS hook planned to "stop `mythra-engine.exe`", which reads as kill-by-name.
   - Replace it with: drain the engine over the protocol, then wait on the PID from `engine.json` once its image path
     is verified.
7. **Command semantics.** Adopt all four:
   - an expected revision per resource;
   - idempotency keyed by principal plus UUID;
   - a reused UUID with a changed payload is rejected;
   - identity comes from the connection, not from the payload.
8. **Import through the SQLite backup API.** The live 1.x database here is 165 MB with a 13 MB WAL, and its `-shm` was
   touched today, so 1.x may be running during import. My "copy the three files" approach can produce a torn copy.
   Astra's table names (`app_state`, `local_transcript_meta/chunks/tail_state`) match `persistence.rs`. My `kiwi.*`
   names are keys inside `app_state`. The importer needs both.
9. **Billing refusal.** Astra refuses a Claude session when a subscription field coexists with an overriding
   `apiKeySource`. That is stronger than my "subscription only" switch. Adopt it.
10. **Smaller wins to adopt:**
    - Dev builds get their own identity, database and socket, and no update feed.
    - One commit builds both platforms.
    - Back up before each migration, and refuse databases with a newer schema.
    - A full disk halts dispatch.
    - Quirk entries carry the last passing versions and a removal condition.
    - No form before the first prompt.
    - A second paid run starts only when explicitly dispatched. That also kills my "Second opinion: always" setting.
    - Astra's acceptance demo, benchmarked against T3, is the best single test either proposal offers.

## 2. Where Astra is wrong, risky or underspecified

1. **SSH tunnels are not a phone answer.**
   - iOS suspends background apps, and Android increasingly does too. A tunnel held by an SSH app drops as soon as
     the browser is in front.
   - A web app whose origin exists only while a tunnel app is open can't be installed usefully, and tapping a
     notification has nowhere to land.
   - SSH is fine desktop to desktop: `sshd` runs on this PC and `~/.ssh` holds a MacBook key. Tailscale is already
     installed here too.
2. **The phone grants are too narrow to use.** With 20-minute sessions limited to one thread, approving from the couch
   means pairing again. Scope by action instead (view, answer, stop, send) with long-lived, revocable device tokens,
   and ask again only for elevated actions.
3. **An isolated `CODEX_HOME` creates work that Astra then has to undo.**
   - The Codex binary here has separate `codex-home-skills` and `user-agent-skills` (`.agents/skills`) roots, so
     Relay's skills still load under isolation.
   - What doesn't load is `~/.codex/AGENTS.md` and the user's `config.toml` (MCP servers, model providers).
   - So Astra must inject the global file explicitly, which means reimplementing Codex's precedence rules
     (`AGENTS.override.md`, project discovery).
   - It must also bring back 1.x's `secret_auth_storage` workaround for the 2,560-byte credential cap
     (`lib.rs:4172`).
   - And it rules out running OpenRouter or LM Studio through the user's own Codex config.
4. **An auto-included skill index lists skills twice.** Claude Code and Codex already put skill names and descriptions
   into context natively. A Mythra index on top fails Astra's own "visible exactly once" fixture. Inject only for
   providers without native discovery.
5. **Disposable checkouts for every check are expensive.** Every fresh tree of a Tauri/Node repo needs its own
   `node_modules` and a cold Cargo `target/`. On Windows that is minutes and gigabytes per candidate, per run, and
   Astra specifies no setup caching.
   - Run candidate checks in the attempt's own worktree once the agent has stopped, with a snapshot before and after
     to catch mutations.
   - Keep disposable trees for base runs of reproduction checks.
6. **Hand-rolled Claude stream-json in Rust.** The brief names Claude stream-json and billing checks as knowledge
   1.x won the hard way. Astra goes down that path again when an official SDK already tracks the control protocol.
7. **Mythra-managed children are underspecified.** "A parent may propose a bounded child task" needs:
   - a tool surface the agent can call;
   - per-session auth;
   - a plan for "disable native delegation", which changes how the provider behaves.

   None of that is specified, and it is the riskiest scope Astra keeps.
8. **The fallback identity `com.mythra.code` breaks Mythra Work's catalog**, which recognizes Mythra Code by
   `com.kiwi.harness` and `mythra-code.exe` (`catalog.rs`, `detect.rs`). It also forces an uninstall step. Keeping
   the identifier costs nothing, even on the reinstall path, because the NSIS installer replaces 1.x in place.
9. **Storing API keys in OS vaults** brings back the keychain code and the credential-size problem for little gain.
   The providers already store keys themselves.
10. **No plans and no landing.** Astra stops at "Keep records the selection and opens its branch". Morgan's own
    process runs on a checkbox plan file, and Astra's product never closes that loop.
11. **The first daily-use build has no diff view.** Astra's M2 captures Git states but only aligns diffs in M4.
    Nobody uses an agent app every day without seeing what changed.

## 3. Positions

### Engine language

**Recommendation:** TypeScript on Node for the engine, plus a tiny Rust spawn helper (about 150 lines, shipped next
to the engine) that puts each provider's process tree in a Windows Job Object that kills it on close.

- Make the choice conditional on an M1 spike, which must show:
  - a signed and notarized Node sidecar on the Mac;
  - the engine surviving a window close;
  - an Agent SDK session against the installed `claude`;
  - a cold start under a second.

  If it fails, switch to Rust before any engine code exists.
- Two corrections to my own case:
  - Codex is Rust-native and ACP has a Rust crate. Only Claude's SDK is TypeScript-only.
  - `node:sqlite` still prints an ExperimentalWarning on the Node 22 installed here. Confirm its status on the
    pinned Node 24, or fall back to `better-sqlite3`.

*Strongest argument for Rust:* one self-contained binary with no JIT entitlements, first-class Job Objects, reuse of
Mythra Work's tested Relay parser, and every native concern in the language Morgan's other apps already use.

### Client protocol and remote access

**Recommendation:** one WebSocket protocol for every client, bound to loopback only, with Astra's semantics:
watermarked subscriptions, expected revisions, receipts, bounded slow subscribers, and delivery unknown.

- **Local auth:** a token in a user-only file, plus exact Host and Origin checks. The engine never listens beyond
  loopback.
- **Remote reach** goes over the user's own secure path:
  - **Tailscale Serve** is the documented default: real HTTPS for the phone web app and Web Push.
  - **SSH local forwarding** is supported desktop to desktop.
- Pairing, scopes and revocation work the same over both.

*Strongest argument for Astra's named pipe:* the OS enforces who the peer is, there's no token file to steal, and no
TCP port exists at all while remote access is off. I reject it because a webview can't open a pipe. The shell would
have to proxy every message, and remote access needs a WebSocket anyway, so there would be two transports to test.

### Product thesis

**Recommendation:** merge the two around one spine.

- A **Task** carries pinned, versioned done-criteria (Astra), which can come from a plan item (mine).
- Each attempt produces a **Receipt**. Its checks are run by the engine, bound to a tree hash, and go stale when the
  tree changes.
- The **Desk** lists the next human action across machines.
- **Actions:** Land, Request changes, Try another approach, Hand off, Discard. Second opinion is an explicit
  action.
- **Plans** stay, but come late and stay thin: a parser, a board, dispatch, and ticks that the engine writes to the
  base branch *after* landing. Ticking inside each worktree's landing commit, as I proposed, makes parallel `[P]`
  items conflict on adjacent lines of the same plan file.

*Strongest argument for Astra's leaner thesis:* plan files are this rebuild's habit, not most projects', and parsing
Markdown conventions is brittle. "Compare under identical conditions" is a sharper claim, and easier to test.

### Cut list

**Recommendation:** take the union of both cut lists, with these rulings:

- Mythra stores no secrets. Providers own sign-in; Mythra shows which source is in use and refuses ambiguous
  billing.
- No Mythra-managed child tasks in 2.0. Provider-native sub-agents appear in the timeline.
- No hidden-provider-names comparison mode: a nice research idea, a poor use of 2.0 time.
- Keep "push and open a PR via `gh`" as one Land option, with no PR monitoring.
- Cursor/ACP comes in 2.1.
- OpenRouter and LM Studio work only through the user's own Codex config.

*Strongest argument for keeping children:* delegating across providers from inside a run was a 1.x headline feature
("have two Opus agents review this and a Sol agent write the tests"). Native sub-agents can't cross providers or get
their own worktree. This is Morgan's call, not ours.

### How agents see Relay skills

**Recommendation:** native loading first.

- Claude runs with `settingSources` set to user, project and local.
- Codex uses the user's own `CODEX_HOME`. Each provider has an "Isolated" switch.
- Explicit injection is only for providers without native discovery. It uses Astra's 128 KiB per-file and 256 KiB
  total caps and the "visible exactly once" fixture.
- Astra's resolver drives detection and the "what this agent sees" panel.
- Relay sync runs only when Morgan presses **Sync now**, never on its own.

*Strongest argument for isolation:* a user's `config.toml` or hooks can change Mythra sessions in ways Mythra can't
see, and a shared home mixes Mythra threads into the CLI's history.

### File-size limits and tests

**Recommendation:**

- **File sizes:**
  - Handwritten modules warn at 400 lines and fail at 600.
  - Entrypoints are capped at 150 lines and tests at 900.
  - Generated files are exempt, and every exception is recorded with a reason.
- **Tests: the union of both lists:**
  - lifecycle tables;
  - the adapter contract suite on recorded replays;
  - subprocess fakes that fragment output and exit early;
  - SQLite fault injection and crash-boundary replay;
  - Git safety on temporary repos;
  - the Windows launch fixture;
  - the importer on a scrubbed fixture;
  - protocol N and N-1 compatibility.
- **Gates:** `pnpm check` under 90 seconds, plus CI on Windows and macOS for PRs.

1.x disabled tests at Morgan's request (README line 256, `AGENTS.md`), so all of this needs Morgan's explicit yes.

*Strongest argument against CI:* flaky macOS runners cost a single maintainer time. A local gate plus a release
rehearsal may be enough.

### Milestone order and the first usable build

**Recommendation:** Astra's vertical-slice order, with three changes.

1. **M1 is a packaging spike, not a full update drill:** a signed sidecar on both OSes and an engine that survives a
   window close. The update drill moves to the release milestone, because reinstalling is now acceptable.
2. **Native Relay loading ships with the first provider.** It's configuration, not a feature.
3. **The first usable build is defined as:**
   - one provider (Codex, whose protocol is documented and typed);
   - projects and worktree threads;
   - a streaming timeline, approvals, Stop and a queue;
   - a basic diff view and checks run by the engine;
   - all of it surviving a window close.

   Morgan should be able to build the next milestone inside it.

*Strongest argument for my early update drill:* learning in week one that in-place update fails avoids designing
around it later. With reinstalling now acceptable, that is worth little.

## 4. What both proposals missed

1. **The cost of setting up each worktree.**
   - The problem: each tree gets its own `node_modules` and Cargo `target/`. On Windows that also means MAX_PATH
     limits, Defender scanning and gigabytes per tree.
   - The plan needs:
     - a contract for the setup command;
     - shared caches (the pnpm store, `sccache`);
     - a disk budget shown on the Desk;
     - garbage collection for snapshot refs, which otherwise keep objects alive forever.
2. **Relay invocation modes.** `library.json` carries `defaultInvocation: "auto"` and `manualMode: "builtin"`, and
   `state.json` can carry an `instructionsBlock`. Neither proposal reads them. Mythra must not list manual-only
   skills in an automatic index. Confirm what these fields mean from the Relay source.
3. **Rate-limit headroom before fanning out.** Try another approach, Second opinion and parallel plan dispatch all
   draw on the same subscriptions Morgan uses in T3 and the CLIs. Show the remaining headroom before dispatch.
4. **Betas installed side by side.** Morgan has to dogfood 2.0 while 1.x stays usable. Until GA, betas need their own
   identity (`com.mythra.code.beta`) and data root, separate from dev builds.
5. **Authenticode.** With reinstalling allowed, every user hits SmartScreen's "Unknown publisher" warning, now with an
   extra sidecar executable too. Decide on Azure Trusted Signing or an equivalent before 2.0.
6. **The tools agents can call.** I named `/mcp`, and Astra implies one. The merged plan must specify:
   - the tools;
   - auth per session;
   - how each provider gets them (an in-process server through the Claude SDK; per-thread config for Codex).
7. **A fresh audit against today's T3.** T3 already delegates across providers, hands off worktrees, links machines
   and schedules tasks. So Hand off and Race don't set Mythra apart. Engine-run evidence bound to tree hashes, stale
   verdicts, Plans and Relay do. Audit against the current T3 release, not my `f012147a` snapshot.
8. **A schedule and a re-scope gate.** This is roughly 40–65 sessions with one reviewer. Set a date for the first
   usable build, and review the scope if that date slips.
