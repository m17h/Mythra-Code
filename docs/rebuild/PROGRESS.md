# Build progress (Alpha 1 run)

This is the coordinator's log of the waves of agents building Alpha 1. Plan items are ticked in
[PLAN.md](PLAN.md); this file records how the work was run.

## How waves work

- **Who writes what:** the coordinator (the main thread) starts agents and merges their work. Agents
  never commit; the coordinator commits after each wave.
- **Shared checkout:** used only when agents write separate files. Parallel code changes get their own
  worktrees, and the coordinator merges them into `main`, then removes each worktree and its branch.
- **Build hygiene:** every cargo and tauri command uses the shared target dir,
  `%LOCALAPPDATA%\mythra-dev\cargo-target`. Spikes live in `%LOCALAPPDATA%\mythra-dev\spikes` and are
  deleted when done.

## Repo

- **Commit identity:** `Morgan Germani <75085279+m17h@users.noreply.github.com>`, the same as 1.x.
- **`origin`:** `https://github.com/m17h/Mythra-Code.git`, fetched. `origin/main` is 1.37.3, with unrelated
  history.
- **Pushing is blocked on purpose:** the push URL is `PUSH_DISABLED_until_Morgan_says_so`. Only when
  Morgan says so, run `git remote set-url --push origin https://github.com/m17h/Mythra-Code.git`, then
  follow M7.9.

## Wave 1: foundations (started 2026-12-19)

| Item | Agent | Output |
|---|---|---|
| M0.1–M0.2 skeleton, AGENTS.md | Opus | repo root, packages/*, apps/* |
| M0.8 + M0.10 engine stack spike | Opus | docs/decisions/0001-engine-stack.md |
| M0.6 Claude quirk harvest | Opus | docs/providers/claude.md |
| M0.7 Codex, platform, Git and ACP quirks | Opus | docs/providers/{codex,platform,git,acp}.md |
| M0.11 T3 audit + sub-agent design | Opus | docs/research/t3-audit.md, docs/spec/subagents.md |
| M0.3–M0.5 specs | Opus | docs/spec/{product,protocol,lifecycle}.md |
| M0.12 design exploration | GPT-6.3 Astra | docs/design/explorations/ |

## Next: wave 2 (once wave 1 lands)

- Tauri shell, engine bootstrap and mythra-spawn, following the spike's recipe.
- Protocol package.
- Store, lifecycle reducer, provider-kit and the fake provider.
- Relay package.
- Git package.

Wave 2 also needs Morgan's pick of a design direction for M0.13.

## Notes for later waves

- **The Claude quirk registry is `docs/providers/claude-code.md`, not `claude.md`.** On Windows, `claude.md`
  is the same filename as `CLAUDE.md`, so agents would load it as instructions.
- **CLAUDE-001/003 vs D1 (native settings).** The harvest recommends `settingSources: []`, because an
  `env` block in a settings file can override billing. D1 keeps native settings. To get both:
  - build the child environment from scratch, without inherited API-key or cloud overrides;
  - check billing from the running process's `initialize` (CLAUDE-002) before sending anything;
  - refuse, and record the send as **never sent**, whenever the billing source doesn't match the selected
    method.
- **Codex in shared mode (D1, the user's own `CODEX_HOME`).** These rules come from CODEX-003 and
  CODEX-005:
  - Never sign in with an API key and never sign out. Either one would change the user's terminal Codex and
    Codex Desktop.
  - Check the account before every billed request.
  - Never write to the user's `config.toml`. Overrides go only into each thread's start config.
  - API-key billing for Codex is available only with the Isolated switch on.
- **Spec follow-ups from the shell:**
  - add `GET /admin/status` → `{state, activeWork}` to protocol.md (done with M1.7);
  - the singleton lock is a named pipe plus `bootstrap.lock`, not `engine.lock`;
  - a "Restart engine" action for an engine that stops responding is not built yet.
- **Testing the shell from an agent terminal:** the shell runs inside a job that forbids breakaway, so the
  engine dies with that job. Test launches from Explorer.
- **`mythra-spawn` and `--raw-args` (done):** `mythra-spawn run [--parent-pid <pid>] --raw-args -- prog
  args` puts each argument into the child's command line as-is (Rust `raw_arg`), so exec's
  `cmd.exe /d /s /c "<line>"` reaches cmd verbatim (PLATFORM-008). Windows-only: elsewhere the flag is a
  usage error (exit 64), since exec runs shell lines there as `$SHELL -lc <line>` without it.
  `packages/exec/src/job-spawner.test.ts` proves it end to end with the built helper and skips when
  no current build is in the shared Cargo target.
- **Voice and usage (backends for M3.10, M3.14, M3.15, merged):** `packages/voice` and `packages/usage`
  are done; the items stay open until the UI ships. Follow-ups for the engine wiring:
  - `@napi-rs/keyring` has a `.node` binary that esbuild can't bundle. Done with M1.5: `desktop.mjs`
    marks it (and node-pty) external and copies both into `binaries/engine/node_modules`. Signing
    the `.node` files waits for D6.
  - The Codex adapter must subtract cached tokens from input before reporting usage.
  - `TokenUsage` has no cache-write field yet; add it in protocol when the Claude adapter reports it.
  - Long-context price tiers aren't modelled.
- **Codex adapter (M2.1, M2.2, merged):** M2.3 followed on 2026-12-21 (its entry is at the end).
  CODEX-048: running a command makes Codex itself write
  `[projects.'<cwd>'] trust_level="trusted"` into the user's `~/.codex/config.toml`. We only detect it
  and report a diagnostic. Whether shared mode should revert that write is Morgan's call (asked).
- **Recorder flush race (fixed at merge):** `recorder.close()` returned an already-resolved promise
  on the second call, so a session closed after its process exited could return before the
  recording reached disk (the `replay.test.ts` flake). `close()` now shares one promise, and the
  fake and Codex sessions await it even when already closed.
- **Claude adapter (M3.1-M3.4, merged):** live on CLI 2.1.346 for detect, the billing check, plain
  answers, approvals, Stop during a tool call and MCP injection. Steer, resume, the usage limit and
  questions were checked only in replay through the real SDK against a fake CLI; check them live
  during the dogfood (M2.14). CLAUDE-033: bypass mode never calls our permission callback, so a
  question in bypass mode may go unanswered; untested. Deferred quirks (004, 005, 009, 035, 048,
  064, 066, 068) each name the plan item that will handle them.
- **Watch for: lost output through mythra-spawn.** While adding `--raw-args`, a throwaway script once got
  the right exit code but no stdout through the helper. It didn't happen in 20 more runs. If Run or
  checks ever show an empty log with a real exit code, suspect the helper's pipe handling first.
- **Project instructions and agent config (backend for M3.17, M3.18):** `packages/project-config`
  (`@mythra/project-config`, imports only protocol and relay). Both items stay open until the engine
  wiring and the UI ship. Storage and sync choices are in decisions/0004. API:
  - `discoverInstructions(root, {env, isolated})` → `InstructionsOverview` (global and ancestor
    layers from Relay's `resolveInstructions`, read-only; project and nested files found by a bounded
    walk; per-provider `loads`; `sync` per folder; problems such as `diverged`, `codexDocOverCap`).
  - `readInstructionFile(path)` → text (LF, no BOM) plus `revision` (sha256 of the bytes), `eol`, `bom`.
    `writeInstructionFile(root, relPath, text, expectedRevision)` writes atomically, puts the file's
    line endings and BOM back, and returns `conflict` if the file changed; it refuses anything that
    isn't an instruction file inside the project.
  - `readSyncFiles(dir)` and `linkInstructions(dir, {expected, resolution?})`: CLAUDE.md becomes
    `@AGENTS.md`; `diverged` needs `useAgents`, `useClaude` or `keepBoth`.
  - `readProjectConfig(root)` and `updateProjectConfig(root, patch, expectedRevision)` for
    `.mythra/project.json` (`null` in a patch removes a key; unknown keys survive; a newer file
    version is never written). `resolveAgentConfig({project, personal, customPresets})` →
    `ResolvedAgentConfig` with `origins` per field. `BUILTIN_PRESETS`: careful, fast, autonomous.
  - The schemas the UI needs are in `@mythra/protocol` (`entities/project-config.ts`).

  The engine must still: add methods (`instructions.overview`, `instructions.write`,
  `instructions.link`, `projectConfig.get`, `projectConfig.update`, `projectConfig.setPersonal`,
  `presets.list/save`) with fixtures, and map `conflict` to `REVISION_CONFLICT`; store personal
  overrides and user presets in SQLite; re-resolve on file change (watch `.mythra/project.json` and
  the instruction files); enforce `subagents.*` in the delegation handler (they replace the hard-coded
  subagents.md §6 defaults), `followUps.*` in M3.19, `access` through `Capabilities.permissionModes`,
  and `effort` only when the provider lists it; leave `skills.disabled` out of injected skill indexes.
  `Project.defaultProvider/defaultModel` overlap `roles.main`: treat them as the personal layer's
  `roles.main` or retire them. Read the config from the project folder, not from a worktree.
  CLAUDE-069, CLAUDE-070 and CODEX-049 are `unverified` until a live check (named in each entry).

### M1.8 · Web client

- `apps/web/src/data/` exposes `useConnection`, `useProjects`, `useThreads(projectId)`, `useDesk`,
  `useProviders`, `useThread(threadId)`, `useTranscript(threadId)` (includes `loadOlder`),
  `useDraft(threadId)`, `usePendingRequests(threadId)`, `useRequest` and `useCommand`. The shared
  client owns watermarks, reconnect and command receipts. Keep `App`'s client context and routes.
  Apply the chosen design to its frame, `Thread`, `Transcript`, `Requests`, `NewThread` and `style.css`.
- Desktop uses `engine_connection`. For `pnpm dev:web` at `http://localhost:5173`, run a dev engine
  with the same absolute `MYTHRA_HOME` (Vite defaults to `~/.mythra/code-dev`). Only the Vite
  server reads the bootstrap secret. Verified paging, draft reload and approvals in Chromium
  against FakeEngine. Live shell and WebSocket integration remains for M1.9.
- **Engine feature ports (engine side of M2.13, M3.6, M3.10, M3.13-M3.15, M3.17, M3.18; boxes stay
  open until the UI ships):** `apps/engine/src/features`. Choices are in decisions/0005. Wiring for
  the coordinator:
  - `createFeaturePorts(deps)` → `Partial<FeaturePorts>`; pass it as `createEngine({ ..., features })`.
    `deps`: `dataDir` (output spill files go under `outputs/`), `spawner` (in the app
    `createJobSpawner({ binary: <mythra-spawn> })`, so Stop kills the tree; tests use
    `createNodeSpawner()`), `voice.backend` (`keyringBackend({ service })` with the build's
    identifier; tests `memoryBackend()`), optional `env`, `stopGraceMs`, `terminal` (`loadPty`,
    `homeDir`), `relay` (`env`, `run`, `syncTimeoutMs`, `watch`) and `timeZone`.
  - The bundle needs `node-pty` and `@napi-rs/keyring` (plus `keyring-win32-x64-msvc`) marked
    external in esbuild and copied next to the engine. Without node-pty, `terminal.open` answers
    CAPABILITY_UNSUPPORTED and everything else works.
  - Compose's `ProviderPort` must forward `OpenSessionRequest.instructions` and `skillRoots` to the
    adapter (core's `createAdapterProviderPort` already does). That's how Relay's injected layers and
    the skills index reach a session.
  - Core hooks added for features: `FeaturePort.prepare` (slow I/O before the global lane: voice
    transcription, `relay.syncNow`), `stream`, `topic` (the `output`, `usage` and `relay` snapshots),
    `attach(host)` (after recovery, before the gate opens) and `close`; `FeatureHost.commit` and
    `touchSettings` (`limits.set` bumps the settings revision); `UsagePort.reachedBudgetId` (Q1b in
    `turn.send` and `thread.create`, Q7 in dispatch, `apiKey` only) and `usageRecorded`;
    `RelayPort.sessionContext` (asked at every session open; its digest is part of the session key).
    Core reads `runSessions`, `terminals`, `checkRuns`, run configs and checks into the thread and
    project snapshots itself. `relay.dismissHint` is a core settings handler.
  - New protocol methods with fixtures: `instructions.overview/read/write/link`,
    `projectConfig.get/update/setPersonal`, `presets.list/save/remove`. Personal overrides and user
    presets are in schema migration **v2** (`personal_agent_config`, `agent_presets`); renumber it if
    another branch lands a v2 first (`migrate.test.ts` is now version-relative).
  - Codex usage: the adapter now subtracts cached tokens from input (CODEX-050, proven by the
    `approval.jsonl` recording).
  - Not done here, answering CAPABILITY_UNSUPPORTED: `checks.*` and `checkRun.get` (they need a core
    hook to take and release the writer lease, and L5's cancel-on-dispatch, before a check may run;
    I-K3), `runConfig.find` and `runConfig.dismissSuggestion`. Also open: provider-reported limits
    (the usage topic's `limits` is empty), a `TokenUsage` cache-write field, the shared lease for Run
    and terminals (S1), a live Run count for idle exit (I-S5), and a push for agent-config changes
    (there's no topic; the UI re-queries, and every query and session open reads the files fresh).
- **Managed sub-agents and `/mcp` (M3.11, M3.5):** core's `delegation/` implements the engine side;
  `apps/engine/src/mcp/` is the endpoint. Tested end to end with the fake provider (codex parent,
  claude child) and the official MCP SDK client; no live provider check yet. Wiring for `compose.ts`:

  ```ts
  import { createMcpEndpoint, projectAgentConfig } from "./mcp/index.ts";
  const mcp = createMcpEndpoint({
    url: () => `http://127.0.0.1:${http.port()}/mcp`, // lazy: read when a session opens
    version: o.version,
    log: o.log,
  });
  const engine = await core.createEngine({ ...,
    agentTools: mcp.agentTools, agentConfig: projectAgentConfig() });
  mcp.attach(engine);
  // extraRoutes: { "/mcp": mcp.route }   (auth "none": it checks its own tokens; every method)
  ```

  - `createEngine` installs core's `Delegation` as `features.delegation` itself (the `child.*` commands
    and the turn hooks), unless one is passed. Don't pass one. Advertise `subagents` once `/mcp` is
    mounted: `capabilitiesOf(features)` won't see it.
  - Sessions opened before `attach` or before the port is known get no tools. Each session's token is
    revoked when the session closes; only `sha256(token)` is kept, in memory.
  - **Run and checks features:** the tools dispatch `runSession.start/stop`, `output.read`, `checks.run`
    and `checkRun.get` with an `agent` principal (`kind: "agent"`, scopes view/host/stop,
    `agent: { threadId, turnId }`; protocol.md). The Run feature must apply S2 approval when
    `principal.kind === "agent"`. `mythra_run_*` reads `runSessions` from the thread snapshot and the
    `output` topic, so the Run item must fill both. Until it lands, the tools answer `unsupported`.
  - Merge hot spots: `engine.ts`, `engine/index.ts`, `snapshots.ts` (now fills `children` and `parent`)
    and `apps/engine/package.json` also change on the WS and feature-port branches.
  - Deviations from subagents.md: the tool handlers live in `delegation/agent.ts` and
    `apps/engine/src/mcp/tools.ts`, not one file per tool. A wake for a parent that's running but not
    steerable is delivered as a new run after its turn ends, not at the head of its queue. `blocked` is
    derived in the task view, not stored. `access: "inherit"` with no supported mode at or below the
    parent's fails `access_unsupported` instead of falling back to `ask` (I-C1).
  - Not built yet: the Stop preface for the parent's next run (§5.3 step 4), the launch pacer and
    engine-wide active-run cap, spending limits and the disk-budget codes (M3.15), holding a cancelled
    child's queue, revoking tokens on archive (calls still fail: no active run), and Codex Code Mode's
    nested blocking calls (CODEX-MCP-NESTED). CLAUDE-044 (resumed session's MCP not connected on the
    first request) still needs its live spike. No opt-in live smoke script: it needs `compose.ts`.
- **Engine process (M1.5 WebSocket server, M1.7 lifecycle, composition):** `apps/engine` now runs
  the real engine. How to plug in what other items build:
  - `startComposedEngine(options)` in `apps/engine/src/compose.ts` builds everything: the
    bootstrap, `core.createEngine` with the Claude and Codex adapters (through
    `createAdapterProviderPort` and a `createProcessLauncher` on mythra-spawn), the Git port (core's
    default `createGitPort()`), the ExecPort (`exec-port.ts`), the WebSocket server on `/ws` and
    the lifecycle. `main.ts` only resolves paths, the log and the helper, then calls it.
  - **Features:** pass `features: Partial<FeaturePorts>`, or a factory
    `(ctx: {paths, log, providers, spawner, launcher}) => Partial<FeaturePorts>` for ports that start
    processes. They are merged after the built-in
    `engineControl` port (`engine.drain`, `providers.refresh`), so a feature can replace it.
    `hello.capabilities` is derived from which ports are present (delegation → `subagents`,
    runSessions, terminal, voice, usage, relay, handoff, checks), unless `capabilities` is given.
    `ctx.spawner` is a Job Object spawner on mythra-spawn (the plain Node spawner when run from
    source without the helper); `ctx.launcher` is the provider launcher.
  - **`/mcp` and other endpoints:** `extraRoutes: { "/mcp": { auth: "none", handler } }`. Routes
    match any method, Host and Origin are checked first, and `auth: "bootstrap"` requires the
    bootstrap secret. The handler gets the raw `IncomingMessage`/`ServerResponse`.
  - **Lifecycle:** recovery (E4) runs in `createEngine` before the port opens. Idle exit needs no
    clients, `engine.keepRunningInBackground` off, nothing running, queued or waiting on a live
    request, and no committed change for 10 minutes. `drain(wait)` lets turns, checks and Run sessions
    end; after 60 minutes it escalates to `stop`, and `stop` exits 30 s after the stops went out
    whatever is left (the Job Objects end the trees). While draining, core accepts only
    `request.answer`, `turn.stop`, `child.cancel`, `runSession.stop`, `checks.cancel`,
    `terminal.close`, `followUp.cancel`, `draft.set` and `engine.drain`; everything else gets
    `ENGINE_DRAINING`.
  - **Known gaps:** `sub.open` ignores `since` and always answers with a snapshot (the publish bus
    keeps no catch-up ring); the `engine` topic isn't served by core yet; the `providers` topic
    isn't republished after detection finishes; `engine.setBackground` returns
    `CAPABILITY_UNSUPPORTED` (use `settings.update` on `engine.keepRunningInBackground`);
    `ExecPort.killTree` refuses, because a verified kill needs mythra-spawn's job; Claude billing and
    Codex's Isolated switch aren't read from settings yet (Claude subscription, Codex shared mode). A
    long-running Run session holds a `drain(wait)` until the limit.
  - **Detached survival** (the engine outliving the shell) can't be tested from an agent terminal,
    whose job forbids breakaway. Test it from Explorer.
- **Engine wiring (coordinator):** `compose.ts` always mounts `/mcp` (managed sub-agents and agent
  tools) and passes `agentTools`/`agentConfig` to `createEngine`; `main.ts` passes
  `createFeaturePorts` with the Job Object spawner and the keychain (`com.mythra.code.beta`, or
  `.dev` for dev builds). Smoke-tested from source: ready in 339 ms, `hello` advertises subagents,
  runSessions, terminal, voice, usage, relay and checks; `/mcp` without a token is 401; drain(stop)
  exits 0. `checks` is advertised because the shared feature port has the key, though `checks.*`
  still answers CAPABILITY_UNSUPPORTED until the checks item lands.
  - Still open: provider-reported limits (the usage topic's `limits` is empty), a `TokenUsage`
    cache-write field, and a push for agent-config changes (there's no topic; the UI re-queries, and
    every query and session open reads the files fresh).
- **Checks, Receipt, Find, and the shared lease (engine side of M2.10, M2.11, M3.9):**
  `checks.*`, `checkRun.get`, `receipt.get/list`, `runConfig.find` and
  `runConfig.dismissSuggestion` are served (`features/checks-port.ts` and its parts).
  - Core hook: `FeatureHost.lease(req)` (`engine/feature-leases.ts`) takes or releases a lease as a
    step in the thread's actor: `acquireCheck` (refused when a turn is live or the lease isn't
    free), `release`, `sharedAcquire/sharedRelease` (`runSession`, `terminal`) and
    `acquireGitOp`. Its `write` callback commits in the same transaction. `ChecksPort.supersede`
    is called when a turn's acquire returns L5's `cancelCheck`; the check kills its tree and
    releases, and that wakes the turn. L5 now covers any thread's turn (NOTES.md 14), and recovery
    frees check and Git-op writers and zeroes shared holders.
  - Checks run in the thread's checkout under the writer lease, one at a time, and go stale or
    current from the live tree on every read. Post-run checks queue at turn end, and the Receipt
    lists them. Receipt risk flags covered only `checkInputChanged` here; M2.11 added the rest (below). Results
    aren't pushed when the tree changes; that needs a file watcher (M4).
  - Find runs a detector (package scripts, Cargo, Make, Compose, Python, Go, Deno, Procfile), then
    an optional model pass only through a provider mode with `level: "readOnly"`. The model runs
    in an empty folder, and the session is closed and its answer dropped if it opens a request or
    uses any tool besides read or search. The suggestion is never applied and nothing is launched.
    Residual risk: with Codex `read-only`, a command may start before the guard sees it, but only in
    that empty folder. `OpenSessionRequest.threadId` is now optional (Find opens a thread-less
    session). **Compose and MCP wrappers must inject nothing thread-specific when it's absent.**
  - **For the lifecycle agent (idle exit, §10.1, I-S5):** `FeaturePort.activeWork?()` on
    `features.checks` (the same port object serves Run, terminals, checks and Find) returns live
    Run sessions + open terminals + running check batches + live Finds. Idle exit should use
    `(features.checks?.activeWork?.() ?? 0) + <core's live turns>`, passed in as bootstrap's
    `activeWork`.
  - For M2.4: `checkout.remove` should take `host.lease({ op: { type: "acquireGitOp", op:
    "remove", opId } })`. It answers `busy` while a Run session or terminal holds the checkout.
  - Not covered by tests: the terminal's shared lease (no node-pty in tests). Reproduction checks
    answer CAPABILITY_UNSUPPORTED.
- **M1.9 kill-and-reopen (PC) and the first live run of the composed engine:** the PC box is ticked;
  the Mac part stays open.
  - **Automated, in `pnpm check`:** `apps/engine/src/kill-reopen.test.ts`, about 4 s. One real engine
    process (`src/testing/fake-engine.ts`: the composed engine with the fake provider in both slots,
    through mythra-spawn) holds a turn with a running tool and an open approval, a queued message, a
    draft, a send still waiting for its start reply, and a Run session. The test kills it by the
    PID it spawned and starts it again on the same home. It checks: every recorded descendant is
    gone (PID plus creation time), and the same client reconnects and resnapshots. It also checks
    `interrupted`/`engineLost`, the tool `cancelled`, a late answer refused `REQUEST_EXPIRED`, the
    queued message `held(engineRestart)`, the draft kept, `unresolved`/`delivery unknown` with a
    `deliveryUnknown` hold, the Run session `lost`, and no open or send by the new process until the
    user releases the message (then exactly one). A second, in-process test kills the *window*
    mid-approval: the reopened client answers once, a re-send gets the receipt, and another answer
    gets `REQUEST_ALREADY_CLAIMED`. The process test needs a current mythra-spawn build and skips
    without one. `findSpawnHelper` (`src/testing/engine-process.ts`) trusts the sources' last commit
    time when Git shows them unchanged, because a fresh worktree's checkout times make every build
    look stale. `packages/exec`'s job-spawner test still compares file times, so it skips in fresh
    worktrees.
  - **Live, opt-in: `pnpm live:smoke --paid [step ...]`** (`apps/engine/src/live/`). It runs
    `node src/main.ts` on a temporary `MYTHRA_HOME` with the real adapters and drives it with
    `@mythra/client`. The models are Haiku (`low`) and gpt-6-luna (`low`). Steps: `claudePlain`,
    `codexPlain`, `claudeApproval`, `codexApproval`, `claudeStop`, `codexStop`, `steerAndQueue`,
    `runSession`, `delegateToCodex`, `killMidTurn`, `killMidApproval`, `killMidRun`. All 12 passed on
    2026-12-19 (Claude Code 2.1.346, Codex 0.177.1), in about 80 s. Timings: the engine was ready in
    about 1 s from source, provider detection took about 1.5 s, and kill → restart → resnapshot
    took about 3 s. Stop ended the turn in about 370 ms on both providers. A Claude parent
    delegated to a Codex child and got the result back. Releasing the held message after a crash
    resumed the Claude session and completed. All turns were billed to the subscriptions; the API
    price would be roughly $0.20–0.30 for the whole day's runs.
  - **Bugs found and fixed:**
    - `queue.release` after an interrupted or failed turn never dispatched. Q8 put the interrupted
      turn into `requires`, so Q6 held the entry again on every release, and nothing queued before
      a crash could ever be sent. Q8 now follows only a turn still active (lifecycle.md updated;
      reducer and invariant tests).
    - Sends in the ~1.5 s after start-up answered `PROVIDER_UNAVAILABLE` ("not installed") while
      detection ran, which a reopened app sending a kept draft would hit. Commands that capture a
      binding now wait for the first detection (`ProviderPort.whenDetected`, at most 30 s).
    - Codex Stop left the running command alive (CODEX-051, new). Codex keeps it as a background
      terminal, still writing in the checkout after the lease is freed. A stopped turn now
      terminates the background terminals its own commands started before it reports `turn.ended`.
    - Claude's auth fingerprint held the account email and organization in clear text. That
      fingerprint is in every persisted binding and goes to every client. It's now a hash, as
      Codex's is and as protocol.md says.
  - **Open, not fixed:**
    - Claude Code runs read-only commands (`echo`) without asking even in "Ask" (`default`) mode.
      This is Claude's own permission behavior, so the smoke uses `node -e`. If the UI's "Ask" label
      should mention it, it needs a registry entry.
    - The engine never fills `Turn.usage` (or `Receipt.usage`); usage reaches only the usage port.
    - A thread snapshot carries only open and claimed requests, so after a reconnect a transcript
      `request` item can't show how its request ended (answered, expired). It's per spec, but the
      approval card's history needs it, so it's a UI question.
    - Detection runs the providers one after the other.
- **Thread launch and follow-ups, engine side (M3.19; branch `t3/thread-launch-followups-engine`):**
  spec in [followups.md](../spec/followups.md). Core's `followups/` holds the launch, the follow-up
  records and the `FollowUpService` (conditions, clock-port timers, recovery, cancel); the pure
  reducer is `lifecycle/follow-up.ts`. Delegation owns it (`Delegation.followUps`): follow-ups share
  its lane and its wakes (`parent_wakes.follow_up_ids`), so `child.deliverHeld/dismissHeld` also
  release or drop a held follow-up. Store migration **v3** (`thread_launches`, `follow_ups`, and the
  new `parent_wakes` column); renumber it if another branch also adds v3. `/mcp` gained
  `mythra_thread_launch` and `mythra_followup_create/list/cancel`; `mythra_thread_read/send` also
  accept threads the caller launched. Protocol: `FollowUp` and `ThreadLaunch` entities on the thread
  topic, `followUp.cancel`, `followUp.list`. `projectAgentConfig()` now also returns `followUps`.
  - **M3.19 stays unticked:** the UI half (drawing follow-ups on the Desk, the launch card, the
    launched-by link) isn't built. `checksPassed` and the Desk entries landed later (below).
  - A waiting `afterDelay` follow-up keeps the engine from idle exit (`EngineActivity.followUpTimers`).
  - Merge hot spots: `snapshots.ts` (three more reads), `engine/ports.ts` (`AgentConfigPort.followUps`),
    `engine/activity.ts`, `delegation/service.ts` and `wakes.ts`.
  - Open: a paid target with `paidLaunch: "confirm"` is refused (no launch approval for top-level
    threads yet); a `finished` follow-up only re-checks when one of the watched thread's turns ends, so
    archiving an idle watched thread fires it at the next restart; `followUp.cancel` isn't allowed
    while draining; a retried `mythra_thread_send` that started a run on a launched thread starts
    another (sends to children are idempotent through their task).
- **Coordinator follow-ups after merging M3.19:**
  - `followUp.cancel` is now allowed while draining.
- **"When checks pass" follow-ups and follow-ups on the Desk, engine side (M3.19 follow-up; branch
  `t3/checks-followup-desk-entries`):** spec in [followups.md](../spec/followups.md) §4.3 and §7.
  - `checksPassed` fires once when the watched thread is finished (as for `finished`, counting a run
    that ended at or after the follow-up was made, since the v3 row keeps `after_turn_seq` for
    `finished` only) and its checks settled after that run with every approved check passing for the
    tree they ran on. The checks feature reports a settled set (a batch that ran to its end, or a run
    whose checks were all already current) through the new `FeatureHost.checksSettled` →
    `DelegationPort.checksSettled` → `FollowUpService.checksSettled`. Failed checks leave it waiting
    and a later pass fires it. A project without runnable checks (untrusted, not Git, or no approved
    check) falls back to `finished`, and the launch's `notes` or the create's `next` says so.
    `CHECKS_CONDITION_SUPPORTED` is true. No store migration.
  - Desk: a held wake (child results and/or fired follow-ups) is a bucket-1 `childResultsHeld` entry
    on the owner; its waiting follow-ups ride on its first entry as `DeskEntry.waitingOn`, or on a
    bucket-4 `followUpWaiting` entry when the thread has nothing else on the Desk. Protocol: the new
    kind and field, with the desk fixture. Follow-up and wake writes happen on the lane, so a lane
    commit that touches one names the owner (`delegation/desk-refresh.ts`) and a step on the owner
    publishes the Desk difference (`ThreadStep.deskSince`); the test checks the deltas against the
    snapshot.
  - `threadSnapshot` reads named queries now (`readNamed` in `snapshots.ts`), same output.
  - Tests: `apps/engine/src/mcp/followup-checks.test.ts` (fails then passes, fires once; no-checks
    fallback; idle launcher's entry; live Desk deltas), the held entry in `followups.test.ts`, and
    `checksPassedMet` rows in `lifecycle/follow-up.test.ts`. The `/mcp` fixture gained `checks: true`.
  - Open: a settle a crash cut off before the lane heard it isn't recovered (the follow-up waits for
    the next settled set); the launcher's entry doesn't say the watched thread's checks failed (that
    thread's own entry does).
- **Projects, worktrees, Receipt, Desk and Keep (M2.4; engine side of M2.11, box stays open for its
  UI):** all through core's command bus, with tests in `apps/engine/src/features/review.test.ts`.
  - **Worktrees.** A new worktree runs the project's "Before each worktree" command once, before the
    first turn, only when the project is trusted (untrusted: a notice, nothing runs). It runs through
    the feature port's spawner (the Job Object in the app), as a `Worktree setup` tool item whose
    output is a `tool` output. If it fails or times out (15 min), the first message isn't sent; the
    user sends it again to go on. The task's base snapshot is taken after setup, so its files never
    show in a Receipt. Recovery marks a setup the engine died in as failed.
  - **`checkout.remove`** (core `handlers/checkouts.ts`): refused while a turn, check, Run session
    or terminal is live (`THREAD_BUSY`/`LEASE_BUSY`, via the Git-op writer lease) and, without
    `discardUncommitted`, while the worktree has uncommitted changes (`INVALID_STATE dirty`). It
    closes the threads' idle provider sessions first (PLATFORM-028: Windows can't delete a process's
    working folder). The branch is deleted only when none of its commits are missing elsewhere;
    otherwise the result says why it stayed. The row stays with `removedAt`; its threads can't send.
  - **Receipt** (`features/receipts.ts`, `features/risks.ts`): diffs the task's base snapshot to the
    turn's end, carries the turn's last `report` item and a Keep message draft, and flags risks from
    a small set (secrets added or secret files touched, tests deleted/skipped/modified, check inputs,
    CI, dependencies, lockfiles, config, deleted files, large or binary diffs). Secret values are
    never copied. Receipts and check-run changes are written in the thread's actor
    (`FeatureHost.thread`, the lease `write`'s step), so review state and the Desk follow them.
  - **Desk** (`engine/desk.ts`, `engine/review.ts`): bucket 1 for requests and holds (a thread there
    isn't also in "running"), 2 when the latest unreviewed Receipt has a failed check, 3 when it's
    unreviewed and idle, 4 for a live turn or running checks. `attempt.markReviewed` and
    `attempt.discard` are served.
  - **Keep** (`attempt.keep`, core `engine/keep.ts`, `@mythra/git` `keepTree`/`applyTreeChanges`):
    commits HEAD with the Receipt's changed paths set as its tree has them (exactly the Receipt's
    tree when the task started clean; the user's earlier uncommitted work stays uncommitted), with
    `commit-tree` (no hooks), on HEAD's branch by compare-and-set, never pushed. Refused when HEAD
    moved or when the live tree differs from the Receipt (`STALE_EVIDENCE` unless `acceptStale`). A
    retry that finds the commit already made records it without committing again. A file both the
    user (before the task) and the agent changed is committed as the agent left it, with both.
  - **Not built:** `project.relink` and the `missing` project state; `Checkout.diskBytes` (removal
    reports `freedBytes`). Repo-configured clean filters still run in snapshots, as before. (Keep
    no longer resets the index; see the loose ends below.)
- **Shell tray, notifications, open in editor (M2.12):** `apps/desktop/src-tauri` holds its own
  `desktop` WebSocket client (`watch.rs`) subscribed to `desk` and `settings`. The tray count is Desk
  buckets 1–3, and toasts are derived from Desk deltas (`attention.rs`). Closing the window now hides
  it to the tray; tray Quit is how the shell exits. The details are in `apps/desktop/README.md`.
  - **For the Desk agent (M2.11):** the shell keys on `DeskEntry.kind`. `checksFailed` and
    `readyToReview` each toast when a new entry id appears. A `running` entry that disappears counts
    as "finished", and one whose `refs.turnId` changes counts as "follow-up started". Keep ids stable
    per thing (as `request:<id>` is), or every resnapshot looks new. Nothing else in the shell
    depends on the M2.11 work.
  - **Protocol additions:** `settings.notifications?: {enabled}` is optional (absent = on), and core
    defaults and merges it. `packages/protocol/src/shell.ts` holds the shell ↔ web view contract: the
    `mythra:navigate` event (`ShellNavigate`), the `shell_set_active_thread` and `shell_open_*`
    commands, and `ShellError`. Fixtures are in `fixtures/v1/shell/`, and the Rust tests serialize
    against the same files. **For the web app:** listen for `mythra:navigate`, call
    `shell_set_active_thread` on route changes, and use `shell_open_*` for checkout paths.
  - **Engine heartbeat bug (fixed by the coordinator at merge: the engine now drops a connection only
    when a ping goes a whole tick unanswered; `ws/heartbeat.test.ts` reproduces the old drop):** in `apps/engine/src/ws/socket.ts`
    the interval ticks every 30 s. It pings only when `quiet > every` and terminates when
    `quiet > 2 * every`. A client that only answers pings is pinged on every other tick, so on the
    tick that terminates, `quiet` is about 60 s minus the round trip, and normal setInterval drift
    pushes it over. The engine then drops a healthy idle connection ("Connection reset without
    closing handshake"). Seen once live, after 180 s.
    - Suggested fix: ping when `quiet > every / 2`, or terminate only after an unanswered ping.
    - The shell works around it by pinging every 15 s. The web client may hit it too; it reconnects.
  - **Not done:** macOS toasts (`notify.rs` returns an error off Windows; the tray count still
    works). There's no settings UI for `notifications.enabled`, `editor.command` or
    `terminal.shell`, and the web app doesn't call the shell commands yet. Toast text uses the
    thread title and Desk detail, so user content goes to the OS notification history.
- **Hand-off, engine side (M3.7; branch `t3/handoff-engine-briefing`):** core's `handoff/` holds
  `facts.ts` (one store read plus the cumulative diff), `briefing.ts` (pure rendering: fixed section
  order, no clock or locale, code-unit sorting, every cut marked, 24 000 characters at most),
  `preview.ts` (`handoff.preview`, a pure read that pins nothing) and `start.ts` (`handoff.start` on the
  source's actor). `previewId` is a hash of the source's latest run and its queue; `handoff.start`
  pins a `handoff` snapshot and refuses with `STALE_SOURCE` when the run, the queue or the tree moved,
  and with `THREAD_BUSY` while the source or its children run. The new thread joins the source's task
  (`A2`, `A3`, …), has lineage `handoff` (with the snapshot and the digest of the briefing as sent),
  a `handoffIn` notice, and the briefing verbatim as its first turn (origin `handoff`), through the
  normal turn path, so Relay context and the project's agent config apply as for any thread.
  - `checkout:"same"` needs the lease free, transfers it to the new turn (L1 + L10 in one write), sets
    the source `handedOff` and moves its queued messages into the briefing (removed, with a note in the
    `handoffOut` notice). `checkout:"newWorktree"` restores the pinned snapshot, uncommitted edits
    included, into a new managed worktree (`GitPort.restoreWorktree`), and recovery restores from the
    snapshot too; the source stays open. Child threads can't be handed off. A reached spending limit
    holds the briefing as a queued entry (`turnId: null`).
  - Protocol: `HandoffPreview` lost `sourceSnapshotId` (start pins it; the lineage names it), gained
    `sourceBusy`, `newWorktreeAllowed` and the `progress`/`state` sections; `sourceTree` and `context`
    are nullable; the lineage's `snapshotId` is nullable; `handoff.start` returns `turnId | null`;
    `STALE_SOURCE` carries `details: {reason: "ran" | "files"}` so the UI can say which.
    protocol.md and the fixtures are updated. The engine now advertises the `handoff` capability.
  - **M3.7 stays unticked:** the UI half (the editable briefing, the target picker, the A2 link) isn't
    built.
  - Merge hot spots: `engine/leases.ts` (`applyLease` takes a list of events), `engine/ports.ts`
    (`GitPort.restoreWorktree`), `engine/git-port.ts`, `engine/worktree.ts` (`pendingBase`),
    `engine/recovery.ts`, `engine/bus.ts`, `engine/queries.ts`, `engine/testing/harness.ts` (a second
    fake registered as `claude`) and `apps/engine/src/compose.ts`.
  - Open: a check or Run change after the preview doesn't make it stale (only runs, the queue and the
    tree do); the engine doesn't run snapshot GC yet, and when it does, `handoff` snapshots named by a
    lineage belong in its keep list; a restored worktree has the source's edits unstaged, whatever the
    source had staged. A source handed off in the same checkout closes its warm provider session; one
    left open by `newWorktree` keeps it (archiving a thread doesn't close it either, which is
    pre-existing).
- **Engine loose ends after Alpha 1's engine side (branch `t3/engine-loose-ends-cleanup`):**
  - **`engine/ports.ts` split:** the definitions moved to `engine/ports/` (`basics`, `provider`, `git`,
    `calls`, `features`); `ports.ts` only re-exports them, so imports are unchanged. The feature
    ports, `FeatureHost` and `EnginePorts` refer to each other, so they share `ports/features.ts`
    (dependency-cruiser forbids cycles, type-only ones too).
  - **Spending limits for agents' launches (rest of M3.15, engine side; the box stays open for the
    UI):** `mythra_delegate`, `mythra_thread_launch`, and a `mythra_thread_send` that would start a
    run on an idle child or launched thread answer `spending_limit` naming the budget while
    `UsagePort.reachedBudgetId` reports one for an `apiKey` target (`refuseOverBudget` in
    `delegation/targets.ts`). Refused rather than held, as subagents.md §5 and F23 say: the agent
    hears it at once and can pick a subscription target. A launch checks the launching thread's
    budgets (the new thread has none yet); a send checks the target's. Subscription targets are
    never refused. Test: `apps/engine/src/mcp/mcp.test.ts` (the `/mcp` fixture takes a `usage`
    port). Not covered: a wake that starts a new paid run on the parent (`startWakeRun`) and a
    paid child approved while a budget was reached still start (subagents.md §4.3 wants the wake
    held on the Desk; that needs Deliver to act as "allow once").
  - **Keep and the index:** Keep no longer runs `git reset`. After the commit lands, only the index
    entries of the paths that commit changed are set as it has them (`update-index --index-info`,
    then `--refresh`); every other entry, including what the user staged, stays. A path the user
    had staged and the agent also changed ends up as committed. Test: `review.test.ts`, "keeps
    only the task's changes, leaving the user's uncommitted and staged work as it was".
  - **Kill-and-reopen flake: found and fixed (PLATFORM-029, new).** The restarted engine replaces
    the dead engine's `engine.json` with a rename, and on Windows that fails with `EPERM` while
    any other process has the file open; the test (every 50 ms) and the client (every reconnect)
    read it, so start-up could throw and exit with code 1. A spike with two polling readers saw
    5,489 of 5,490 renames fail. `writeEngineJson` now retries for up to 3 s. A plain backoff kept
    colliding with the readers (both wake on the OS timer tick), so each round retries for 3 ms and
    the sleeps are jittered. Test in `bootstrap.test.ts` (fails without the fix). The engine-process
    harness also keeps the engine's stderr now and prints it, with the engine's log lines, when
    start-up fails or times out.
  - **Snapshot ref GC:** every snapshot ref the engine pins is now scoped to it
    (`refs/mythra/snapshots/<hostId>.<kind>/<id>`, `ownedGitPort` in `engine/snapshot-gc.ts`),
    because a repository is shared with other engines (a dev build and the installed app have
    separate databases) and each database only knows its own snapshots. A pass a minute after
    start and every 6 h removes this engine's refs whose tree isn't the tree of a snapshot row that
    a Receipt (tree or base), a task base, a hand-off lineage, or a non-archived thread's checkout
    uses; refs younger than an hour stay (their row may not be committed yet); at most 500 per
    repository per pass (`@mythra/git` `pruneSnapshotRefs`). Other engines' refs and refs pinned
    before this change are never removed. `Engine.collectSnapshotGarbage()` runs a pass on demand.
    Test: `apps/engine/src/features/snapshot-gc.test.ts`. Known effect: an archived thread's
    turn-only snapshots can go, so after unarchiving, a turn diff whose start tree no Receipt or
    base shares fails once Git has pruned the objects (Receipts and the cumulative diff still
    work). Tests that move a `TestClock` past an hour make a pass treat fresh refs as old.
- **M7.3 NSIS drain-then-install, uninstall that keeps data, beta identity (branch
  `t3/nsis-drain-then-install-beta`):**
  - **How Morgan installs the alpha:** run
    `%LOCALAPPDATA%\mythra-dev\cargo-target\release\bundle\nsis\Mythra Code Beta_2.0.0-alpha.1_x64-setup.exe`
    (built by `pnpm desktop:build`; SmartScreen says "Unknown publisher": More info → Run anyway). It
    installs per user into `%LOCALAPPDATA%\Mythra Code Beta\` next to 1.x, with the Start menu entry
    "Mythra Code Beta"; data goes to `~/.mythra/code-beta`. To update, run a newer installer over it:
    if agents are working it asks wait / stop / cancel, drains the engine, then replaces the files.
    Uninstall from Settings → Apps; it keeps `~/.mythra/code-beta` and the voice key (the desktop
    README says how to remove them by hand).
  - **How:** `src-tauri/nsis/hooks.nsh` (Tauri `installerHooks`) runs a copy of the shell binary with
    `--installer-status` / `--installer-drain` (`src-tauri/src/installer.rs`) before files change. The
    shell is asked to quit through a named event it listens on, so it can't start a new engine after
    the old one exits (QA saw an open shell do exactly that); the engine gets `/admin/drain` and its
    verified exit is awaited with hard limits (600 s wait, 90 s stop); at a limit setup stops with
    nothing changed. Silent setup with work running refuses (exit 2). Details and the QA table:
    apps/desktop/README.md, "Setup" and "Verified on the PC for M7.3".
  - **Data roots agree:** shell `paths::data_root` maps `com.mythra.code.beta` → `~/.mythra/code-beta`
    and passes it as `MYTHRA_HOME`; the engine only falls back to `~/.mythra/code` without it; the
    setup helper uses the same function with the identifier from the hooks. Tauri's "Delete app
    data" box only clears the WebView2 profile.
  - **Open:** the engine picks its keychain service from `DEV_BUILD` (dev or beta), so a future
    production build (`com.kiwi.harness`) would share the beta's voice key; fix when the 2.0
    identity is wired. An older shell that lacks the quit event (any alpha.1 install from before
    this change) can't be closed by setup: it says to quit from the tray and stops. Not tested: the
    hung-engine path, a real version-to-version upgrade through the reinstall page, and `/UPDATE`
    (no updater until M7.2/M7.5). `pnpm --filter @mythra/desktop stage` hits pnpm 12's own `stage`
    command; the README now says `run stage`.
- **Decision 0006, sub-agent approvals go to the parent agent (branch `t3/subagent-approvals-to-parent`):**
  - **What changed:** a child's approval or question opens on the child thread with
    `routedTo = parentAgent` (lifecycle.md R9). It makes no Desk entry, notification, tray count,
    `waitingOnYou` activity or approval card (the client's `selectRequests` leaves it out too). The
    engine routes it on the global lane (`child_requests`, migration v4; `parent_wakes.request_ids`)
    through the wake machinery: steered into the running parent, or a new run when it's idle, or listed
    in `TaskView.pending.requests`. The parent answers with the new tool `mythra_request_answer`
    (always loaded), which claims through `request.answer` as `agent:<parent>` with only the `answer`
    scope (R10). Fail closed (R11): the engine denies it when the parent's turn ends without answering,
    its run fails or is stopped, it's archived or held, a wake would be held, or 10 minutes pass.
    `paidLaunch` now defaults to `notify`; `confirm` stays as a per-project opt-in (it was cheap to
    keep: the launch request, "Approve all from this run" and C2 are unchanged under it).
  - **Restart:** a routed request is never re-delivered. The child's provider session died with the
    engine, so the request already expired (I-R3); recovery closes its route as `expired` before any
    wake is planned.
  - **Ceiling** (subagents.md §5.2, `delegation/access.ts`): deny is always allowed; a read-only
    parent can only deny; a child Morgan raised above the parent can only be denied by it;
    `outsideCheckout` needs full access; `allow_for_task` needs at least auto-edits, so an Ask-first
    parent allows one request at a time. An option of unknown meaning counts as `allow_for_task`.
  - **Open:** the answer deadline is an in-memory timer (a restart closes the routes anyway). A
    `confirm` project still sees paid launches on the Desk, as an opt-in. The web UI has no child-request
    UI of its own yet: the child's transcript shows notices for who answered (the M3.12 roster badge
    is still to come). The fake provider doesn't skip approvals in full mode, so the full-access test
    checks the inherited access, not a provider's silence.
- **M3.22 and M3.23, engine, protocol and shell halves (decision 0007, branch
  `t3/thread-title-generation-close-setting`):**
  - **Settings live in the engine's `Settings`** (`titles`, `window.onClose`), changed with
    `settings.update` and read from the `settings` topic, both optional so older stored settings still
    parse (absent = titles on, quit on close). The close setting is there rather than in a shell file
    because the shell already holds a `settings` subscription (`watch.rs`, for notifications and the
    editor), the UI already writes settings through `settings.update`, and one store means one value
    on every client. Until the first settings snapshot arrives the shell uses the default, `quit`.
  - **Titles:** `Thread.titleSource` (`placeholder` / `firstMessage` / `generated` / `user`) is the
    rename guard; revisions move on every turn, so they can't be. Core sets it at `thread.create`
    (an explicit title is `user`), at the first `turn.send` of a thread made without a message, and to
    `user` on any `thread.update` with a title. The engine's `TitleWriter` (features/titles.ts)
    follows a new `titles` feature port's `turnChanged` hook: on a top-level thread's first turn once
    it's `accepted`, it makes one read-only, tool-less call shaped like the Find run command's, with a
    30 s limit, and writes through `FeatureHost.thread` only while `titleSource` is still
    `firstMessage` and the title unchanged. The automatic model is the provider's cheapest priced
    model (pricing table), else its default, else the thread's own. `titles.models` lists who can
    write titles. Usage goes to `usage_records` with the thread's id.
  - **Closing the window:** `tray::window_close_requested` hides to the tray for `tray`; for `quit` it
    reads `/admin/status`, asks once ("Stop them and quit" / "Cancel") while work runs, drains (stop,
    or wait when idle) and exits. Interrupted-on-next-launch already held: `lifecycle.test.ts`
    ("drain(stop) interrupts the running turn") and recovery (§10.4).
  - **Open:** the settings screen (both items' UI). A title call isn't counted in `/admin/status`, so
    quitting doesn't wait for one (the engine's close ends it). A provider without a read-only mode
    can't write titles; both shipped adapters have one.
- **M3.24 engine half and one-level sub-agents (decision 0008, same branch):**
  - **Guidance:** `Settings.subagentGuidance` (≤ 2,000 characters, `""` by default, optional on the wire),
    written with `settings.update` and read from the `settings` topic. `runner.ts` reads it before each
    turn and, when the session's depth is below the maximum, appends a "Sub-agent guidance" block
    (`delegation/guidance.ts`, trimmed under 3,800 bytes for Codex's 4,000-byte block) after Relay's
    context and the `/mcp` block. It's part of the session reuse key, so a change reaches the next run
    and never a running turn. `sessionProfile` now runs for every session open, not only when the
    `/mcp` port is wired.
  - **Depth:** the default `maxDepth` is 1 in `DEFAULT_LIMITS` and project-config's built-in defaults;
    the Autonomous preset no longer raises it to 2. A child gets no `delegate` scope, no delegation
    tools and no guidance; `mcp.test.ts` proves it on the default limits.
  - **Open:** a project config can still set `subagents.maxDepth` up to 5 (the schema allows it); decision
    0008 says the one-level limit "is enforced, not only an instruction", so if that means a hard cap,
    the schema's maximum should drop to 1. The settings text box is M3.24's UI half.
- **M3.21 visuals and images, engine side (branch `t3/engine-visuals-and-images`; M3.21 stays open
  for the UI half):**
  - **Built:** `visual` and `image` items (protocol.md §5.5a; additive, so `PROTOCOL_VERSION` stays
    1) with `VISUAL_LIMITS` and `ChartSpec` in `@mythra/protocol`; the `visuals` engine capability;
    `blob.read` served by core (only referenced blobs; MIME from `blob_refs.mime`). Migration v5
    rebuilds `items` for the new type CHECK and adds `blob_refs.mime`. Blobs live in
    `<dataDir>/blobs`, referenced by their item in the same transaction; blob GC now runs (5 min
    after start, then every 6 h). `mythra_show` on `/mcp`, always loaded at every depth, plus two
    instruction lines. Provider images: a new `image` normalized event; Claude tool-result image
    blocks (CLAUDE-071) and Codex `imageView`/`imageGeneration` (CODEX-052) map to it; the
    pipeline stores them, refuses paths outside the checkout, and adds one notice per turn for
    skipped images. `@mythra/client` has `readBlob`/`readBlobText`. `apps/web/src/visuals/` has the
    unstyled frame builder (`buildVisualFrame`, `readFrameMessage`), the chart-spec-to-Chart.js
    mapping, the lazy loader for the pinned mermaid 12.4.1 and chart.js 4.6.2 UMD builds, and the
    fenced-block finder (`splitFencedVisuals`).
  - **For the UI half:** render items through `buildVisualFrame` and size frames from
    `readFrameMessage`; images as `<img>` from a `blob:` URL of `readBlob`'s bytes, never opened as
    a document (an SVG blob URL would run script). The desktop and web CSP must keep `frame-src`
    without http(s) (`'self'` plus `about:` is enough for srcdoc), or a frame could navigate itself
    to the network. Checked in headless Chrome: Mermaid and Chart.js render under the frame CSP;
    `fetch`, remote images, `parent.document` and storage are blocked.
  - **Open:** CLAUDE-071 and CODEX-052 are `unverified` until recorded turns (Claude reading a PNG,
    Codex `view_image` and image generation); their tests use synthetic frames in the recorded and
    generated shapes. A sub-agent's (native child's) images stay out of the root timeline. Codex
    `savedPath`/`fileId`-only generations show nothing. mermaid.min.js is 5.7 MB and is inlined per
    Mermaid frame; a shared offscreen renderer frame would be lighter if many diagrams show at
    once. WebRTC isn't covered by CSP, so a script in a frame could still reach a STUN server; the
    frame only holds what the agent itself wrote. Migration v5 may collide in number with another
    branch's migration; renumber at merge.
- **M0.13 design system and tokens (branch `t3/design-system-tokens-m0-13`):**
  - **What landed:** `docs/design/system/` writes down the approved round 3.1 direction: tokens,
    motion (every open and close, reduced motion, the 60 fps budget), layout (frame, widths, the
    520 px rule, under 800 px), primitives with states and keys, screen notes, one keyboard table, and
    the 26 rules as a checklist. It uses "Inbox" and drops machine grouping (decision 0008). Round
    3.2's logos, visuals, Settings and Inbox details are marked placeholders.
  - **Token code:** `apps/web/src/styles/tokens.css` is the one source of values, wired from
    `main.tsx` through `styles/index.css`. Every colour is `light-dark()`, so System mode is pure CSS
    (no first-paint flash) and a `data-scope` subtree previews the other mode. Probed in Chrome: it
    resolves to exactly the prototype's colours in 12 mode/theme/accent/scope cases, before and after
    the production build's Lightning CSS pass (which polyfills `light-dark()`). Tailwind's theme is
    replaced by the tokens (`tailwind-theme.css`); components use CSS modules. `src/theme/` has typed
    readers (`timing()`, `readToken()`) and `applyAppearance()`, the hook M3.20 calls. Cascadia Mono
    and Code (OFL, variable woff2, about 210 KB each) are bundled; the UI font stays the system's.
  - **Outside the item's files:** `biome.json` gained `css.parser.tailwindDirectives` (Biome can't
    parse `@theme` without it). `style.css` is now the M1.8 placeholder on tokens; M2.7 deletes it.
  - **Open:** toasts are specified but not in the prototype, so review them in the real app. The
    legacy animated logo reads only the OS reduced-motion setting and sizes itself; M2.7 should drive
    it from `data-motion` and `--mark-new`. Vitest returns `.css?raw` empty in this config, so there
    is no test tying `TOKENS` to the CSS.
- **Kill-and-reopen flake on main (9a2d845): a measurement artefact, fixed in the helper (branch
  `t3/fix-flaky-kill-reopen-test`).**
  - **Cause:** `descendants()` in `apps/engine/src/testing/engine-process.ts` walked the process
    table by parent PID only. Windows keeps a dead parent's PID in `ParentProcessId` and hands that
    PID out again, so when the engine was started on a recycled PID, older processes whose own
    parent had once held it were recorded as the engine's tree. They never belonged to it, so they
    were still alive 10 s after the kill. On this PC 17 of 412 processes had such a stale parent
    PID at the time (explorer.exe's subtree, LM Studio, OneDrive, agents' node.exe, grep and tail
    from other sessions); feeding each dead parent PID to the old walk recorded between 1 and 106
    unrelated processes. It also happened on its own during the load runs below: one of the
    engine's children got PID 1968, the long-dead parent of the session's `csrss.exe`,
    `winlogon.exe`, `fontdrvhost.exe` and `dwm.exe`, and the old walk would have recorded all four
    as the engine's tree.
  - **Fix:** a child counts only when it was created after its parent (PLATFORM-002, extended).
    Creation times are compared as FILETIME ticks. Every recorded process now carries its command
    line, and the kill test's failure message lists survivors as `pid (parent) name: command line`.
    `testing/engine-process.test.ts` covers the recycled-PID case with a synthetic table.
  - **No real escape seen:** with the new diagnostics, 30 runs alone and 20 under load (32 CPU
    stress workers and full-suite runs at the same time, the kill test passing inside each suite
    run too) passed, every recorded tree was the
    expected 11 processes (engine conhost, three mythra-spawn with their conhosts, two fake
    providers, the Run's cmd.exe and node.exe), and every tree member was gone after the kill.
- **M2.9 composer (branch `t3/build-composer-ui-m2-9`):**
  - **What landed:** `apps/web/src/composer/` (the thread composer, the new-thread composer, the
    queue row, image thumbnails, model/effort and access pickers, `ProviderLogo`) and
    `apps/web/src/ui/Picker/` (the menu primitive: anchored, flips upward, ↑/↓/Home/End/letter keys,
    an inline segmented row with ←/→, Esc/Tab return focus, a 120 ms exit fade). Wired into
    `Thread.tsx` (replaces the M1.8 draft editor) and `NewThread.tsx` (replaces the create form; the
    first message goes in `thread.create`'s `message`).
  - **Sending rules:** one `Gate` covers Enter, Ctrl+Enter and Send now, so a gesture sends at most one
    command, once; a draft that just went out can't go again until the field is edited. The field
    clears at once, and the engine draft is cleared only after the engine accepted the send; on a
    refusal the text comes back (ahead of anything typed since). Ctrl+Enter with text steers only a
    turn the engine reports `running` on a provider with `capabilities.steer`; otherwise it queues and
    says why. Empty Ctrl+Enter answers the first open request with its single `allow` option at the
    shown revision (`allowOnceAnswer` in `data/requests.ts`); key repeat is ignored. Stop and Ctrl+.
    call `turn.stop`; "Stopping" comes from the turn's state.
  - **Queue row:** pending entries' Send now is `queue.remove` then `turn.steer` (two commands, each
    once; a failed steer puts the text back in the draft). Held entries' Send now is
    `queue.release(rebind)`. × is `queue.remove`. All with the entry's `expectRev`.
  - **Drafts:** `data/draft.ts` now keeps edits made while the engine is away and saves them when it's
    back, carries attachments, and prefers the local edit's attachments over the echoed draft's.
  - **Logos (round 3.2):** the official SVGs are copied untouched to `composer/logos/`;
    `marks.generated.ts` holds their paths verbatim. Claude in Clay (`--logo-claude`, added to
    `tokens.css`), Codex in the text ink. `biome.json` now skips `*.svg` so the official files are
    never reformatted.
  - **Verified live** against the composed engine with the fake provider (both slots, images on):
    new thread → send, steer into a running turn, queue while running, Send now (steer), Ctrl+.
    → interrupted → the queued message held (Q6) → Send now released it into a new turn, model and
    effort and access changes, image attach (fails, see below), engine away and back.
  - **Open:** (1) the engine has no `blob.put` handler, so attaching answers "blob.put is not
    available in this engine build yet"; drafts and turns also don't add `blob_refs`, so blob GC and
    `blob.read` won't keep or serve draft images. (2) There is no atomic "send this queued message
    now": Send now is remove-then-steer. A `queue.steer` command would close the gap. (3)
    `ProviderInfo` has no display name; `ProviderLogo.tsx` maps `provider.id` to its name and mark (the
    one place that does). (4) The sub-agent access picker ("Asks <parent>", Same as / Read only) is
    built but not exercised live (needs a delegated child). (5) Private stand-ins until M2.7: the
    tooltip (`Tip`) and icons in `composer/`. Dictation is inert until M3.10.
- **M2.7 app frame (branch `t3/app-frame-routing-sidebar`):**
  - **What landed:** `apps/web/src/frame/` is the frame from layout.md: sidebar, toolbar, the main
    column, the Agents panel (Ctrl+Shift+A, its state saved, empty until M3.12), and the per-thread
    Run drawer (Ctrl+J and ``Ctrl+` ``, empty until M2.13 and M3.13). Panels slide with transforms, and
    what they uncover moves with FLIP. `frame/layout.ts` is the 520 px rule as one pure function:
    the sidebar steps aside, and its toggle peeks it; the Agents panel overlays under 800 px.
    Routing is TanStack Router on hash history (`routes/router.tsx`):
    - `/new`, the thread, and the sub-agent view (`/agents/$agentId`, pushed over a thread that
      stays mounted, so its scroll is kept);
    - `/inbox` (round 3.2's empty state) and `/usage`;
    - Settings as a `?settings=` layer with round 3.2's six sections, mostly placeholders. Appearance
      has a working Mode switch.

    The sidebar shows real projects and threads, a state glyph and an age for each, a "Projects"
    header, no machine grouping, and the Inbox count from the Desk. `src/ui/` holds the shared
    primitives: Button, IconButton, Menu, Tooltip, Dialog, Tabs, ListRow, Badge, StateGlyph, Toast,
    and fields.
  - **Theme:** `theme/persist.ts` saves the appearance, and `public/appearance-boot.js` (a file,
    because the CSP allows no inline script) sets the saved mode before the first paint. The
    animated logo follows `data-motion` and `--mark-new`. `style.css` and the old App routes are
    gone. A connection banner covers "engine away" (primitives.md).
  - **Outside the item's files:** `biome.json` gained `css.parser.cssModules`. `NewThread.tsx` was
    restyled only, until M2.9.
  - **Open:**
    - The window still uses native decorations. `[data-caption="app"]` reserves the caption zone
      once custom caption buttons land.
    - The sidebar list isn't virtualized.
    - The Agents count only counts child tasks of threads this window subscribes to.
    - `ThreadPage.module.css` holds a temporary shim that styles the legacy `Thread.tsx` until
      M2.8 and M2.9 replace it.
    - "Clone a repository" and the glow on the row you came from (M3.12) aren't built.
    - Toasts sit bottom-right of the main area, over the Agents panel when it's docked.
- **M2.8 timeline (branch `t3/m2-8-virtualized-timeline`):**
  - **What landed:** `apps/web/src/timeline/` replaces `Transcript.tsx` in `Thread.tsx`. It is
    virtualized with TanStack Virtual (`anchorTo: "end"`, measured rows), and stick-to-bottom is a
    pure reducer (`stick.ts`, with tests) that only wheel, keys or a scrollbar drag can unstick.
    "Jump to latest" brings it back. Rows cover user messages, streaming markdown (its own small
    parser, code through `ui/CodeBlock`), the one-line run that opens into the work log, command
    output (ANSI, the last 1,000 lines, clickable links), notices, ended turns exactly as the engine
    reports them, the agent record (no sub-agent approval cards, decision 0006), and the live line.
    `Requests.tsx` keeps its logic and is restyled on tokens.
  - **Visuals and images (round 3.2):** each has a frame with a head (icon, title, kind and one
    fact, Source and Full size; Copy and Save for images) and a caption. Pages size from their own
    `size` message, with "Show all" past 640 px, and keep a loading skeleton until it arrives. A
    page whose script the CSP blocked shows the blocked state, with View source and "Ask the agent
    to draw it without <host>" (sends `turn.send`). For this, `visuals/frame.ts` gained a
    `securitypolicyviolation` reporter and a `blocked` frame message. The full-size view grows out
    of the frame and shrinks back into it, steps with ← → through every visual in the thread
    (fenced ones included), and has Preview and Source. Mermaid renders in one shared hidden frame,
    so the 5.7 MB library loads once.
  - **Shared link detector:** `detectTextLinks` is in `packages/client` (protocol §5.8), so M3.13
    can reuse it.
  - **Measured:** a 10,000-item thread (FakeEngine in the browser, all pages loaded) scrolled end to
    end in headless Chrome: 2,327 frames, p50 4.2 ms, p99 4.4 ms, one frame over 33 ms (an SVG frame
    being built), at most 22 rows in the DOM.
  - **Shots:** `%LOCALAPPDATA%\mythra-dev\shots\m2.8\`.
  - **Open:**
    - The engine drops agent command output (`pipeline.ts` ignores `tool.updated` output and sets no
      `outputId`), so command rows from real providers don't expand yet. The UI handles `outputId`
      when present.
    - The private stand-ins M2.7 should swap: `timeline/icons.tsx` (Icon, Spinner), the native
      `<dialog>` in `visuals/Viewer.tsx`, and the button styles in the CSS modules.
    - The full-size view covers the window's caption buttons, because the modal's top layer sits
      over them.
    - Opening and closing the work log has no FLIP motion yet. Shiki isn't wired (code is plain).
      `openThread` uses the hash route until M2.7 passes its opener. Thread.tsx still shows its own
      deliveryUnknown banner beside the timeline's record.
    - `fake-engine.ts` runs with `dev: false`, so Vite on :5173 can't use it. This check used a
      temporary copy, now deleted.
- **Composer engine gaps: images, `queue.steer`, provider names (branch
  `t3/composer-engine-gaps-images-steer`; M2.9 and M3.21 follow-up, no PLAN box):**
  - **Images end to end:** `blob.put` (core `handlers/blobs.ts`, `visuals/attachments.ts`) checks
    the bytes (PNG, JPEG, GIF, WebP; never SVG; `INVALID_PARAMS`), caps them at
    `ATTACHMENT_LIMITS.imageBytes` (6 MiB, `TOO_LARGE`) and stores them in M3.21's content-addressed
    store, so the same bytes are one file and a retry returns the same blob; `mime` comes from the
    bytes. `draft.set`, `turn.send`, `turn.steer`, `queue.edit` and `thread.create` re-read each
    attachment's type and size from the file (at most 10 per message) and refuse a provider without
    `capabilities.images` (`CAPABILITY_UNSUPPORTED`). A draft (owner `draft`), a queue entry
    (`queueEntry`) and a turn (`turn`) hold their images in `blob_refs`, so GC keeps them and
    `blob.read` serves a draft's thumbnails after a reload. The user item is followed by one `image`
    item per attachment (new `ImageSource` `attachment`, same blob, outside the per-turn visual
    budget). The runner reads the bytes before `writeBegin` (a missing file fails as never sent) and
    passes them as `TurnSend.images`. Claude: base64 image blocks before the text (CLAUDE-064, now
    active; `provider-claude/src/content.ts`); Codex: `data:` URL `image` inputs, and models whose
    `inputModalities` lack "image" report `images: false` and refuse before writing (CODEX-053,
    new). Fixtures: the Claude fake CLI's `images` scenario echoes the blocks it read off stdin
    through the real SDK; the Codex fake app-server logs `turn/start`.
  - **`queue.steer`:** one claim-once command (lifecycle.md Q13–Q17). With a running turn on a
    provider that steers, the entry goes `dispatching` with `steer.turnId` in the command's
    transaction (nothing else can edit, remove or dispatch it), the steer goes out once after
    commit, and a later step records the outcome: taken → `dispatched` and the user item joins that
    turn; provably not taken → `pending` again with a notice; never confirmed → `held`
    (`deliveryUnknown`, new hold reason). Recovery holds a steering entry the same way. The entry
    joins the turn only with the binding it was queued with (I-Q1). Idle thread: it dispatches now,
    revalidated (Q4–Q7), accepting how earlier turns ended as release does. Steer outcomes are now
    three-way (`engine/steer.ts`): a new `ProviderError("deliveryUnknown")` marks a steer that was
    written but never answered; Claude's ack timeout and an unanswered steer at the turn's end now
    raise it instead of "not running". `turn.steer`'s notice says which happened. The composer's
    Send now calls `queue.steer`.
  - **Provider names:** `ProviderAdapter.displayName` and `logo` reach `ProviderInfo.displayName`
    and `logo` (optional on the wire). `ProviderLogo.tsx` draws the mark for `logo` and names the
    provider from `displayName`; it no longer reads `id`. The fake provider is "Fake provider" with
    no logo (a neutral tile).
  - **Open:** neither image path is recorded live yet (CLAUDE-064 and CODEX-053 rest on the fake
    CLI and the generated 0.177.1 schema). A Claude steer acknowledged as `queued` and then dropped
    by Stop still counts as taken (CLAUDE-011 says to requeue it; not done). Send now on a thread
    whose head entry is held still steers or dispatches the chosen entry past it. The engine keeps
    no image dimensions for attachments (the items have none). The fake adapter doesn't refuse
    images itself when `caps.images` is off (the engine does). `Composer.test.tsx`'s provider
    fixture has no `displayName`, so a group label there would read "claude".
- **M3.14 / M3.15 UI: Usage page and spending limits (branch `t3/usage-panel-spending-limits-ui`):**
  - **What landed:** `apps/web/src/usage/`, mounted at `/usage` from `routes/pages.tsx`, and the
    sidebar footer's "$x today" (`SpendToday`, the same `useSpendToday` number as the page's Today
    headline; `useUsageToday` left `data/frame.ts`). The page: API-key spend for the range (Today,
    7 days, 30 days, this month), the closest budget under it, subscription plans with exactly what
    the provider reports ("isn't reported" when nothing is), spend per local day as a single-series
    bar chart (today in ink, a dashed daily-limit line, values as text or tooltip and accessible
    name), Spending limits (daily, monthly, existing thread budgets: set, change, raise, turn off;
    80% warning and the paused state in the accent with a dot and words; held runs from the Desk's
    `spendingLimit` entries with Allow once / Resume through `limits.allowOnce`), and a breakdown by
    model, provider, project or thread where plan rows say "in plan" and unpriced ones "unknown".
  - **Rules kept:** a subscription's "equivalent" price never counts as spend (`spentUsd`); limits
    are offered only when a provider bills an API key; `limits.set` gets the whole budget list
    back (it deletes what it isn't sent), and nothing is sent while a budget has a scope this build
    doesn't know. Tests: `usage/math.test.ts` (half-cent rounding, sum-before-round, `1000K`, day
    lists across month and year ends, the 80% percent floor, the budget list).
  - **Verified** on a seeded FakeEngine (Claude Max plan with 5-hour and weekly windows, Codex on an
    API key, three projects, a daily $20 limit at 85%, and a reached $15 limit holding one run):
    shots in `%LOCALAPPDATA%\mythra-dev\shots\usage\`. Raise limit → the held run offers Resume.
  - **M3.14 stays open:** the engine never reports provider limits (`usage.ts` topic: `limits: []`),
    so plans always read "isn't reported" until provider detection feeds them.
  - **Open:** (1) Budgets have no provider or account (protocol `BudgetInput` is daily, monthly or
    thread across every API key); per-account budgets need a protocol field and Morgan's sign-off.
    (2) The engine doesn't announce the `spendingLimits` capability (`compose.ts` maps the usage
    port to `usage` only); the page treats `usage` as enough. (3) No way to create a thread budget
    from the UI yet. (4) Thread titles in the breakdown come from one `threads.list` page of 200.
- **Settings screens: M3.20, and the UI halves of M3.22, M3.23 and M3.24 (branch
  `t3/settings-screens-ui`):**
  - **What landed:** `apps/web/src/settings/`, mounted by `routes/SettingsSections.tsx`. General
    (When I close the window → `window.onClose`; Name new threads for me and Written by →
    `titles`, models from `titles.models` with the real logos and the example row; Notifications →
    `notifications.enabled`, which the shell already reads). Appearance (mode, theme cards, accent
    swatches, interface and code font, conversation text size, density, motion, and a two-mode
    preview, all through `setAppearance()` → `applyAppearance()`). Providers (each provider's logo,
    sign-in state, account label and version from the `providers` topic, with Check again →
    `providers.refresh`; the dictation key). Sub-agents (the guidance box, empty by default, the
    example placeholder, "What you say in a chat overrides this", a 2,000-character counter, the
    models you can name). Agent Relay (the `relay` topic: set up or not, last sync, library folder,
    skills, what each agent gets; Sync now → `relay.syncNow`). Keyboard (keyboard.md, read-only).
  - **Writes:** every settings write is one `settings.update` per gesture with the settings revision
    the client holds, never retried. A control shows the value it asked for only while the write is
    in flight, then the engine's; a refusal says why under the control. The guidance saves on blur
    and after an 800 ms pause in typing (`settings/guidance.ts`, a pure reducer): an engine update
    never replaces unsaved text, a failed save keeps the text and waits for a new edit or Try again,
    and text over the limit is never sent.
  - **Dictation key:** typed into an uncontrolled password field (never React state, so never
    mirrored into a `value` attribute), sent once with `voice.setKey`, then the field is emptied.
    After that the screen shows only "Saved · OpenAI" (from `voice.status`), Replace and Remove
    (`voice.clearKey`, asked once). A refusal's message has the key cut out if the engine echoes it.
  - **Tests:** `settings/Settings.test.tsx`: the key is never on the page after saving or in a
    refusal; a failed guidance save keeps the text and isn't resent on its own, and Try again sends
    it with the revision; past the limit nothing is sent; an engine update doesn't replace typing.
  - **Verified** in the real web app against the composed engine with the fake provider in both
    slots (a temporary `dev: true` copy of `testing/fake-engine.ts` with model lists and a read-only
    mode, deleted afterwards) and a seeded Agent Relay setup. Screenshots of every section, light
    and dark at 1280 × 800, are in `%LOCALAPPDATA%\mythra-dev\shots\settings\`.
  - **Outside the item's files:** `routes/SettingsLayer.module.css`: the layer's rise animation
    now fills `backwards` instead of `both`. With `both`, the finished animation left a transform on
    the layer, which made it the containing block of every `position: fixed` menu inside, so
    Settings' pickers opened a sidebar-width to the right (off screen).
  - **Decisions:** no "Start when you sign in" (not in the plan). Provider rows offer Check again
    instead of round 3.2's Manage, which had nothing to open. Sub-agents shows Access as a fact and
    leaves out "At most at once" (that limit is per project, in project config). The title picker
    marks the engine's suggested model "cheapest", which is how the engine picks it. Voice
    language, read-aloud and the update channel (round 3.2's Voice and Updates groups) aren't
    engine settings, so they aren't shown.
  - **Open:**
    - The quit dialog stays native (`tray.rs`, PLATFORM-022): the shell decides before the web view
      is involved, and there's no event to hand it to the web view. A web dialog matching
      `o-quit-dialog` (threads and sub-agent counts) needs a shell event and a reply command first.
    - Provider API keys ("Claude API key", "Codex API key") and the weekly spending limit in round
      3.2's Providers shot have no engine support: there's no command to store a provider key, and
      budgets are `daily`, `monthly` or `thread`, not weekly. Spending limits are left to the Usage
      screen.
    - Signing in or out of a provider happens in the provider's own app; the row says so.
    - `routes/SettingsLayer.module.css` still holds the M2.7 placeholder classes (`setTitle`,
      `rows`, `later` and so on), now unused; the frame's owner can drop them.
- **M2.11 Inbox and Receipt (branch `t3/inbox-and-receipt-ui`):**
  - **What landed:** `apps/web/src/inbox/` is the Inbox page (the Desk; decision 0008). It shows
    Needs you, Failed checks and Ready to review, then Running and Follow-ups waiting as folds.
    Sub-agent entries never show (decision 0006).
    - **Keys:** J/K move. Enter opens the entry's surface: the Receipt for failed or ready entries,
      the thread otherwise. Ctrl+Enter allows the selected approval once; Ctrl+Backspace denies it.
      Opening accepts nothing.
    - **The selected request expands in place** as a card: the command and cwd, the paths or the
      question, Allow once / Allow for this thread / Deny, and Open thread. Questions are answered
      in the thread.
    - **Selection:** when an entry leaves (answered, kept, discarded), the selection moves to the
      next surviving entry (`nextSelection`, tested). Leaving rows animate out, then the rest FLIP.
      The empty state is round 3.2's `k-inbox-empty`.
  - **Receipt:** `apps/web/src/receipt/` is the route
    `/projects/$projectId/threads/$threadId/receipt` (`?from=inbox` returns to the Inbox after an
    action). It shows:
    - the outcome line;
    - Checks, with the engine's state, exit code, time and an Output toggle;
    - risk flags with their paths;
    - the agent's report;
    - Changes: the file list with a basic full diff per file;
    - a sticky action bar. **Keep** opens a commit-message dialog. It goes committing → kept (with
      the short commit) or failed (with the engine's reason, and can be retried). It is blocked,
      with the reason shown, while the agent works, while checks run, or when a newer Receipt
      exists. **Mark reviewed** and **Discard** (confirmed) are there too.

    Each action sends one command with `expectRev` and is never retried. `keepState` is a pure
    function, tested.
  - **For M2.8:** use `receiptPath(projectId, threadId)` from `receipt/path.ts` for "Review
    changes".
  - **Outside the item's files:**
    - `ui/Icon.tsx` gained `arrow-right`, `flag` and `file`.
    - `routes/router.tsx` wires `/inbox` and the Receipt route.
    - `routes/pages.tsx` dropped the placeholder Inbox. `pages.module.css` still holds its classes,
      left for whoever next edits that file.
  - **Open:**
    - **Hand off isn't wired:** M3.7 isn't done.
    - **The engine refuses `diff.file` with the `receipt` scope** ("receipt diffs come with
      receipts"), so the diff reads `snapshots` from `baseSnapshotId` to `snapshotId`.
    - **Check output** shows the first 64 KiB only.
    - **Duplicate request card:** the inline request card in `inbox/RequestCard.tsx` should merge
      with M2.8's timeline card once that lands.
    - **The agent name in Inbox rows** is the model's label ("Fake model" in fakes), because
      threads have no agent name of their own.
    - **The toolbar crumb** shows no project on the Receipt route (frame code).
    - **The first Keep in a fresh worktree** took over 2.5 s on this PC. The dialog says
      Committing until the reply arrives.
  - **Screenshots:** `%LOCALAPPDATA%\mythra-dev\shots\m2.11\`, light and dark at 1280×800, from a
    seeded fake engine. Port 5173 was taken by another agent's Vite, so the shots used a dev-mode
    engine and Vite on 5174, with the browser routing the 5173 origin to it.
- **M3.16-M3.18 UI: project setup, instructions manager, agent config (branch
  `t3/project-setup-instructions-agent-config-ui`):**
  - **What landed:** `apps/web/src/project/`. The project's "More" menu in the sidebar opens a
    Project settings layer (`?projectSettings=<id>&section=`), with Instructions, Agents, Checks & Run,
    Skills and General. "Add project" and "Set up again" open the setup layer (`?setup=new|<id>&step=`):
    Folder, Instructions, Agents, Checks & Run and Skills, every step skippable. `AddProject.tsx` now
    only opens it. `Frame.tsx` mounts `ProjectLayers` and makes the main column inert while it's open.
  - **Instructions (M3.17, ticked):** every layer the engine reports, in reading order: global files
    (read only, Agent Relay), files above the project, the project's AGENTS.md and CLAUDE.md, and
    nested ones. Each file lists which providers load it. Project files are edited against their
    revision: a stale save writes nothing, keeps the draft, and offers "Load the file's version" or
    "Save mine over it" (re-read, then write). The sync switch links CLAUDE.md to AGENTS.md; turning
    it off writes AGENTS.md's text into CLAUDE.md, so Claude keeps reading the same rules. Diverged
    files offer Use AGENTS.md, Use CLAUDE.md or Keep both.
  - **Agents (M3.18, ticked):** a scope switch (the project file, or "Only me" for the personal layer),
    presets (built-ins and the user's own, save and remove), role models with provider logos, access,
    sub-agent limits and follow-up policy. Choosing a preset keeps your overrides and says how many win;
    "Use the preset's values" clears them. Depth is a switch between 0 and 1 (decision 0008); a file that
    asks for more shows a note. Paid launches offer only "Launch and show the cost" (decision 0006, and
    the engine refuses `confirm`); a file set to `confirm` gets a link back to notify. Skills can be
    turned off per project (`skills.disabled`).
  - **Setup (M3.16, stays open):** it only adopts a folder that exists, typed as a path. Creating a new
    folder or repo needs an engine method (there's none) and the shell needs a folder picker. The rest
    of the flow works: starter AGENTS.md from what the engine found (or a copy from another project),
    preset and models, Find run command, check suggestions, trust, skills.
  - **Trust:** the engine runs Run, checks and worktree setup only in trusted projects. Checks & Run
    asks for trust while the project isn't trusted, and General keeps the switch.
  - **Verified** in Chromium against FakeEngine with two sample folders; screenshots in
    `%LOCALAPPDATA%\mythra-dev\shots\project\`.
  - **Open:**
    - `SettingsLayer.module.css` animates `transform` with fill-mode `both`, so the finished layer
      stays the containing block for `position: fixed` menus and pickers open off-screen. The project
      layer uses `backwards`; Settings needs the same one-word fix.
    - There's no push for agent-config or instruction changes; the layer re-reads after each write and
      when it opens, so an edit made elsewhere shows after reopening.
    - The setup flow's Find run command and the model pickers need a ready provider.
    - The protocol still allows `subagents.maxDepth` up to 5 (see M3.24's note); the UI never writes
      more than 1.
- **M3.10 voice input, UI half (branch `t3/composer-voice-input-ui`; the box stays open until the
  Settings › Providers key entry merges, then tick it):**
  - **What landed:** `apps/web/src/composer/voice/`: `recorder.ts` (MediaRecorder, Opus at 32 kbps
    in 1 s chunks, stops at 5 minutes or near the 6 MiB cap, an AnalyserNode for the level),
    `useVoice.ts` (the states unavailable / setup / idle / starting / recording / transcribing),
    `VoiceControl.tsx` (the strip: red dot, elapsed time, a five-bar meter written to one CSS
    variable about 20 times a second, ×; the mic button), `messages.ts` (every error in words) and
    `text.ts` (insert at the cursor, the hold key). Both composers use it; the box gets a red edge
    while the microphone is on.
  - **Gestures:** the mic button and Ctrl+Space work alike: hold to talk and let go to transcribe,
    or tap (under 350 ms) to start and tap again to finish. Let go while the microphone is still
    opening (a permission prompt), it keeps recording until the next press. Esc cancels and drops
    the audio, or drops a transcript that's still coming (the upstream call still completes).
    The key comes from `settings.voice.pushToTalkKey` (default Ctrl+Space); the shortcut only acts
    for a composer that isn't under `[inert]` or a modal dialog. keyboard.md says all this.
  - **Key and errors:** the web reads only `voice.status`'s `configured` and `provider`
    (`pickStatus` drops anything else) and asks again on connect, on a settings change, on window
    focus, and before explaining a missing key. No key: the mic says "Set up dictation" and a press
    shows "Dictation uses your own OpenAI or OpenRouter key. Add one in Settings › Providers" with
    a link that opens `?settings=providers`. Mic denied, no device, busy, too long, timeout (75 s
    client wait over the engine's 60 s), lost connection and provider errors each have a plain
    note; the draft is never touched on a failure.
  - **Shell:** `main.rs` allows `PermissionKind::Microphone` for the app's own page only
    (`tauri.localhost`, `tauri://localhost`, or the dev server in a debug build); everything else
    gets WebView2's default. Checked in the real dev shell over CDP: `getUserMedia` resolved at once
    with no prompt, and `audio/webm;codecs=opus` is supported.
  - **Verified** in headless Chrome with a fake microphone against the composed engine (fake
    provider, a memory key and a local fake upstream, no paid calls): hold, record, let go,
    "Transcribing…", text inserted at the cursor; no key; mic denied. Shots:
    `%LOCALAPPDATA%\mythra-dev\shots\m3.10\`.
  - **Also:** `@mythra/client/test-support`'s fake hello now lists the `voice` capability.
  - **Open:** (1) The legacy `ThreadPage.module.css` shim (`.column :global(button)`) still draws
    borders on every composer button and on the Settings link, and shrinks them to 24 px. (2) A
    reconnect while `voice.transcribe` is in flight makes the client re-send it. The engine's
    receipt check only catches a re-send that arrives after the first one finished, so an overlap
    can bill the provider twice (fixed by the in-flight join, below). (3) On some Windows IMEs Ctrl+Space switches input mode; the
    setting lets the user pick another key once Settings › Keyboard exposes it. (4) The new-thread
    composer drops a recording when the project changes, like a thread change.
- **UI dev harness, and agent command output (branch `t3/ui-dev-harness-command-output`, no plan
  box):**
  - **Every UI agent: run the UI with `pnpm dev:ui`.** Don't copy `fake-engine.ts` or write seed
    scripts. It makes a throwaway run folder under `%LOCALAPPDATA%\mythra-dev\dev-ui\` (two Git
    sample projects and an engine home), starts `apps/engine/src/dev/ui-engine.ts` (the composed
    engine, the fake provider in both slots, `dev: true`), seeds it, starts Vite in the same process
    pointed at that engine, and prints `http://localhost:5173/`. Seeding takes about 15 s.
    - **Ctrl+C** closes Vite and the engine's stdin. The engine shuts down on its own and ends its
      provider processes. Only an engine that hasn't exited after 15 s is killed, through the
      handle the harness spawned it with. The run folder is deleted unless you pass `--keep`
      (`pnpm dev:ui --keep`). If the harness itself is killed, the engine still sees its stdin close
      and stops. The next start deletes earlier run folders whose engine is gone.
    - **One at a time per PC:** the engine allows only the `http://localhost:5173` dev origin, and
      Vite uses a strict port. Stop `pnpm dev:web` first.
    - **Seeded data:** `acme-web` and `billing-api`, each a real Git repo with one commit.
      - "Add a dark mode toggle": a finished work log with reasoning, a search, reads, edits,
        commands with ANSI output, a failed type check, a link, a screenshot image, a
        `mythra_show` chart and an allowed approval, then a second turn.
      - "Explain the invoice model": a Q&A with code, a fenced Mermaid diagram and a table.
      - Stopped ("Rate limit the public API") and failed ("Fix the flaky login test").
      - Waiting on an approval ("Upgrade dependencies") or a question ("Pick a chart library"),
        which are the two Inbox entries.
      - A parent ("Plan the 2.1 release") with three Claude sub-agents (done, running, failed) and
        its wake turns.
      - "Refactor the router", running for hours: dev-server output arrives for a minute, and a
        message is queued behind it.
      - Usage on both billings: Codex is an API key with costs, Claude a subscription.

      Threads you create in the UI get a short default turn (`DEFAULT_TURN` in
      `apps/engine/src/dev/scripts.ts`). To change the stories, edit `scripts.ts` and `seed.ts`.
      `RoutedSlot` hands each new thread session the next queued script. The harness calls the
      agent tools (`mythra_show`, `mythra_delegate`) over `/mcp` with that session's own
      credential, while the turn waits on an approval it then allows. No timing windows.
    - **Kept out of production:** `dev: true` appears only in `ui-engine.ts`, which only the harness
      starts. `desktop.mjs` bundles `main.ts`, which still reads `DEV_BUILD`. `pnpm check` runs no
      part of the harness; it only type-checks and lints the files.
  - **Agent command output now reaches the UI.** Provider `tool.updated` output becomes a `tool`
    output (protocol §5.8) linked from the item's `outputId`.
    - **Core:** `engine/tool-output.ts` creates the output on a tool's first output, appends each
      chunk and ends it with the tool or the turn's stream. It goes through three new optional
      `HostPort` methods: `startToolOutput`, `appendToolOutput` and `endToolOutput`.
    - **Engine:** `features/tool-outputs.ts` keeps it by Run's rules: a 256 KiB tail in memory
      (exec's `OutputBuffer`), every byte in `outputs/<id>/tool.log`, served by `output.read` after
      the tool ended or the engine restarted. Restart marks open tool outputs ended.
    - **Codex** already streamed `outputDelta`. **Claude** streams nothing: the result text of a
      command tool becomes one output chunk just before `tool.completed` (new quirk CLAUDE-072,
      `unverified` until a recorded Bash run). A result that arrives while we're stopping is our
      own refusal text, so it's skipped.
    - **Proof:**
      - `provider-claude/src/command-output.test.ts`: the real SDK against the fake CLI's new
        `commandOutput` scenario.
      - `engine/src/features/tool-outputs.test.ts`: the tool events the Codex parser makes from the
        recorded `approval.jsonl`, played through the engine, end up in the topic tail, the spill
        file and `output.read`. A Claude-shaped whole chunk links too, and a silent tool gets no
        `outputId`.
  - **Seen while checking (PC busy with other agents, about 100 node processes):** `pnpm check`
    failed in tests only, with a different set of timing-bound Git, worktree and follow-up tests
    each run. These included `followup-checks.test.ts` "waits through failed checks…",
    `handoff.test.ts`, `followups.test.ts`, the snapshot-GC refs test, and the check-timeout test.
    The untouched base commit failed `followup-checks.test.ts` the same way at the same time. The
    three follow-up and handoff files passed when run alone (11 tests). Re-run `pnpm check` on a
    quiet PC before merging.
- **Provider-reported plan limits (rest of M3.14, ticked; branch `t3/wire-provider-usage-limits`):**
  - **What each provider reports:** Codex (0.177.1): `account/rateLimits/read` gives the plan's
    bucket (`limitId: "codex"`) with `primary`/`secondary` windows (`usedPercent` 0-100,
    `windowDurationMins`, `resetsAt` epoch seconds), plus per-model buckets in
    `rateLimitsByLimitId`, credits and `planType`; the `account/rateLimits/updated` push is sparse
    and per bucket (CODEX-054). A live read on this PC (ChatGPT Pro Lite) had only a weekly
    `primary` at 23%, no 5-hour window. Claude (CLI 2.1.346, SDK 0.3.353): the SDK's experimental
    structured `/usage` answer (`five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`,
    `model_scoped[]`, utilization 0-100, ISO resets; CLAUDE-048 now active), read on the passive
    probe with no model request (~8 s here, a Max login: weekly 94%, "Fable" weekly 0%, no 5-hour
    window); and `rate_limit_event` during turns (utilization 0-1, often absent; an undeclared
    `unifiedWindows` map, CLAUDE-073). API-key logins report no plan limits from either.
  - **What landed:** `provider-kit` `limits.ts` (`LimitsReport` snapshot/update, `LimitsEmitter`,
    `windowName`) and an optional `ProviderAdapter.limits` (`read`, `subscribe`); core's provider
    port gained `limitProviders`, `readLimits`, `onLimits`. Codex: `limitsReport` in `account.ts`,
    pushes fanned out from every runtime by the supervisor. Claude: `limits.ts`, the probe's
    `usage` option (own 15 s bound), the parser's `onLimits` (in or out of a turn). Engine:
    `features/plan-limits.ts` keeps the last report per window, merges pushes, lets only a read
    replace, and publishes `providerLimit` upserts and removes on the `usage` topic. Web: per-model
    windows ("weekly Fable") read "Fable this week".
  - **Freshness:** pushes apply at once; a read happens when the `usage` topic opens and the last
    read is five minutes old or more, and 30 s after the soonest reported reset (timers past a day
    re-arm). Never two reads of one provider within a minute, one in flight at a time. A failed
    read keeps the last values; an API key, sign-out or uninstall clears them; a failed detection
    keeps them.
  - **Fixtures:** scrubbed recordings `provider-codex/fixtures/codex/rate-limits-read.json` and
    `provider-claude/fixtures/claude/usage-read.json` (both free reads, no model request); the
    Claude push is proven on the existing `stream.jsonl`; the Codex push through the fake
    app-server. Tests: `provider-codex/src/limits.test.ts`, `provider-claude/src/limits.test.ts`,
    `apps/engine/src/features/plan-limits.test.ts`.
  - **Open:** (1) Codex per-model buckets (`rateLimitsByLimitId` other than `codex`) and credits
    aren't shown. (2) Claude's `extra_usage` (paid credit) isn't shown. (3) The Claude read is an
    experimental SDK method (CLAUDE-048 says to switch when a stable one ships). (4) No screenshot
    of the real app with live limits: the UI change is one label; the Plans view itself was shot
    on the FakeEngine in the M3.14/M3.15 UI note.
- **About this thread, footnotes, launched threads and Hand off, UI (M3.19 and M3.7 UI halves;
  branch `t3/thread-about-and-handoff-ui`):**
  - **What landed:** `apps/web/src/thread-about/` and `apps/web/src/handoff/`.
    - Footnotes under the message that set them (`Footnotes.tsx`). "Done when" lists the task's
      criteria whose `sourceItemId` is that message, each with its latest evaluation for this thread
      at the criterion's version. An override or a claim never shows as a pass, and a stale pass
      says so. "Follow-up" lists the follow-ups whose `ownerTurnId` is that message's turn: the
      watched thread (a link) and when it reports back ("when it finishes", "when its checks pass",
      "at 11:20"), from `when`, `status`, `delivery` and `firedLate` only.
    - The launch line (`LaunchRecord.tsx`, a new `launched` row in `timeline/rows.ts`): "Started
      <thread> in this project · 10:47", after the turn that called `mythra_thread_launch`.
    - About this thread (`AboutThread.tsx` in a 400 px `Sheet`, opened by the toolbar title, now a
      button). It holds the title with Rename, the original request (task topic), Done when (Re-run
      through `checks.run` for a command criterion with a check, Sign off, Add a criterion),
      follow-ups (Open, and Cancel with the follow-up's `rev` as expectRev), linked threads (started
      by, handed off from, continued as A2, threads its agent started), a `SeesSlot` for M3.6 to
      fill, and Hand off… and Archive. Linked threads' titles come from one shared `threads.list`
      per project (`thread-about/threads.ts`).
    - Hand off (`HandoffDialog.tsx`, opened from ⋯ or About; one dialog through `handoff/open.ts`).
      It uses the composer's model and access pickers with the real logos, and defaults to the other
      ready provider at the source's access level. Where: This checkout or New worktree, from
      `sameCheckoutAllowed` and `newWorktreeAllowed`. The engine's briefing is editable, with "Undo
      my edits" and the sections it was built from. `handoff.start` goes out once per press.
      STALE_SOURCE shows "Not handed off: the thread changed" with the reason (`ran` or `files`);
      THREAD_BUSY and other refusals say theirs. Continue stays off until Rebuild briefing, which
      replaces edits and says so. Success opens the new attempt.
  - **Outside the item's folders:** `ui/Dialog.tsx` gained `wide` (640 px) and optional `actions`;
    `frame/Toolbar.tsx` mounts the title button; `frame/ThreadControls.tsx` adds "Hand off…" to ⋯
    and mounts the dialog; the timeline gained the `launched` row and the footnotes in
    `UserMessage`.
  - **Tests:** `handoff/HandoffDialog.test.tsx` (a stale source is refused with its reason, opens
    nothing, and a second press sends nothing until the briefing is rebuilt) and
    `thread-about/FollowUps.test.tsx` (Cancel sends the follow-up's revision).
  - **Shots:** `%LOCALAPPDATA%\mythra-dev\shots\m3.19\`, taken on the real App against a seeded
    in-browser FakeEngine (the engine serves no criteria yet), light and dark at 1280 × 800.
  - **M3.7 ticked. M3.19 stays open** for its Desk entries (`childResultsHeld`,
    `followUpWaiting`, `waitingOn`), which the Inbox draws.
  - **Open:**
    - The engine has no command to start a follow-up now or to edit one, so About offers Open and
      Cancel only (the prototype also had Start now and Edit). Morgan can't create a follow-up
      either; only agents can, and the empty state says so.
    - Wording: a follow-up "reports back" rather than "starts". The engine's follow-up wakes this
      thread with the watched thread's result; it doesn't start a thread (the prototype said
      "starts when").
    - Criteria are M4 in the engine (`criteria.*` unsupported, and the task snapshot sends none), so
      the Done-when footnotes and About's actions are proven only against the FakeEngine. Sign off
      needs the thread's latest Receipt tree and is disabled without one. Add pins a statement only.
    - About's Agents section (screens.md) is M3.12's, and so is About this agent.
    - Hand off from a Receipt: call `openHandoff(threadId)` from `handoff/open.ts`; the dialog is
      mounted with the thread's toolbar controls.
    - **Bug outside this item:** `routes/ThreadPage.module.css` still has M2.7's interim shim
      (`.column :global(button)`, `textarea`, `[role="alert"]` and more). It boxes every button in
      the conversation, "Worked for …" included. M2.8 and M2.9 have landed, so it can go; this
      item's links are two classes deep to stay clear of it.
- **M3.6 "What this agent sees" and the skill picker (branch `t3/what-agent-sees-panel`):**
  - **What landed:** a read-only query, `thread.agentContext` (protocol §5.10, fixture
    `thread.agentContext.json`), served by core (`engine/agent-context.ts`). Each session the Runner
    opens records what it was given: the binding, every instruction layer (global via Relay, project
    and local files, the skills index and skill policy, Mythra's tool instructions, sub-agent
    guidance) with source, origin (native or injected), size and digest, the skills with their roots,
    and Mythra's MCP server (never its credential; `AgentToolsPort.preview`). The query compares
    that record with what a session opened now would get, and marks each layer, skill, server and
    binding field `same`, `changed`, `added` or `removed`. The UI is `apps/web/src/sees/`, an eye
    button in the thread toolbar (`ThreadControls.tsx`) that opens a sheet. Its skill switches write
    `skills.disabled` in the personal layer of the project agent config (`projectConfig.setPersonal`),
    so they apply to you in this project from the next run.
  - **Session reuse:** Relay's context digest now covers native instruction files too, so an edited
    CLAUDE.md or AGENTS.md reopens (resumes) the session on the next run. That is what makes "Changes
    apply on the next run" true.
  - **Exactly-once fixtures:** `apps/engine/src/features/agent-context.test.ts` (both providers through
    the engine: each injected layer and skill once, native files never, no re-send on reuse, resume
    after an edit and after an engine restart); `provider-claude/src/exactly-once.test.ts` (fake CLI
    log, CLAUDE-040: each marker once in `appendSystemPrompt` on open and on resume, never in user
    messages or argv); `provider-codex/src/exactly-once.test.ts` (fake app-server log: once in
    `developerInstructions` on `thread/start` and `thread/resume`, never in `turn/start`). New quirk
    CODEX-055 (unverified).
  - **Shots:** `%LOCALAPPDATA%\mythra-dev\shots\m3.6\`.
  - **Open:**
    - The session record lives in memory, so after an engine restart the panel shows "what the next
      run gets" until a run opens a session.
    - CODEX-055: whether Codex keeps one copy of the developer instructions across resumes, and
      whether it re-reads an edited AGENTS.md on resume, needs a live check.
    - The provider's own MCP servers (from the user's setup) aren't listed; the panel says so.
    - No per-thread skill toggle (the engine has none). No link to the M3.17 instructions manager
      yet, because it has no route; add one when it lands. About this thread could host the panel
      too once it exists.
    - `relay.preview` stays for the handoff code; it can move to `thread.agentContext` later.
- **M2.13 Run v1 and M3.13 terminal, UI halves (branch `t3/run-control-and-terminal-drawer`):**
  - **What landed:** `apps/web/src/drawer/`.
    - The toolbar Run control: Run (F5), the state with elapsed time, Stop (Shift+F5) or Run again,
      and a menu (Restart, "Open localhost…" for URLs in the output, Show or Hide output, Edit
      commands).
    - The "Run commands" dialog saves Run and "Before each run" per project. With no command set,
      it starts the engine's Find and offers the suggestion.
    - The drawer (Ctrl+J) shows a "Run <command>" tab with the live log (ANSI colours, `\r`
      rewrites, virtualized) and Terminal tabs (xterm 6, pinned, with "+", ×, and the shell's
      name). The terminal button and ``Ctrl+` `` open the last terminal, or a new one if there's
      none.
    - URLs and file paths in both are links: URLs open in the browser through the new shell
      command `shell_open_url`, and files open through the existing open-in-editor.
    - Run output and terminal screens come back after closing the drawer, switching threads and
      reloading the window, because both re-read the engine's output by byte offset. Checked live
      against the fake engine with a real `pnpm dev` and a real PowerShell.
  - **Decisions:**
    - Links use M2.8's shared `detectTextLinks` from `@mythra/client`. `drawer/links.ts` only turns
      a file link into an absolute path in the checkout, because the shell's open-in-editor needs
      one.
    - Links open through the shell (`shell_open_url`, `shell_open_in_editor`), not `host.openUrl`
      or `host.openInEditor`, which no engine handler serves yet. The timeline calls the `host.*`
      commands, so its links won't open until the engine serves them; the two should end up on
      one path.
    - Fixed a real client bug: `appendOutput` compared byte offsets with UTF-16 lengths, so output
      with non-ASCII text was dropped or repeated after a resnapshot. `OutputBuffer` now carries
      `endOffset` in bytes (`client/src/utf8.ts`, `output.test.ts`).
    - A stopped Run ends as `exited` with a nonzero code. The UI remembers the sessions you
      stopped and shows them as idle, not failed.
    - The drawer height and the 160 px to 70% limits stay the frame's. Open state and tab are per
      thread; the "terminal" tab value means "a terminal, whichever one".
  - **Open:**
    - `terminal.open` takes no shell, so "+" always opens the shell from Settings. There's no
      shell picker yet.
    - Echo lags about 80 ms per keystroke in the engine (PowerShell under ConPTY plus the 50 ms
      output flush), measured with the client alone. Fast typing catches up, and nothing is lost.
    - Files open only in the desktop shell; in a browser, a file link does nothing.
    - The Run log is virtualized, so a selection can't reach rows scrolled out of view.
    - The dev engine trusts only `localhost:5173`, so testing on another port needs a proxy.
- **M3.12 managed sub-agents UI (branch `t3/managed-subagents-ui`):**
  - **What landed:** `apps/web/src/agents/`. The Agents panel shows totals ("7 working · 1
    waiting"), one group per thread, and two-line rows: glyph, name and coarse age, then provider
    logo, model and what the agent is doing now. Finished agents fold into "2 done · 1 stopped".
    ↑/↓/J/K/Home/End move between rows. A row opens the sub-agent pushed over its thread. The
    toolbar's "Agents N" counts every thread, not only the ones this window subscribed to. The
    panel shows no approvals and uses no accent colour.
  - **The sub-agent view** is the router's `agents/$agentId` child of the thread route, so the
    thread stays mounted under it. The Back pill, Esc and Alt+← all call `agents/back.ts`
    `goBack`, which pops when the thread is the previous entry and replaces otherwise (with
    tests). Focus returns to the row that opened the agent, which glows once (`--dur-came`).
    The view shows "Opus started this agent for <thread>", the brief labelled with the agent that
    sent it, and quiet lines for what the parent allowed or denied, or what Mythra denied when
    nobody answered. "Asked Opus to run …" shows while a request is open. The ⋯ menu has "Stop
    this agent" (`child.cancel`). The `openThread` hash route in `Thread.tsx` is now router
    navigation. The sidebar nests only the viewed sub-agent, with its state glyph.
  - **The agent record:** "Started 9 agents · 5 working · 1 waiting · 2 done · 1 stopped", then
    "Opus answered 2 requests from them: 1 allowed, 1 denied", with every count from the engine.
    Unfolded, it lists one row per agent and the requests that agent answered. A paid launch shows
    its cost source ("API key") on its row as a notice; nothing waits on the user. The parent's
    `childWake` messages are written for the agent, so the conversation shows one quiet line
    ("Agent updates went to Opus") instead of the raw text.
  - **Engine and protocol (read-only additions):**
    - An `agents` topic (`childTask` and `thread` entities). It holds every non-terminal task, plus
      the finished tasks of each parent's latest run while that parent is busy or still has active
      agents. A task on a thread outside the subscription's scope resnapshots it (`scopeChanged`),
      so a new parent's title arrives with its first agent.
    - A `child.requests` query: the routed requests of a parent or child thread.
    - The "parent agent answered" and "Mythra denied" notices now carry a `request` ref.
  - **Engine fix:** the reducer's C4 and C5 (`requestOpened` → `blocked`, `requestSettled` →
    `running`) were never dispatched, so a sub-agent waiting on its parent still read `running`.
    `delegation/blocked.ts` now derives them from the child's open routes whenever a route opens
    or closes. The agents-topic test now covers it.
  - **Also:** removed the button rules from the interim shim in `ThreadPage.module.css`. They
    outranked every timeline button's own class (24 px boxes with borders); the h1 and textarea
    rules are still there.
  - **Verified live** with the composed engine in dev mode and the fake provider: two parents in
    two projects with 11 sub-agents (done, stopped, working, waiting, one denied by the parent, one
    allowed, one paid on an API key, one denied by Mythra after the 10-minute window). Back kept
    the parent's scroll position while the parent kept streaming (176 → 176 px). Esc and Alt+←
    both landed on the thread, with focus on the row. Stop moved an agent into "2 done · 2
    stopped". Another agent's Vite held :5173, and the engine accepts only that dev origin, so this
    check used a temporary Vite on :5179 behind an origin-rewriting proxy (deleted).
  - **Tests:** `agents/back.test.ts` (Back and Alt+← agree, and forward works),
    `agents/approvals.test.tsx` (a routed request never shows Allow or Deny), and
    `apps/engine/src/mcp/agents-topic.test.ts` (unsubscribed threads, the scope resnapshot, and
    `blocked`).
  - **Shots:** `%LOCALAPPDATA%\mythra-dev\shots\m3.12\`.
  - **Open:**
    - "Doing now" subscribes to each running child's thread topic while the panel is open. A
      summary field on `ChildTask` (or on the agents topic) would avoid that.
    - `queued` was not seen live: past `maxActiveChildren`, `mythra_delegate` refuses with
      `fanout_limit` instead of queueing.
    - The client store's `upsert` has no revision guard, so the agents topic never re-publishes a
      thread doc it didn't change.
    - The engine's dev origin is fixed at `http://localhost:5173`, so two agents can't each run a
      Vite against their own engine.
    - The fake provider joins consecutive text steps without a space ("…run it.Understood…").
    - `engine/view.ts` passes `activeChildren: false` to `deriveActivity`, so a parent whose turn
      ended never reads `waitingChildren`. The panel's "finished" rule checks for active tasks
      itself. (Fixed in I5: it comes from the engine's record of the sub-agents.)
- **In-flight duplicate commands join the first attempt (branch
  `t3/join-inflight-duplicate-command-ids`, no plan box; closes M3.10 UI open item 2):**
  - **Audit:** every command goes through `dispatch` in `core/src/engine/bus.ts`. The receipt was
    checked once up front and again inside the commit transaction, so a duplicate never wrote twice
    and never ran after-commit hooks (Run and terminal spawns, Relay refresh). But anything before
    the commit ran again for a resend that overlapped the first attempt: feature `prepare` steps
    (`voice.transcribe`'s paid upstream call, `relay.syncNow`'s helper script, `checks.run`'s tree
    capture), I/O inside a feature's `command.call` (`voice.setKey`/`clearKey` on the key store),
    and core handlers' work before their transaction (`blob.put`'s file write, worktree creation).
  - **Fix:** `core/src/engine/inflight.ts`. The bus registers a flight per (principal, cmd.id)
    before its first `await`. A resend with the same payload waits for that flight and gets its
    result as `duplicate: true`, or the same error; a different payload gets `COMMAND_ID_REUSED`.
    The flight ends when the first attempt settles, and then the receipt answers. It's in memory
    only, so a resend after an engine restart runs again (documented).
  - **Also:** a rejected receipt now stores `retryable`, so a duplicate of an `UPSTREAM_FAILED` 503
    says `retryable: true` like the first answer did (it said `false` before).
  - **Rule for results** (protocol.md §4.1, "What a result may hold"): a receipt replays the result
    for 7 days, so a result never carries a secret and stays small (large output by digest). A
    transcript is fine to keep.
  - **Tests:** `apps/engine/src/features/inflight.test.ts`. `voice.transcribe` sent twice with one
    id while the fake upstream is slow calls it once, and both callers get the text (and a
    different clip under the same id is refused). A slow upstream refusal is shared and then
    replayed from the receipt. `relay.syncNow` with a slow stand-in helper runs it once, and both
    callers get the same report. Without the join, all three fail.
- **Host open actions, new project folders, follow-ups in the Inbox (M3.16 and M3.19 closed;
  branch `t3/host-open-project-folder-followups`):**
  - **`host.openUrl` and `host.openInEditor` now have an engine handler**
    (`apps/engine/src/features/host-actions.ts`, routed through the `host` feature port), so links
    in the conversation and the project screens' "Open in editor" work.
    - `prepare` (outside the global lane) checks the request and resolves a program plus argument
      list; `command` starts it. The launcher is `spawn` with `shell: false`, detached, no stdio
      (`host-open.ts`, the engine's one platform module for this; tests pass a fake launcher).
    - URLs: plain http(s) only, no whitespace, quotes or control characters, at most 2048
      characters; opened with `rundll32 url.dll,FileProtocolHandler` on Windows, `open` / `xdg-open`
      elsewhere (the same rules as the shell's `shell_open_url`).
    - Paths: resolved with `GitPort.realPath` (PLATFORM-010: network and device paths refused,
      each link and junction checked before it's followed) and opened only when the real path lies
      inside a live project folder or checkout, also resolved. A relative path needs `checkoutId`.
    - Editor: `settings.editor.command`, then `code`, `cursor`, `windsurf`, `codium`, `zed`,
      `subl` on PATH, as the shell does. Node can't start a `.cmd` without a shell, so a VS
      Code-style launcher (`code.cmd`, `cursor.cmd`) is followed to the app it starts
      (`"%~dp0..\Code.exe"`), which takes the same `-g path:line:col`. With no editor, the OS
      default app opens it, except files the OS would run (`.exe`, `.bat`, `.ps1`, `.lnk`, ...),
      which are refused.
    - Tests: `host-actions.test.ts` (other schemes refused; a path outside every project refused,
      also through a junction and through `..`; the launcher gets an argument list, with `-g` for a
      VS Code-named editor and a checkout-relative path).
  - **M3.16 ticked: create a new project folder.**
    - Engine: `project.create {parent, name, git?}` (protocol, fixture, protocol.md) makes
      `<parent>/<name>` (the parent's real path, PLATFORM-010 safe), runs `git init` through the new
      optional `GitPort.init`, and adopts it as `project.add` does (the two share `adopt` in
      `handlers/projects.ts`). An existing target is used only when it's an empty folder, so a
      retry after a failed `git init` works and nothing is adopted by accident. Names that can't be
      one folder on Windows (separators, `<>:"|?*`, `CON`, a trailing dot) are refused.
      Test: `core/src/engine/project-create.test.ts`.
    - Shell: `shell_pick_folder {title?}` (`src-tauri/src/pick.rs`, `SHELL_COMMANDS.pickFolder`)
      shows the native folder dialog through the dialog plugin's Rust API. The plugin was already
      a dependency (for the quit dialog); it's now pinned `=2.9.0`. No `dialog:*` permission is
      granted, so the web view can open this one dialog and nothing else. Built and tested with the
      shared `CARGO_TARGET_DIR` (`cargo check`, `cargo test -p mythra-code`: 15 passed).
    - UI: setup's Folder step offers "A folder you have" or "A new folder" (Create in, Folder name,
      "Start a Git repository", on by default), each path with "Browse…" in the desktop app
      (`project/pickFolder.ts`). `frame/AddProject.tsx` already only opens this step, so it's
      unchanged.
    - Checked live with `pnpm dev:ui` (the composed engine): "A new folder" with Git created
      `new-app` with its `.git`, adopted it and went on to Instructions. Shots (light and dark) in
      `%LOCALAPPDATA%\mythra-dev\shots\m3.16\`. The Inbox's held row wasn't shot (the seed has no
      held wake); its test covers the command.
  - **M3.19 ticked: follow-ups in the Inbox.** A `childResultsHeld` row (Needs you) has Deliver and
    Dismiss (`child.deliverHeld` / `dismissHeld` at the thread's revision, from its topic, which the
    Inbox now opens for these rows too; a refusal shows on the selected row). A row whose thread
    waits on follow-ups says so after its place ("· Waiting on “Fix the upload test”"), and a
    `followUpWaiting` row uses the engine's sentence ("Waiting on “…” — when its checks pass").
    Launched threads are top-level threads with no `parentThreadId`, so they already show like any
    other. Test: `inbox/held.test.tsx` (Deliver sends the thread's revision).
  - **Open:**
    - The drawer still opens links through the shell (`shell_open_url`, `shell_open_in_editor`);
      it can move to `host.*` now, so there's one path.
    - `host.openTerminal` is still unsupported in the engine (the shell's `shell_open_terminal`
      covers the UI).
    - `host.openInEditor` runs while the engine is busy only between global-lane commands (the
      launch is in `command`); a slow `spawn` would hold the lane briefly.
- **Load flakes in the Git- and process-heavy tests (branch `t3/fix-flaky-followup-checks-test`, no
  plan item):** `pnpm check` failed on main (d232158d) on a quiet PC: followup-checks "waits through
  failed checks", followups "launches a top-level thread", handoff "builds the same briefing", exec
  checks "times out and kills the check". Under load from other agents more Git tests failed.
  - **No ordering bug.** The followup-checks test failed at its first wait (the launched thread's
    Desk entry showing `checksFailed`) in 30 of 30 runs under heavy load. With that wait unbounded
    and every step timed, the steps all came, in order, only slower: launch to `checksFailed` took
    2.9-3.3 s on a quiet PC and 45 s under 32 CPU stress workers plus three copies; the run ended,
    the check failed, the second run ended, the check passed and the follow-up fired once. The
    lease release and the turn-end hooks commit in one transaction (`turns.ts`), so post-run checks
    always see a free lease.
  - **Cause 1, a clock inside each wait:** every test harness's `until` had its own 8-10 s budget,
    nested inside the 30 s per-test limit. One wait spans a worktree, a provider process, Git
    snapshots and a check process, which load slows several times over. Now `until` (core's
    harness, the features harness, engine test-support, `/mcp` testing, and the exec tests' local
    ones) has no clock of its own inside a test: it polls the state until the test's limit ends the
    test, then logs which wait never came true (Vitest itself only says "Test timed out"). A wait
    given an explicit time keeps it. The followup-checks test alone, under 16 stress workers with
    four copies at once: 4 of 20 passed before, 16 of 20 after (the 4 hit the 30 s test limit at
    the last wait).
  - **Cause 2, one worker per core:** Vitest ran 31 workers on this 32-thread PC, so a dozen
    Git- and process-heavy files ran at once and slowed each other: the slowest test took 31 s on a
    quiet PC. `maxWorkers` is now 8 (`MYTHRA_TEST_WORKERS` overrides it). Quiet PC: the suite takes
    26-29 s instead of 44 s, and the slowest test about 7 s. Two `pnpm check` runs at once (another
    agent's check): with 31 workers both failed in 4 of 4 runs (2-3 tests each, 53-56 s); with 8,
    4 of 4 passed (47-50 s). Vitest 5 refuses projects with different worker caps in one group, so
    there is one cap; Vitest starts the slowest files first, and the cheap ones fill in.
  - **Cause 3, wall-clock assertions:** exec's timeout test gave the check 1 s and expected its
    output, but Node can take longer than that to start on a busy machine, and it asserted the
    whole run (two Git snapshots included) took under 5 s. `runCheck` takes a `setTimer` port (as it
    takes `now`); the test fires the timeout once the check has printed, and a kill that never
    lands hangs the test.
  - **Result:** `pnpm check` passed 10 runs in a row on a quiet PC (28.6-49.7 s; the slow one
    overlapped another agent's check), 3 of 3 under 8 CPU stress workers (51-55 s; with 31 workers
    1 of 2 failed).
  - **Open:** under 16 stress workers (half the CPUs pinned) the suite takes about 94 s with 8
    workers, past the 90 s step limit, and followup-checks can reach its 30 s limit; 31 workers
    finish in 69 s there but with timeouts. Bootstrap's "replaces engine.json while another process
    keeps reading it" failed once with 31 workers under load: PLATFORM-029's 3 s rename budget ran
    out against the test's deliberately busy reader. Not seen with 8 workers; the budget is left as
    it is. `provider-kit/src/process/process.test.ts` (PLATFORM-001) measures from before its child
    starts and allows 2 s against a 3 s grandchild: a thin margin under load, not seen failing.

- **Alpha 1 integration QA pass (2026-12-20, branch `t3/alpha1-integration-qa-pass`, no plan box):**
  - **Walked** the whole app with `pnpm dev:ui` in light and dark, covering every area the brief listed:
    - new thread and first send; streaming, the work log, command output, visuals and image at full size;
    - queue, steer, Stop (Ctrl+.), held then "Send now"; the Agents panel, a sub-agent and Back;
    - About this thread and Hand off; the Inbox (j/k, Ctrl+Enter allow, Keep); the Receipt;
    - the drawer (Run with F5/Shift+F5, a PowerShell terminal, links); Settings (six sections); Usage;
    - project setup, instructions and per-project agents; "What this agent sees"; voice with no key;
      clicking links; every shortcut in keyboard.md except Ctrl+K (see below).

    There were no console errors. Shots are in `%LOCALAPPDATA%\mythra-dev\shots\alpha1-qa\`: 13 scenes ×
    light/dark × 1280×800 and 1920×1080 (`NN-scene-{light|dark}-{W}x{H}.png`), plus three
    `live-*` shots from the live smoke.
  - **Fixed:**
    - **Run-together text** ("Checking before I run it.Understood, I won't push."). The fake child
      sent every text of a turn as one item (`msg-N`), so text after a tool call or a steer was
      appended to the last sentence. It now starts a new item after anything but text, like Claude
      (`messageId:blockIndex`) and Codex (server item ids). The pipeline was right. Test in
      `provider-kit/src/fake/fake.test.ts`; it fails without the fix.
    - **Stop after a steer was forced** (8–10 s, "stopped by force"). The fake child's `wake()`
      cleared every waiter, so a sleeping step lost its waiter on a steer and never heard the
      interrupt. Test in `fake.test.ts`; it fails without the fix.
    - **Sub-agents showed on the Inbox** as running and ready to review, against feedback rule 17.
      `deskEntriesFor` now leaves out a `child` thread's running and review entries; its parent
      reports for it. Its requests and held results still route as before.
      Test: `core/src/engine/desk.test.ts`; it fails without the fix.
    - **The whole frame was scrolled 40 px sideways:** `.app` was `overflow: hidden`, which can
      still scroll programmatically. It is now `clip` (`Frame.module.css`).
    - **Neutral logo tiles:** `ProviderLogo` now finds the logo from the providers topic when it's
      given an id only (Agents panel, agent lines, role picker, Settings, Usage).
    - **Raw model ids** ("opus") in the Agents panel, agent lines, Receipt and "What this agent
      sees" are now labels ("Opus 5.5"), through `useModels` and `agentName`.
    - **Held showed a spinner;** it now shows the needs-you dot (`LiveLine.tsx`).
    - **Small fixes:**
      - Receipt: the "Checks ran on this computer" note shows only when checks ran.
      - Viewer: no stray separator without actions; its header pads the caption zone only under
        `data-caption="app"`, like every other header.
      - A missing thread says "This thread isn't here any more." with "Start a new thread", not
        the raw code.
      - Setup's folder placeholder shows `C:\dev\my-app`, not doubled backslashes.
    - **dev:ui seed:** the fake providers carry Codex and Claude names and logos, and the Codex
      model is a priced one, so Usage shows amounts, not "Unknown".
  - **Live smoke** (Claude Code 2.1.346, codex-cli 0.177.1, subscriptions, engine from source on
    a throwaway repo):
    - Titles generated: "Reading greet.js exports" and "Export Uppercase Greeting Function".
    - A read-only question (Haiku 5.5) and a small edit (GPT-6-Luna) worked. Real command output
      shows in the work log.
    - Steer (Ctrl+Enter) landed in the running Codex turn: the reply was "finished BANANA".
    - Stop (Ctrl+.) ended a Codex turn in about 1 s: "Interrupted. You stopped it."
    - Delegation from Claude to Codex worked twice. The second child ran in the asking mode, and
      its command request went to the parent: "Haiku 5.5 answered 1 request from them:
      1 allowed". Nothing reached the Inbox.
    - Usage shows the plan limits (Claude Ultra 96% this week, Fable 0%, ChatGPT 23%).
    - `~/.claude/settings.json` and `~/.codex/auth.json` were unchanged. `~/.codex/config.toml`
      gained `[projects.'…\alpha1-qa-live\sample'] trust_level`, written by Codex on the first
      command (CODEX-048, still open). I removed that entry, and the file is byte-identical to
      before again.
  - **Left, by severity:**
    1. **High: on this PC, Codex commands in Ask first and Edit files run in `C:\`, not the
       worktree.** Morgan's `config.toml` has `[windows] sandbox = "elevated"`. Under a
       `workspaceWrite` policy, Codex reports the worktree as `cwd` but the process starts in
       `C:\`, so relative paths fail (`Get-Location` printed `C:\`; `node` looked for
       `C:\greet.js`). Full access (no sandbox) runs in the worktree. Codex worked around it with
       absolute paths, so its edit still landed. This needs a quirk entry with a recording, and a
       decision: override the Windows sandbox per thread, or tell the user.
    2. **Medium: Ctrl+K (the command palette) doesn't exist,** although keyboard.md and
       Settings › Keyboard list it and layout.md has its ⌕ in the brand row.
    3. **Medium: the desktop shell uses native Windows decorations.** Nothing sets
       `data-caption="app"`, so layout.md's app-drawn caption buttons aren't there.
    4. **Medium: Keep on an attempt with no file changes makes an empty commit** ("Kept as …").
    5. **Low: lines above the chat:**
       - "Waiting for a fresh snapshot. Showing the last known state." and "Loading thread…" are
         unstyled lines above the chat (rule 18).
       - A missing thread still shows an empty title chevron and Run in the toolbar.
    6. **Low: Codex command cards show doubled backslashes**
       (`"C:\\Windows\\System32\\…\\powershell.exe" -Command …`). That's Codex's quoted
       `command` string, shown as sent; the title line is clean.
    7. **Low: the timeline doesn't stay at the bottom when the drawer opens,** so the last lines
       sit under the composer until you scroll.
    8. **Low: wording and duplication:**
       - The sidebar says "unknown today" when a price is unknown; it's unclear.
       - "Working for 1m" in the header repeats "Working · 1m 36s" in the live line.
    9. **Low: Codex reasoning summary parts stream with no break** until the item completes,
       which joins them with a blank line. It's only visible for a moment.
    10. **Note: `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED`.** The engine log warns that bare
        `mcp__mythra` in `allowedTools` skips `canUseTool` for Mythra's own tools. That's
        intended, but it's worth a comment or a narrower allow list.
  - **`pnpm check`:** lint, types, boundaries, sizes and quirk citations pass. Tests: 1121 passed,
    1 skipped, and 1 failed in some full runs:
    `apps/engine/src/mcp/followup-checks.test.ts` › "waits through failed checks…". It waits
    10 s for a `checksFailed` entry while three real check runs share the machine with 126 test
    files. It passes alone (3 of 3) and takes about 17 s in a full run with or without this
    branch. Over full runs it failed 4 of 7 on this branch and 0 of 6 on the base, so it's
    load-sensitive. It isn't a child thread and its scripts don't steer, so it doesn't reach the
    changed code. The suite-reliability work should still look at it. Targeted suites
    (`provider-kit`, `core/src/engine`, `apps/web`, `apps/engine/src/dev` and that file):
    32 files, 149 tests passed.
- **Ctrl+K command palette (2026-12-20, branch `t3/command-palette-ctrl-k`, no plan box; item 2 of
  the QA pass):** Ctrl+K (⌘K) or the ⌕ in the sidebar's brand row opens the palette keyboard.md
  describes (`apps/web/src/palette/`), in light and dark.
  - **What it finds:** threads in every project (`threads.list` with no project, read again on each
    open), agents at work, actions, projects and the Settings sections, each with its keys. With
    nothing typed it shows the five most recent threads, the usual actions and the projects.
    `rank.ts` is pure and tested: exact, prefix, word-start and initials matches beat letters
    inside a word, case and accents fold, and a command beats a thread title that matches as well.
  - **What it runs:** only existing routes and commands. A thread opens (Ctrl+Enter: its Receipt),
    an agent opens pushed (Ctrl+Enter: its thread), a project starts a thread there (Ctrl+Enter: its
    settings). The actions are New thread, Inbox, Stop the agent on screen (the Ctrl+. path), Run,
    Restart and Stop the run, Back to the parent thread, Show agents, terminal and drawer, Usage,
    Settings, the sidebar, Add project, and light or dark. A row that can't run now is ghosted, and
    the footer says why.
  - **Modal:** the app under it is inert and hears none of its keys, Tab stays in the field, Esc
    closes, focus is back before the item runs, and a held Enter doesn't reach the composer.
  - **Fix, Ctrl+.:** every mounted composer had its own listener, and a pushed sub-agent keeps its
    parent thread mounted, so Ctrl+. in a sub-agent also stopped the parent's turn and every agent
    it started. Now only the composer on screen answers (`composer/stopKey.ts`).
  - **Wired:** Ctrl+Backspace (deny) and Ctrl+Enter (allow once) for the request card on a thread
    when you aren't typing in a field (`requestKeys.ts`). Before, only the Inbox answered them, and
    Ctrl+Enter only from the composer. A card under a pushed sub-agent, a layer or the palette never
    answers.
  - **Not done:** in the terminal Ctrl+K stays the shell's (kill to end of line); the ⌕ still opens
    the palette there. Allow, Deny and dictation aren't palette rows: a request should be read
    first, and dictation is hold-to-talk.
  - **Tests:** ranking (7), the palette's focus, inert, keys and held Enter (3), Ctrl+. on screen
    only (1), request keys on screen only (1). Screenshots (1280×800, light and dark):
    `%LOCALAPPDATA%\mythra-dev\shots\palette\`.
  - **`pnpm check`:** passed in 39.2 s (130 test files, 1135 tests). Runs while other agents were
    checking took 55-66 s.

- **Codex commands ran in `C:\` in sandboxed modes (QA finding 1; 2026-12-20, branch
  `t3/fix-codex-windows-sandbox-cwd`, no plan box):**
  - **Cause (CODEX-056):** managed worktrees lived in `<state folder>\worktrees`. The state folder's
    protected, user-only DACL (0001 §2.7) stops Codex's sandbox account from reading the folders
    above a worktree. Windows PowerShell 5.1, which wraps every Codex command, then starts in `C:\`,
    and so does every command it runs. Mythra's thread and turn parameters were fine, and
    extra writable roots made no difference. The plain `codex sandbox` CLI does the same in a
    folder under a protected parent.
  - **Fix:** worktrees now go beside the state folder, in `<state folder>-worktrees` (for the beta,
    `~/.mythra/code-beta-worktrees`). A saved settings root that names the old default is read as
    the new one. The user's sandbox setting is unchanged. Existing worktrees stay where they are and
    keep the symptom; new threads are fine. Not handled: the Find run command and title turns still
    run in folders under the state folder. They're read-only and need no commands.
  - **Tests:** `apps/engine/src/worktree-root.test.ts` fails without either half of the fix. The new
    `sandboxcwd` fixture (one paid gpt-6-luna turn: cwd = worktree, output `C:\`) replays in
    `parser.test.ts`, and `scripts/record-fixtures.ts sandboxcwd` re-records it.
  - **Side effect, reported to the coordinator:** an earlier model-free `command/exec` probe made
    Codex's setup helper grant `CodexSandboxUsers` Modify on 110 top-level items of the user profile
    (deferred quirk CODEX-057). The revert is waiting for Morgan's or the coordinator's go-ahead. The
    Codex trust entries my runs wrote (CODEX-048) are removed again.


- **Alpha 1 QA findings fixed (2026-12-20, branch `t3/fix-alpha1-qa-findings`, no plan box):**
  - **Keep never makes an empty commit.** With no changed files the engine refuses
    (`INVALID_STATE nothingToKeep`) and the Receipt doesn't offer Keep: it says "Nothing to keep",
    and Mark reviewed becomes the key action. Changes the agent already committed are kept at HEAD,
    with no new commit. Tests in `review.test.ts` (both fail without the fix) and `keep.test.ts`;
    protocol.md §6 and product.md §2.9 updated.
  - **Thread states:**
    - Loading shows skeleton bars in the conversation's shape, and a bar for the title in the crumb.
    - A missing or unopenable thread is one quiet card, and the toolbar drops its title, slash and
      controls.
    - The "fresh snapshot" line is gone; the engine banner covers that case.
    - The "Delivery unknown" line above the chat is still there (`Thread.test.tsx` guards it) and
      needs its own home.
  - **Codex commands as typed (CODEX-059).** Codex quotes `command` for a POSIX shell even on
    Windows; that quoting is the doubled backslashes. The card, the title fallback and the approval
    show the script inside the shell wrapper. Proof: the recorded fixtures' pinned events and a
    parser case.
  - **Codex reasoning parts (CODEX-058).** A delta for a new `summaryIndex` starts a new paragraph.
  - **Timeline:** it stays at the end when the drawer opens. In dev:ui, Ctrl+` used to leave the
    end 288 px out of view; it is now 0.
  - **Duplicates:** the sidebar shows no spend while a price is unknown. While running, the run line
    lists the work so far and no time, because the live line keeps the clock (screens.md updated).
  - **Claude:** Mythra's tools are allowed in `autoDecision`, in every mode, instead of by a bare
    `allowedTools` entry, which made the SDK skip `canUseTool` and warn. Behaviour is unchanged;
    subagents.md §2.2 updated.
  - **Coordinator additions:**
    - "Written by" in Settings names providers by their reported display name
      (`Settings.test.tsx`).
    - Keep's draft subject is the thread's own title, else the request's first line
      (`receipts.test.ts`).
    - Generated titles are cut at a word boundary without a dangling "and"/"to"/"the", and the
      prompt asks for 3–6 words that name the request (`titles.test.ts`, product.md §2.19).
  - **Quirk IDs:** CODEX-059 and 058. That's two above the highest (055), because another branch is
    adding one now.
  - **Shots** are in `%LOCALAPPDATA%\mythra-dev\shots\polish\`, light and dark: receipt-nothing,
    thread-loading, thread-missing, thread-running, drawer. dev:ui can't show Codex quoting, an
    unknown price, the titles summary or a Keep dialog (its fake turns change no files); the tests
    cover those.
  - **`pnpm check`:** passed in 30.8 s (127 test files, 1133 tests).

- **App-drawn window frame on Windows (QA finding 3; 2026-12-20, branch
  `t3/custom-window-chrome-caption-buttons`, no plan box):**
  - **Frame:** on Windows the shell builds the main window without native decorations (`chrome.rs`,
    `create: false` in tauri.conf.json) and sets `__MYTHRA_CHROME__`, which turns on
    `data-caption="app"`.
    - The web view draws Minimize, Maximize/Restore and Close in the caption zone, on the tokens.
      `--caption-close` is new: Windows' red, in both modes.
    - The shadow, rounded corners and resize borders stay.
    - Close goes through `tray::window_close_requested`.
    - The browser (`dev:ui`) and macOS are unchanged.
  - **Drag regions:** `data-window-drag` is on the toolbar, the brand row, the layer and Settings heads
    and the viewer bar.
    - Controls in them stay clickable, and a double-click maximizes or restores.
    - The drag waits for 4 px of movement. Without that, tao ignores every drag after one that never
      started (PLATFORM-031).
  - **Snap Layouts work** (PLATFORM-030). A transparent layered child window over the drawn maximize
    button answers `HTMAXBUTTON`. Windows only allows that child window when the app manifest declares
    Windows 10, so `build.rs` adds a `supportedOS` entry.
  - **The full-size viewer** is now a modal of its own in `<body>` instead of a native `<dialog>`, so
    the caption buttons stay above it.
  - **Verified in the real app:** a debug build with the dev identity; `desktop:dev` couldn't get port
    5173. The table is in apps/desktop/README.md.
    - I merged main (dc785383) with no conflicts, rebuilt, and checked the brand row's ⌕ and the palette
      with the frame.
    - Shots in light and dark are in `%LOCALAPPDATA%\mythra-dev\shots\chrome\`: window, close hover,
      Snap Layouts, maximized, viewer, viewer maximized and palette.
  - **Left:**
    - No system menu on a right-click in the top bar.
    - Tray-on-close wasn't tried by hand. It goes through the same function as the system's close,
      which has a unit test.
  - **Seen, not this branch's:**
    - In the built app (`http://tauri.localhost`), charts stay at "Drawing the chart…", both inline and
      in the viewer. The likely cause: the visual's `srcdoc` frame inherits the page CSP
      (`default-src 'self'`, no inline scripts). dev:ui doesn't show it.
    - Six orphaned `node slow-check.js` processes from `%TEMP%\mythra-features-*` remain. They started
      2026-12-19 between 23:18 and 23:58, and their parents are gone. They're from earlier test runs,
      not this branch's `pnpm check`. I left them alone.
  - **`pnpm check`** after the merge: passed in 30.5 s (133 test files, 1151 tests). `cargo test -p
    mythra-code`: 19 passed. `cargo fmt --check` is clean.

- **Visuals draw in the built app (2026-12-20, branch `t3/fix-visuals-csp-frame-origin`, no plan
  box):**
  - **Cause (PLATFORM-032):** a `srcdoc` frame inherits the policy of the page that made it. The app's
    CSP allows no inline script, so in the built app no chart, Mermaid diagram or agent page ever got
    past "Drawing the chart…". dev:ui has no CSP, so it never showed there.
  - **Fix:** the frames get an origin of their own.
    - The shell registers the `mythra-frame` scheme (`frame_host.rs`). `GET /` is one fixed host page,
      and anything else is an empty 404. Every response carries the frame's CSP (the client's
      `FRAME_CSP`, byte for byte) plus `sandbox allow-scripts`, so the page is sandboxed wherever it
      loads.
    - An init script names the origin (`__MYTHRA_FRAME_ORIGIN__`). Where it's set, `Frame.tsx` and the
      Mermaid renderer load the host page and post the document to it (`visuals/host.ts`). The host
      page takes one document, only from its parent, and writes it into itself. A new document gets a
      new frame. Without the global (a browser), frames stay `srcdoc`.
    - Writing the document fires `load` once more. That load is skipped, so a visual never receives its
      own source as a message (found in the built app, guarded in `VisualFrame.test.tsx`).
    - The app CSP gains `frame-src http://mythra-frame.localhost mythra-frame:`. Before, `frame-src`
      fell back to `'self'`, so a visual could load the app's own pages in its frame. `script-src` is
      unchanged: no `'unsafe-inline'`, no `'unsafe-eval'`, and the frame never gets
      `allow-same-origin`.
    - **Why postMessage and not a one-time id in the URL:** the shell stores nothing and nothing
      expires. There's no id to guess or replay, and no URL a visual could load to get a document.
      Remounts (the virtualized timeline, a theme switch, the viewer) just post again.
  - **Tauri findings (PLATFORM-033):**
    - Tauri counts a registered scheme's pages as local. For those it runs app commands without an
      ACL check, because this app has no ACL app manifest.
    - On Windows wry puts every init script in every frame, so `__TAURI_INTERNALS__` exists inside
      visuals.
    - Nothing reaches the IPC from a frame. `connect-src 'none'` blocks the custom-protocol fetch,
      which would carry `Origin: null` anyway. An iframe's `chrome.webview.postMessage` goes to
      WebView2's per-frame event, and nothing subscribes to it. From inside a frame in the built app,
      `engine_connection` and `shell_window_toggle_maximize` got no answer.
  - **Tests:**
    - `scripts/desktop-csp.test.mjs`: the app never allows inline or eval'd script; `frame-src` is
      only the frame origin; the CSP lives in tauri.conf.json only; and the host page's CSP equals
      `FRAME_CSP` and reads `FRAME_DOCUMENT_KEY`.
    - `frame_host.rs`: the policy and sandbox on every response, and nothing served but `/`.
    - `VisualFrame.test.tsx`: in the app, the frame loads the frame origin, gets one post per host page
      load, and is never `srcdoc`.
  - **Verified in the built app:** a debug build with the dev identity, on a fake engine seeded by the
    dev-ui seeder plus a QA thread (an agent page and two hostile probes), with no paid turns.
    - The table is in apps/desktop/README.md.
    - Shots in light and dark are in `%LOCALAPPDATA%\mythra-dev\shots\visuals-built\`: chart,
      Mermaid and HTML, inline and full size, plus the sandbox probe, an error note and a live theme
      switch.
    - The browser fallback was checked in headless Chrome over Vite.
  - **Docs:**
    - protocol.md §5.5a says how the frame gets its document.
    - 0007 is unchanged: its safety rules don't name the mechanism, and decision records aren't
      edited.
    - New quirks PLATFORM-032 and 033 in platform.md, and apps/desktop/README.md.
  - **Left:** `mythra-frame://localhost` hasn't run in WKWebView (no Mac here).
  - **Seen, not this branch's:**
    - An error note under a visual stays after the visual is rebuilt for a theme switch, even when the
      new frame doesn't fail.
    - Biome warns about an unused import in `frame/Toolbar.tsx`.
  - **`pnpm check`:** passed in 30.5 s (134 test files, 1157 tests). `cargo test -p mythra-code`: 22
    passed. `cargo fmt --check` is clean.

- **One-off sessions leave no provider history (2026-12-20, branch `t3/ephemeral-sessions-for-titles`,
  no plan box):** found in the installed Alpha 1: every generated title left a Claude Code project
  folder in `~/.claude/projects`. The providers port and `OpenOptions` gain `ephemeral`; titles and
  the Find run command's turn set it. Claude maps it to `persistSession: false` (CLAUDE-074); Codex
  sends `ephemeral: true` on `thread/start` (a documented app-server option, so no quirk). Threads
  still persist, since resume reads them. Three tests fail without the fix. Not verified live: the
  Claude weekly limit was reached; the next live title call should leave no new project folder.
  Started by a delegate that stopped at the limit and finished by the coordinator.

- **Codex starts in a neutral folder, writable roots are guarded, the Access picker says what each
  level allows (2026-12-20, branch `t3/codex-neutral-cwd-writable-root-guard`, no plan box):**
  follow-up to CODEX-057. Codex's Windows sandbox grants write per writable root, and the app-server
  used to start in the home folder.
  - **Neutral start folder (CODEX-057, still deferred):** `codex app-server` starts in
    `enginePaths().codexServer` (`~/.mythra/code-codex-server`, beside the state folder and outside
    it), or `<OS temp>\mythra-codex-server` without an engine. `prepareServerFolder` refuses a link,
    a drive, the home folder and any folder above it. `thread/start` and `thread/resume` already sent
    `cwd`; `turn/start` now sends it too.
  - **Writable-root guard (CODEX-032):** new `provider-codex/src/sandbox.ts`. It refuses a root that
    is a drive, the home folder or a folder above it (also through a junction), or outside the
    checkout. A linked worktree's Git common dir counts only when Git's back-link confirms it, so a
    rewritten `.git` file can't name another folder. Open, resume and send throw
    `ProviderError("unsupported")` before any process or request, so the engine reports "nothing was
    sent". The old filesystem-root check threw `protocol`, which the engine reads as delivery unknown.
  - **What each level allows:** `PermissionMode` gains an optional `enforcement`
    (`osSandbox` | `approvalOnly` | `none`; additive, no protocol bump). Codex reports `osSandbox`
    below Full access, Claude `approvalOnly`, both `none` at Full access. The Access picker words its
    notes and footnote from that and never from a provider name. The false notes "own worktree only"
    and, for Codex, "asks before commands" are gone, and the project Permissions descriptions are
    reworded for every provider. The dev-ui slots report the real providers' modes.
  - **Found on the way:** a sandboxed Codex command can also write in the user's whole temp folder,
    because the policy leaves `excludeTmpdirEnvVar` false (Codex's default). Probes with codex-cli
    0.177.1 in throwaway folders under `%LOCALAPPDATA%\mythra-dev\spikes` (deleted) confirmed it:
    excluding it denies temp writes, and read-only writes nowhere. The UI and docs say so; whether to
    exclude it is left to Morgan. Claude's own settings' allow rules still run tools without asking,
    in Read only too (documented in claude-code.md; CLAUDE-035's allowlist would close it).
  - **Docs:** codex.md and claude-code.md gain "What each Access level allows"; CODEX-032 and
    CODEX-057 are updated; protocol.md and primitives.md describe `enforcement` and the picker.
  - **Tests:** `sandbox.test.ts` (the guard, the back-link check on a real linked worktree, the
    fake server's start folder, a home-folder thread refused before any process),
    `session.test.ts` (`turn/start` carries `cwd` and the roots), `binding.test.ts` (the picker's
    words come from `enforcement`, and nothing is claimed without it). Making the fake start in the
    home folder, or skipping the back-link check, fails them.
  - **Shots** (dev:ui, light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\permissions\`: the
    Access picker on a Codex and a Claude thread, and the project Permissions section.
  - **`pnpm check`:** passed in 33.2 s (136 test files, 1163 tests, 1 skipped).

- **Codex's Ask first works like Claude's (2026-12-20, branch
  `t3/codex-ask-first-unsandboxed-approvals`, no plan box):** Morgan's decision, recorded as
  [decisions/0009](../decisions/0009-codex-ask-first-like-claude.md). Ask first was `untrusted` with a
  `workspaceWrite` sandbox, so a command Morgan allowed still ran in the sandbox and failed outside the
  project.
  - **Mapping:** Ask first sends `approvalPolicy: untrusted` with `sandbox: danger-full-access`
    (`sandboxPolicy: dangerFullAccess` on every `turn/start`) and reports `enforcement: approvalOnly`.
    Codex still asks before every edit and every command its rules don't allow, and what the user
    allows can act anywhere their account can. Read only, Edit files and Full access don't change.
    The writable-root guard (CODEX-032) now checks only Edit files, so an Ask first thread in the home
    folder is no longer refused. approvals.ts is unchanged: the requests and answers are the same.
  - **Verified live** with codex-cli 0.177.1 on Morgan's ChatGPT sign-in (no API key), in small turns
    in throwaway folders under `%LOCALAPPDATA%\mythra-dev\spikes` (deleted):
    - Old mapping: Codex asked before a `New-Item` into a folder outside the project. Once allowed,
      it ran in the sandbox and failed with "Access to the path ... is denied" (exit 1), and Codex
      didn't try again.
    - New mapping: Codex asked before an `apply_patch` edit in the project and before the same
      `New-Item`. Both were allowed, and both files were made.
    - Reads: `Get-Content README.txt` asked under both mappings, so that isn't new.
    - A `granular` policy can't ask before every edit, and no approval answer lifts the sandbox for
      one command (both explained in 0009). Granular wasn't run live.
  - **Quirk CODEX-060** is new, cited in config.ts, the parser test and the recorder. CODEX-032, 048
    and 056 are updated.
  - **Fixture:** `fixtures/codex/askfirst.jsonl`, recorded with `record-fixtures.ts askfirst`. The
    recorder gains `MYTHRA_RECORD_ROOT` (keeps the test folders out of temp), `MYTHRA_SPAWN_HELPER`,
    prompts built at run time and an `approveAll` act.
  - **Tests:** `parser.test.ts` checks the recording against the adapter's Ask first mapping, the two
    approvals and the command's exit 0. `sandbox.test.ts` checks that Ask first has no roots to
    guard, also in the home folder. `binding.test.ts` checks the picker's footnote when levels
    differ. Putting the old mapping back fails three tests: the parser one and two in
    `sandbox.test.ts`.
  - **UI:** the Access picker's footnote says which levels have a sandbox when they differ. For
    Codex: "Ask first has no sandbox: what you allow can act anywhere your account can. Read only and
    Edit files run commands in a sandbox: ... Full access has no sandbox." Claude's is unchanged.
    Shots (dev:ui, light and dark) are in `%LOCALAPPDATA%\mythra-dev\shots\ask-first\`.
  - **Docs:** codex.md "What each Access level allows", primitives.md (the picker), and protocol.md
    (`enforcement` can differ by level).
  - **Codex home:** Codex added trust entries for the five test folders to `~/.codex/config.toml`
    (CODEX-048, once after an allowed `apply_patch` edit with no command). They were removed, and the
    file is byte-identical to the backup. The five probe threads were deleted with Codex's own
    `thread/delete`, which removes their rollouts and state rows. Left: two `cap_sid` entries for the
    deleted probe folders (Codex's sandbox state; earlier probes' entries are there too).
  - **Seen, not this branch's:** starting a thread in the user's Codex home starts Codex's
    background memory jobs (stage-1 extraction of other threads and a global consolidation) under
    that thread. The probes stopped the app-server after one turn, which left three jobs `running`
    until their one-hour leases ran out. Not checked: whether Mythra's short-lived Codex sessions
    (titles, one-offs) do the same.
  - **`pnpm check`:** passed in 31.4 s (136 test files, 1166 tests, 1 skipped).

- **Chats without a project (M3.27, 2026-12-20, branch `t3/chats-without-project`):** Morgan: "I
  would like to just have the normal chats bc most people would expect that" (decisions/0010).
  - **Model: an explicit chat kind, built as one chats project per host** (`Project.builtin:
    "chats"`, a folder project, never trusted). Each chat is a thread in it with a
    `conversationOnly` checkout: its own folder, `~/.mythra/code-chats/<thread id>`, beside the
    state folder and never inside it (CODEX-056). Why not an optional `projectId` (protocol.md
    §5.3a): the gates that exist already fail closed (untrusted: no Run, checks or setup; not Git:
    no worktrees, snapshots, Receipt, Keep or Land); the wire change is additive, so no protocol
    bump; routes, `threads.list`, the Desk, usage, hand-off and sub-agents need nothing new. A
    nullable `project_id` would have meant rebuilding five tables with foreign keys off.
  - **Engine:** `chat.create` on the global lane makes the chats project the first time and the
    folder before the lane, and removes the folder again if the command is refused or a repeat.
    `refuseProjectTools` in the bus refuses the project tools for the chats project and its threads
    (`INVALID_STATE`, stored like any refusal). `project.add` and `project.create` refuse the chats
    folder. The runner makes a deleted chat folder again before a session opens. Migration v6 adds
    `projects.builtin` with a unique index per host. The hello capability is `chats`.
  - **`/mcp`:** agents in a chat, and their sub-agents, get `chat: true` in their profile. Their
    instructions say it's a chat; thread launch, follow-ups, Run and checks are hidden, and refused if
    called; a worktree sub-agent is refused (a shared one works in the chat's folder).
  - **UI:** a **Chats** section below the projects (**+** for New chat, a hint when empty);
    **Project | Chat** on New thread (its own heading, placeholder and note, remembered) and **Start a
    chat** on the welcome screen; in a chat, a quiet **Chat** note replaces Run and the terminal (F5
    and Ctrl+J do nothing), and the palette's Run, terminal and drawer say "Chats have no Run or
    terminal". A **New chat** palette action. `userProjects` keeps the chats project out of every
    project list. The Inbox and the palette's thread search include chats ("Chats › …").
  - **Dev seed:** three chats: a Markdown answer; an approval, then a Mermaid diagram from
    `mythra_show`; a question waiting for an answer.
  - **Tests:** `packages/core/src/engine/chats.test.ts`: two chats at once share one chats project,
    each in its own folder outside the data folder, and the provider runs there; a deleted folder is
    made again; the refusal table; hand-off in the same folder, with no worktree offered; the chats
    folder can't be adopted. `apps/engine/src/mcp/chats.test.ts`: the tools are hidden and refused,
    worktree delegation is refused, a shared child works in the chat's folder, both are told it's a
    chat. `worktree-root.test.ts`: on the composed engine the folder is beside the state folder. The
    2 KB instructions test gains the chat profile.
  - **Shots** (dev:ui, light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\chats\`: new-thread-choice,
    new-chat, chat-thread (the diagram) and chat-question at 1280×800 and 1920×1080; chat-palette
    and inbox-with-chat at 1280×800. Not shot: the welcome screen's Start a chat (the seed has
    projects).
  - **Docs:** protocol.md (§5.3a Chats, `chat.create`, `Project.builtin`, the capability),
    product.md (§2.21, the glossary row, Alpha 1 scope), glossary.md, layout.md, screens.md.
  - **For later items:** M3.30 can select chats as threads of the chats project; a chat's folder is
    Mythra's own, so removing a chat may delete it (a project folder never). M7.1 can import 1.x
    chats as threads in the chats project, each with a folder of its own. **Migration v6** may meet
    another branch's v6 at merge; renumber the later one.
  - **`pnpm check`:** passed in 23.3 s (138 test files, 1174 tests, 1 skipped).

- **Undo this turn (M3.28 ticked; 2026-12-20, branch `t3/undo-this-turn`):** replaces 1.x's
  Checkpoints tab (decisions/0010). Redo of the last undo is in too.
  - **What you see:** hovering (or focusing) your message in a thread shows a quiet undo button. Its
    confirm lists the files that will change ("comes back", "removed", "changed back"), says when the
    later turns are undone too, warns about files also changed outside the turns (marked "has other
    edits"), names the changed files that stay, and is disabled, with the reason, while a turn,
    checks, Run or a sub-agent works in the checkout. Afterwards an `undo` notice in the timeline
    says what happened and carries a Redo button until another turn runs.
  - **Engine:** `turn.undo`, `turn.redo` (scope `host`) and `undo.preview`, capability `undo`, with
    wire fixtures. Core's `undo/` (plan, undo, redo, words) holds a new `undo` Git-op lease
    throughout, refused while a Run session is open. Schema **v6** allows snapshot kind `undo`
    (renumbered to v7 at merge: chats landed v6 first). Recovery marks an undo left `running` as
    `interrupted`. Specs: protocol.md §4.3, §4.4, §5.3, §5.5, §5.6 and §6 ("Undo this turn");
    lifecycle.md §6 and §10.4.
  - **How it restores:** only paths the thread's own turns changed (start → end snapshots) go back,
    to the turn's start snapshot, in place: never a reset, a commit, HEAD or the index. Before
    touching a file it pins an `undo` snapshot (the backup) and writes the notice (`running`). The new
    `@mythra/git` `restorePaths` re-hashes the listed paths against that backup and refuses
    (`filesChanged`) if one changed. It also refuses links, junctions, files and non-empty folders in
    the way (`inTheWay`; GIT-011 gains the `checkout-index -f` symptom, which deletes a folder standing
    where a file goes back). It writes through a temporary index, verifies the result, and puts the
    paths back if a write fails. A preview older than the thread's last run or its files is refused
    (`STALE_SOURCE`). Receipts and check results then read stale by the existing freshness rules.
  - **Chats without a project (M3.27):** the action shows only on a finished turn with a
    `startSnapshotId`, which the engine takes only in a Git checkout. So it never shows there, by state
    rather than by guess. The engine answers `NOT_GIT` too.
  - **Tests:** `restore-paths.test.ts` (4) and `undo.test.ts` (4):
    - several turns undone at once, with a hand edit warned about and replaced, a hand-made file
      kept, then Redo;
    - a stale preview, and a Redo over newer edits, change nothing;
    - refused while checks, a Run session, a turn, or a sub-agent in the shared checkout runs;
    - plus a `lease.test.ts` row.
  - **Found, not fixed here (core lease bug):** a turn group loses its shared sub-agents' membership
    when the group owner's own turn ends. `leaseState(row, own)` in `engine/leases.ts` rebuilds the
    members as `[own.turnId]`, so the release frees the lease while a `shared` sub-agent still runs.
    Seen in dev:ui: "Plan the 2.1 release" reads `free` while "Draft the release notes" works there.
    Keep or a check run could then start under that sub-agent (I-L1). Undo doesn't trust the lease
    for this: it asks the threads sharing the checkout directly (`blocked: "subagent"`). The new test
    fails without that check. The fix (persist the member ids, or count them correctly) needs its own
    item.
  - **Limits:**
    - The agent isn't told about an undo; the conversation stays as it is.
    - The `afterTree` that Redo compares against isn't pinned by a ref. If Git's gc prunes it (two
      weeks at the earliest), Redo fails (`GIT_FAILED`) without changing anything.
    - The action shows on the turns the client has loaded.
    - The `restore-partial` path has no test, since there is no deterministic way to fail mid-write.
    - Child-wake turns have no message of their own. They are undone from an earlier message.
  - **Shots** (dev:ui, light and dark) are in `%LOCALAPPDATA%\mythra-dev\shots\undo\`:
    - `01-hover`: the action and its tip;
    - `02-dialog`: the confirm with 3 files, a hand edit and a kept file;
    - `03-undone`: the notice with Redo, and the toast;
    - `04-redone`;
    - `05-blocked`: a sub-agent at work.
  - **`pnpm check`:** passed in 24.6 s (138 test files, 1178 tests, 1 skipped).

- **M3.25 OpenRouter as a provider through Codex (2026-12-20, branch
  `t3/openrouter-provider-via-codex`; decisions/0010):**
  - **Provider:** `ProviderId` gains `openrouter` (additive, so the protocol stays at version 1).
    `packages/provider-codex/src/openrouter/` holds the adapter and the model list. It runs on the
    user's `codex app-server` in shared mode through a `CodexRoute` (`route.ts`). Each thread's params
    name the model provider `mythra-openrouter` and carry its definition: base URL
    `https://openrouter.ai/api/v1`, the Responses wire API, `env_key: MYTHRA_OPENROUTER_API_KEY`.
    These are merged under Mythra's own pins (CODEX-006), and nothing is written to `config.toml`.
    These threads turn off ChatGPT connectors, remote plugins, goals, image generation and the hosted
    web search (OPENROUTER-002). They take `model_context_window` from the model list
    (OPENROUTER-004). `thread/start|resume` must report `mythra-openrouter`, and every billed request
    checks that the key is still the one the session opened with (OPENROUTER-005).
  - **The key:** the dictation key's keychain entry, so there's one entry. `@mythra/voice` gains
    `readOpenRouterKey`, which returns only a key stored for OpenRouter, never an OpenAI one. The key
    sits in one variable of the app-server's environment, and every thread blanks that variable for
    the agent's commands (OPENROUTER-001; CODEX-031 notes the exception). The voice feature serves two
    new host commands, `providers.setKey` and `providers.clearKey`, with fixtures. Any change to the
    entry re-detects OpenRouter once the command commits. Removing OpenRouter's key leaves an OpenAI
    dictation key alone. Saving an OpenRouter key replaces an OpenAI one, and Settings says so.
  - **States:** `ProviderInfo.status` gains `needsSetup`, and `ProviderInfo` gains `apiKey` (`label`,
    `saved`, `getKeyUrl`, `note`). Without a key, OpenRouter needs setting up: nothing is fetched or
    started, and the composer says to add the key in Settings › Providers.
  - **Model list:** from OpenRouter's models API (OPENROUTER-006). Detection fetches `/models/user`
    with the key; if that fails for any reason but a refused key, it fetches the public list
    filtered to models with tools. The list is kept in `openrouter-models.json` in the engine's data
    folder, and each detection ("Check again") refreshes it. With a kept list, detection waits at
    most 2.5 s for a fresh one, so a slow network never holds up the other providers' first
    detection. Reasoning models offer low, medium and high (OPENROUTER-007).
  - **Billing:** API key, so cost estimates and spending limits apply. The engine adds OpenRouter's
    list prices to the pricing table, as estimates matched by the exact id. `findPrice` now tries
    the exact id before the normalized one. Titles never pick a free route on their own.
  - **Sub-agents:** OpenRouter models are delegation targets like any provider's, because core lists
    every `ProviderId`. Agent Relay treats an OpenRouter thread as a Codex harness.
  - **UI:** Settings › Providers shows OpenRouter's row with the neutral tile, because no local
    package has OpenRouter's mark. "Needs your OpenRouter API key" shows a dashed ring in the quiet
    ink, not the fault colour. A key form sits under the row: add, replace or remove. It never shows
    a saved key, and "Get a key" opens openrouter.ai. The dictation section asks `voice.status`
    again when a keyed provider's key changes, so both sections agree at once. In the model picker,
    any list of more than 12 models gets a search field and shows at most 40 rows. The menu now
    caps its height to the window and scrolls. `useModels` asks for a provider's list again each
    time the engine reports that provider, so a list refreshed by "Check again" reaches the picker.
    The dev UI has an OpenRouter slot with 43 sample models, gated on its in-memory key.
  - **Quirks:** a new registry, `docs/providers/openrouter.md`, has OPENROUTER-001 to 008, and its
    citations are enforced. **OPENROUTER-003 is the open risk.** Codex always sends `namespace`
    tools, and a public report (openai/codex#32318) says OpenRouter refuses them for models OpenAI
    doesn't serve. It's unchecked, because no OpenRouter key was stored for 2.0.
  - **Fixture:** `fixtures/openrouter/loopback.jsonl` is one turn through the real codex-cli 0.177.1,
    with a throwaway `CODEX_HOME`, against a loopback stand-in for OpenRouter. There was no key in the
    2.0 keychain; a 1.x entry exists and was left alone. The agent's command printed `KEY=[]`.
    `loopback-upstream.json` lists the header names and tools Codex sent.
    `record-openrouter.ts --live` records the same turn against OpenRouter (paid, opt-in).
  - **What OpenRouter receives:** every request carries Codex's `x-codex-turn-metadata` header
    (installation id, thread and turn ids, the local workspace path). It now reaches OpenRouter and
    the model's provider too. openrouter.md lists it all.
  - **Tests:** `provider-codex/src/openrouter/openrouter.test.ts` covers:
    - the thread params;
    - the key only in the fake app-server's environment, never in its argv, the frames, the
      recording, events or the init;
    - no key: needs setting up, with nothing fetched or started;
    - a keychain error;
    - a replaced or removed key, and an unrouted thread, refused before `turn/start`;
    - the model list: the public-list fallback, a refused key, and the cache;
    - the recorded turn.

    `apps/engine/src/openrouter.test.ts` covers:
    - the shared key through `providers.setKey|clearKey`, never in replies, rows or logs;
    - prices by the exact id;
    - titles skipping free models.
  - **Codex home:** the recording and most spikes used throwaway homes. The spikes in the user's own
    home ran ephemeral threads in a read-only sandbox, with no commands, against the stand-in.
    `~/.codex/config.toml` stayed byte-identical to its backup, and no session files were added.
    Spike folders were under `%LOCALAPPDATA%\mythra-dev\spikes` and have been deleted.
  - **Shots** (dev:ui, light and dark) are in `%LOCALAPPDATA%\mythra-dev\shots\openrouter\`.
  - **`pnpm check`:** passed in 22.6 s (138 test files, 1175 tests, 1 skipped).

- **Cursor as a provider through `cursor-agent acp` (2026-12-20, branch `t3/cursor-acp-provider`,
  M3.26):** decisions/0010 brought Cursor back. The new `packages/provider-cursor` drives the
  official Cursor Agent CLI (2026.08.11-e8db854 on this PC) as an ACP server over stdio, one process
  per session, on the user's own sign-in. Mythra never signs Cursor in or out and never uses an API
  key.
  - **Adapter:** it finds the newest complete build under `%LOCALAPPDATA%\cursor-agent` and starts
    that build's own `node.exe index.js acp` (CURSOR-001; minimum 2026.08.11). Detect reports
    ready, signed out (CURSOR-003), too old or not installed. A saved API key reports billing
    ambiguous and starts nothing, because ACP start-up would delete the saved sign-in (CURSOR-004).
    Models and efforts come from Cursor's own catalog. A session streams text and thoughts, tool
    calls with their output and exit codes, plans, questions (`cursor/ask_question`, CURSOR-012)
    and images from the agent. Stop sends `session/cancel` and withdraws open requests. Resume uses
    `session/load` and drops the history it replays (CURSOR-010). A one-off session's store is
    deleted when it closes. Steer is reported unsupported, since a second prompt cancels the first
    (CURSOR-006), and no usage is reported (CURSOR-009). Unknown requests are refused
    (CURSOR-019). Command approvals read "Run <command>?" like Codex's, and titles lose Cursor's
    Markdown backticks.
  - **Access levels** (from capabilities, never the name): Read-only is Cursor's Ask mode with
    every request denied once. Auto-edit is Agent mode with every request sent to the user. Full
    access is Agent mode with every request allowed once. Mythra's own MCP tools are allowed in
    every level (CURSOR-021). Read-only and Auto-edit report `enforcement: approvalOnly`, Full
    access `none`: Cursor's own sandbox is pinned off, and edits inside the folder never ask
    (CURSOR-007, CURSOR-016).
  - **Settings and folders:** each process gets `CURSOR_CONFIG_DIR` and `CURSOR_DATA_DIR` in
    `~/.mythra/code-cursor` (new `enginePaths().cursorHome`), with a copy of the user's
    `cli-config.json` whose approval mode and sandbox are pinned (CURSOR-002, CURSOR-016). Every
    other `CURSOR_*` variable is dropped, so `CURSOR_API_KEY` never reaches Cursor. The user's
    `~/.cursor` and saved sign-in are read and never written.
  - **Engine and protocol:** `ProviderId` gains `cursor` (a new enum member, so no protocol bump;
    protocol.md updated). Compose registers the adapter, so Cursor shows in the model picker as
    "Cursor · <account>", and `mythra_delegate` takes it like any other provider (not run live). No
    official Cursor mark is on disk, so the picker draws the neutral tile.
  - **Provider kit:** the contract harness gains `reportsUsage` (default true). Cursor's harness
    sets it to false, so the stream case doesn't demand usage. The Claude and Codex harnesses are
    unchanged.
  - **Registry:** new [cursor.md](../providers/cursor.md) with CURSOR-001 to CURSOR-023 (CURSOR-021
    unverified, the rest active) and `Citations: enforced`, plus "What each access level allows"
    and "Settings, folders and sign-in". acp.md now points to it and stays unenforced.
  - **Fixtures:** `fixtures/cursor/signed-out.jsonl` is a live recording (initialize, then the
    model list refused with "Authentication required"). The saved sign-in had expired on
    2026-12-13, so `plain`, `approval`, `interrupt`, `usage-limit` and `load-replay` are written by
    hand from the CLI's own code, and their headers say so. Re-record them after
    `cursor-agent login`.
  - **Tests** (6 files, 55 tests, about 2 s): fixture replays pinned as snapshots; the contract
    suite against a fake ACP server (`src/testing/fake-acp.ts`); each level's automatic answers;
    Mythra's MCP tools; MCP header values kept out of recordings; Stop; the child's environment
    and folder; a process that ignores closed stdin (CURSOR-014); one-off store removal; resuming
    an unknown session; signed-out detection without `authenticate`; the API-key guard; the pinned
    settings copy with the user's file untouched; and a write Cursor doesn't take retiring the
    process (CURSOR-023).
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\cursor\`: a Cursor thread, the
    model picker and an approval card. They come from the real adapter driving the fake ACP server
    in a throwaway engine with Vite, so the model reads "Fake Smart (fake ACP server)". A real
    Cursor thread wasn't possible while Cursor is signed out.
  - **Left open:** live turns (re-record after sign-in). Mythra's instruction blocks aren't sent
    to Cursor (CURSOR-018), and "What this agent sees" reports no preview for Cursor threads.
    "Allow for this session" lands in Mythra's settings copy, so other Cursor sessions running at
    the same time may see it until they restart (CURSOR-008). macOS paths are untested. PLAN.md's
    risk table still says "Cursor comes in 2.1".
  - **`pnpm check`:** passed in 22.9 s (142 test files, 1221 tests, 1 skipped).

- **Bulk cleanup (M3.30 ticked; 2026-12-20, branch `t3/bulk-cleanup-sidebar-edit-mode`;
  decisions/0010):** an edit mode in the sidebar removes projects, threads and chats from Mythra in
  one click. It never deletes a project folder or a user's file.
  - **What you see:** **Edit** at the end of the Projects label (shown when the engine reports
    `cleanup` and there is something to remove). The nav becomes **Select all** (with a mixed
    state) and **Cancel** (Esc); every project, thread and chat row becomes a checkbox in front of
    its glyph. A project's box picks all its threads, and the Chats label picks all chats. The foot
    shows "1 project, 4 threads and 1 chat selected" over one **Remove N** button. Its confirm,
    "Remove from Mythra?", says the project folders and files stay where they are and that Mythra
    deletes only the worktrees and chat folders it made. It lists what stays for now with the
    reason (Needs you, Working, Checks running, Run or terminal open, Setting up, Waiting after a
    restart, Busy with Git), what would lose changes nobody kept ("2 changed files", "3 files in
    its folder") with a **Keep these threads** box, and a project that stays while a thread in it
    stays. Afterwards a toast says what went; if something stayed, the dialog lists it with the
    engine's reason. Removing the open thread goes to New thread.
  - **Running work is skipped, not stopped.** The confirm lists it, and the user stops it through
    the normal Stop, then removes it. Why: a command never waits on an agent (§4.1); a stop is
    asynchronous and can stall, so "stop, then remove" would need new persisted state and recovery
    for a half-done removal; and one click in a cleanup shouldn't end work by surprise. The engine
    re-checks at removal, so work that started after the preview also stays (`THREAD_BUSY`).
  - **Changes nobody kept:** a Mythra worktree with uncommitted changes, or a chat folder with
    files, goes only with the thread's own `discard: true`, which the confirm sends unless **Keep
    these threads** is ticked. Without it the engine refuses that thread (`INVALID_STATE`), and its
    project stays. A worktree branch with unmerged commits is kept and reported (`keptBranches`).
  - **Engine:** `cleanup.remove` (scope `host`, one command, claimed once; each target carries its
    `rev`) and the query `cleanup.preview`, capability `cleanup`, with wire fixtures. Core's
    `engine/cleanup/` (plan, preview, remove, folders, guard, removals): per thread it checks the
    rev, work going on and unkept changes, takes a `remove` Git-op lease on each folder it owns,
    closes idle runners (PLATFORM-028), deletes the folders (a worktree through the marker-checked
    `removeWorktree`; a chat folder with its links removed, never followed), then marks the thread
    and its sub-agents removed. Projects go last, only when none of their threads stays; a project's
    archived threads go with it. The chats project always stays. A thread in the project folder
    just leaves Mythra. Each item that stays is in `notRemoved` with a code and a reason; nothing is
    dropped silently. `GitPort.uncommitted` counts the changed files.
  - **No storage migration:** removal reuses the rows (a project's `state: "removed"`; a thread
    archived with `removedAt`). `threads.list` never lists a removed thread, its snapshot and topic
    answer `NOT_FOUND`, and every command that names it is refused, except the ones that end work.
  - **Imports (M7.1):** core exports `removedBefore(store, candidate)`: a project is matched by its
    resolved path (case-insensitive on Windows), a thread by `importedFrom`. The importer must ask it
    before creating anything and set `importedFrom` on what it imports (protocol.md §5.3b).
  - **Tests:** `packages/core/src/engine/cleanup.test.ts` (3, a real engine with Git and the fake
    provider):
    - the project folder, an untracked file and an edited one survive while the worktree goes;
      unkept changes are reported, kept without consent, and go with it; after a restart nothing is
      listed, unarchive answers `NOT_FOUND` and `removedBefore` matches the folder;
    - running work stays with `THREAD_BUSY`, nothing is stopped, a resend with the same id gets the
      stored answer; after Stop the thread, an archived one and the project all go;
    - a chat's folder is deleted without following a junction out of it, and the chats project
      stays.
  - **Shots** (dev:ui, 1280×800, light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\cleanup\`:
    `1-edit-mode`, `2-selection`, `3-confirm` (work going on and changes nobody kept) and
    `4-empty-after-remove` (Select all, then Remove). In dev:ui the removal deleted only the
    worktrees and chat folders Mythra made; both sample project folders were intact.
  - **Docs:** protocol.md (§4.3, §4.4, §5.3b Bulk cleanup, `Thread.removedAt`, the capability, §6),
    product.md (§2.1, §2.4, §2.22), layout.md, primitives.md (edit-mode rows, the Checkbox's mixed
    state) and keyboard.md.
  - **Left open:** a removed thread's snapshots and blobs stay until GC learns about removed
    projects (it visits ready ones only). A follow-up watching an idle thread that is then removed
    isn't re-evaluated until a turn ends, as with archive today. Stop-and-remove in one step isn't
    offered.
  - **`pnpm check`:** passed in 29.9 s (149 test files, 1255 tests, 1 skipped).

- **@ file mentions (M3.29 ticked; 2026-12-20, branch `t3/composer-file-mentions`):** how a message
  points the agent at a file, in place of 1.x's Files tab (decisions/0010).
  - **What you see:** `@` at the start of a word in the message box opens a menu of files over the
    box. It lists the folder the thread works in, or for a new thread its project's tracked files; a
    new chat has none. Typing filters it, best match first. ↑/↓ move, Enter or Tab picks, Esc closes,
    and a click picks. A pick puts `@path` in the text (`@"path"` when it has a space) and draws it as
    a quiet chip. The picker shows only when the engine reports `fileMentions`.
  - **How a mention reaches the agent:** as text, in the message as typed. There's no `TurnInput` or
    draft field, and **no schema migration**.
    - **Claude** reads each mentioned file into the turn itself (**CLAUDE-075**). Recorded live with
      Haiku: two files, one in a folder with a space in its name, were answered from their contents
      with no tool. A probe with an image attached did the same. A message that starts with a path is
      sent `client_composed` (CLAUDE-013), which turns the reading off; there the model reads the
      files with its tools.
    - **Codex** gets `@path` in its one text input and opens the file itself. Its `mention` input
      names apps and plugins, never files (**CODEX-061**). No live Codex turn was run, because a short
      session can interrupt the user's background memory jobs.
  - **Engine:** query `files.search` (`{ threadId }` or `{ projectId }`, a query, a limit up to 100)
    and capability `fileMentions`, with a wire fixture. Core's `files/` (search, rank, walk) and
    `@mythra/git`'s `listFiles` do the work:
    - **In Git:** `ls-files --cached --others --exclude-standard`, so the ignore rules apply, capped at
      50,000 files and 8 MiB of output. If finding the untracked files is too slow, the index is
      listed alone. A new thread's project lists only its tracked files, since the thread starts in a
      new worktree from HEAD.
    - **Elsewhere** (a chat's folder, a folder project): a bounded walk that never follows or lists a
      link or junction and skips `.git`, `node_modules`, `target` and the like.
    - **Never outside the folder:** each returned path's real path must be a file inside the folder's
      real path, because Git lists files through a junction and a link by its own name (**GIT-025**).
    - **Refused:** the chats project (its folder holds every chat's folder), and a removed project or
      worktree.
    - Each folder's listing is kept 10 s, for up to 16 folders.
  - **Specs:** protocol.md §2, §4.4 and §5.5b; keyboard.md › Composer; screens.md › Composer.
  - **Tests:**
    - `core/files/files.test.ts` (4):
      - the ignore rules: tracked, untracked, ignored `dist/` and `.env`, a deleted tracked file;
      - a junction and a file link to an outside folder are never returned, in Git or in a walked
        folder;
      - a chat lists its own folder, and the chats folder is refused;
      - the ranking.
    - `provider-claude/mentions.test.ts` (2): the adapter sends mentions as typed and not composed (the
      fake CLI now reports the flag), and the recording.
    - `provider-codex/mentions.test.ts` (1): one text input, no `mention` item.
    - Web: `mentions/tokens.test.ts` (4), and a `Composer.test.tsx` case: Esc closes, Enter picks
      instead of sending, and the next Enter sends. The fake engine's hello now takes a capability list
      (`FAKE_CAPABILITIES`).
  - **Found, not fixed here:** with `ephemeral: true` (CLAUDE-074), Claude Code 2.1.346 still makes an
    empty `~/.claude/projects/<folder>/memory/` folder for each working folder. The recording and the
    probe each left one (deleted). One-off sessions (titles, Find run command) probably do the same.
    Worth a look under CLAUDE-074.
  - **Limits:**
    - Only mentions picked in this box are drawn as chips, remembered while the app runs. A sent
      message shows `@path` as plain text in the timeline.
    - A steer's mentions weren't recorded, so whether Claude reads them in is unchecked.
    - OpenRouter (M3.25) and Cursor (M3.26) were merged to main after this branch's base. OpenRouter
      goes through Codex, so CODEX-061 covers it. Cursor's adapter wasn't checked here; it gets the same
      text.
  - **Shots** (dev:ui, light and dark, 1280 and 1920) are in
    `%LOCALAPPDATA%\mythra-dev\shots\mentions\`:
    - `thread-picker`: `@theme` in a thread, with the second file active;
    - `thread-chips`: two picked mentions, one with a space in its path;
    - `new-thread-picker`: a new thread's tracked files.
  - **`pnpm check`:** passed in 25.0 s (144 test files, 1200 tests, 1 skipped).

- **A checkout lease holds while sub-agents work (M3.31 ticked; 2026-12-21, branch
  `t3/hold-lease-while-subagents-work`):** a bug fix found by M3.28 (lifecycle.md §6).
  - **Root cause:** the reducer was right (L2 adds a member turn, L3 removes one, L4 frees with the
    last); the engine lost the members. `checkout_leases` stored only their count, and
    `leaseState(row, own)` rebuilt the ids as `[own.turnId]` for the group's own thread. So the
    parent's own turn ending freed the lease whatever its `shared` sub-agents were doing, and a
    sub-agent's own release was never among the rebuilt ids. Seen in dev:ui since M3.28: "Plan the
    2.1 release" read `free` while "Draft the release notes" worked there. The parent's post-run
    checks then took the checkout under the sub-agent (I-K3), another thread's turn started there
    at once (I-L1), and Keep could run.
  - **Fix:** schema **v8** (`v8-lease-members.ts`) adds `checkout_leases.member_ids`, the JSON array
    of a turn group's member turn ids (`[]` for a check run or Git op, whose one holder is
    `writer_ref`). `applyLease` stores the reducer's members and `leaseState(row)` reads them back;
    the `own` parameter is gone (`actor.ts` acquire, `turns.ts` `leaveGroup` release). The reducer
    is unchanged. New invariant **I-L6**; lifecycle.md L2, L3 and §10.4 and protocol.md (Keep, Undo)
    say so.
  - **Every caller that asks whether the checkout is free:**
    - `heldByOwnGroup(lease, threadId)` (`engine/leases.ts`, exported from core): the thread's own
      group holds the checkout, which, with no turn of the thread's own going, means a sub-agent at
      work. Its callers answer `THREAD_BUSY` ("a sub-agent is still working in this checkout");
      another thread's group stays `LEASE_BUSY`.
    - `acquireGitOp` (`git-ops.ts`) asks it, so Keep, Undo and Redo, `checkout.remove` and bulk
      cleanup all refuse the same way.
    - Checks (`check-plan.ts`, K1): `checks.run` is refused. Post-run checks are skipped then, as K1
      skips them under any held lease; the parent's child-wake turn runs them on the final tree when
      it ends.
    - Undo's `busyReason` (`undo/plan.ts`) drops M3.28's workaround (asking the threads sharing the
      checkout directly) and reads the lease: its own group is `subagent`, any other holder `busy`.
    - Cleanup's `blockedReason` (`cleanup/plan.ts`) reads `leaseState` instead of its own query
      (same answers).
    - The Receipt's action bar (`apps/web/src/receipt/keep.ts`, `Actions.tsx`, `ReceiptPage.tsx`)
      now reads the checkout's lease: while it's held, Keep, Mark reviewed and Discard wait, with the
      reason (a sub-agent at work here, another thread's agent, checks, a Git op, or a writer from
      before a restart).
    - Unchanged, now reading the fixed row: feature leases (a check run's `acquireCheck`, Run
      sessions and terminals) and hand off (which refuses while children run, before its lease
      check).
    - **For Land (M4.8):** take the checkout through core's `acquireGitOp` (`THREAD_BUSY` under the
      thread's own sub-agent), or, through a feature lease (refused `busy` with the lease), ask
      `heldByOwnGroup(reply.lease, threadId)`.
  - **Restart and recovery:** the members are stored, so a restart reads them. Recovery (§10.4)
    frees a held lease whose recorded process isn't verified alive, members and all, then ends the
    live turns `interrupted`, so a member whose turn died with the engine never holds the checkout.
    A crashed sub-agent's turn (`failed`, `crash`) leaves the group like any other.
  - **Tests:** `apps/engine/src/mcp/lease-group.test.ts` (3; the MCP fixture with the fake provider
    and Git):
    - the parent's turn ends while its shared sub-agent works: the row stays `held` with the
      sub-agent's turn; Keep, `checks.run` and `turn.undo` get `THREAD_BUSY`, the preview says
      `subagent`, and the parent's post-run checks never start; once the sub-agent and the wake turn
      end, the lease is free and checks, Keep and Undo go through;
    - another thread's turn in the same folder waits for the lease; the sub-agent's provider dies,
      its turn fails, and the waiting turn gets the checkout;
    - a restart in the middle reads the stored members (Keep still `THREAD_BUSY`); recovery ends the
      sub-agent's turn `interrupted` and frees the lease; Keep then goes through.
    - Without the fix (v8 in place, the old `leaseState`) all three fail: a parent check run takes
      the lease under the sub-agent, the other thread's turn runs at once, and the lease reads `free`
      before the restart.
    - `lease.test.ts` gains reducer rows (the parent ends first, the parent's next turn joins its
      child, the child is the last member, another thread waits, a Git op is refused under a child);
      `keep.test.ts` gains the lease reasons. M3.28's sub-agent test in `undo.test.ts` is folded into
      the first test above.
  - **Seen in dev:ui:** "Plan the 2.1 release" now reads `held` by its own group, with "Draft the
    release notes"'s turn as its one member, and its Receipt says "A sub-agent is still working in
    this checkout". Shots (1280×800, light and dark) are in
    `%LOCALAPPDATA%\mythra-dev\shots\lease-group\`.
  - **Migration:** **v8**, additive (one column, default `[]`). The 1.x import branch may also take
    v8; whichever merges second renumbers.
  - **Limits:** the lease row records one provider process (the last member's `writeBegin`), so
    recovery can't quarantine a group whose surviving process is another member's; today's adapter
    records none, so recovery always frees. A shared sub-agent's own thread asking for Keep or checks
    under its parent's group gets `LEASE_BUSY`, not `THREAD_BUSY` (Undo refuses child threads).
  - **`pnpm check`:** passed in 28.0 s (150 test files, 1262 tests, 1 skipped).

- **Import 1.x on first run (M7.1 ticked; 2026-12-21, branch `t3/import-1x-data-first-run`;
  decisions/0010):** on its first start the engine brings over 1.x's projects, chats and threads with
  their history, and only ever reads 1.x's data.
  - **What you see:** 1.x's projects in the sidebar with their threads, its chats under Chats, its
    archived threads archived; a project whose folder is gone is listed as missing. An imported
    thread opens with a note ("Brought over from Mythra Code 1.x.") that says whether Claude Code
    picks the conversation up, or the agent starts fresh and the history is for reading, or only the
    title came over. The history shows as completed turns: messages, reasoning, and tools grouped
    under "Worked for …". **Settings › Mythra 1.x** (palette: "import", "old data", "1.x",
    "history"): the import's status with **Import again**, what's been brought over, 1.x's data
    folder, the last run's counts, what wasn't brought over and why, and what stays with 1.x.
  - **Reading 1.x (`packages/import-v1`, a leaf with no workspace imports; new depcruise rule):** in
    a worker thread, SQLite's backup API copies `openkiwi.sqlite3` into `<dataDir>/import/` under one
    read transaction. A closed database is opened `immutable=1` and a running one read-only, so no
    file appears beside 1.x's data (PLATFORM-034). A first query tells a lock from damage, because
    `backup()` loses SQLite's error code (PLATFORM-035). The copy is checked (`quick_check`,
    `app_state`), read, and deleted when the run ends. The index follows 1.x's own rules: worktree
    projects fold into their source project; threads come from `knownThreads`, `archivedThreads`
    and transcripts no list names, placed through `threadWorktrees`, `threadProjects` and the cwd;
    threads in 1.x's `normal-chats` are chats; sub-agents (`parentThreadId`, `threadSource`,
    `childAgentLinks`) and threads outside any project are skipped. Transcripts follow 1.x's
    legacy-row-or-chunks rule and `timelineOrder`.
  - **Writing (core `import/`):** each project and each thread in its own transaction on the global
    lane, so commands interleave and a stop leaves whole items. A thread gets a task, a checkout (the
    project's folder checkout, or a chat's own `conversationOnly` checkout whose folder is made at
    its first run), a binding resolved like a new thread's (1.x's model where the provider is the
    same), its note, and its turns and items (rows, no change records). Projects come in untrusted.
  - **Once, and never twice:** an `imports` row per run (the v1 schema's table), written before
    `attach` returns. The automatic run happens only when no row exists; a run cut off by a stop is
    marked `interrupted` on the next start and isn't restarted by itself. Every project and thread
    records `importedFrom` (`v1:<1.x id>`): threads already here are skipped, and a project is found
    by `importedFrom` (so a later relink can't duplicate it) or by its folder, and reused.
  - **Removals stay removed:** the importer asks `removedBefore` (M3.30) before it makes any project,
    chat or thread, and for each one imported before; a removed project's threads are skipped as
    `projectRemoved`. Nothing is restored.
  - **Resume:** a Claude thread keeps `providerSession` only when it ran in its project's own folder,
    that folder is the 2.0 project's and is there, and its history has a reply. A session Claude no
    longer has falls back to a fresh one (`resumeFailed`). Codex, OpenRouter, LM Studio and Cursor
    threads, chats (their folder changes) and 1.x worktree threads start fresh.
  - **Migration v9** (`imports`; v8 is M3.31's): an expression index on the threads'
    `importedFrom`, for the per-thread lookups. The v1 schema's `import_map` table stays unused: the
    source id lives on the entity, where `removedBefore` reads it.
  - **Wire:** capability `oldData`, topic `oldData` (`{status: OldDataStatus}`, entity
    `oldDataStatus`), command `oldData.import` (`{started}`; `INVALID_STATE` when 1.x's data isn't
    there), `importedFrom` on Project and Thread, with fixtures for the topic and the command. The
    client keeps the status as a singleton; the sidebar re-reads threads when the imported counts
    change (`useImportRefresh`). The desktop bundle builds the reading thread as
    `import-v1-worker.mjs`.
  - **Dry run on the real 1.x data** (backup-API copies in the scratch folder, deleted after; counts
    only): 158 MB, its WAL present, so the live path ran. Copy and index 0.7 s. 30 projects (every
    folder there) and 126 threads: 79 in projects and 47 chats; 63 Claude, 61 Codex, 2 OpenRouter;
    59 archived. Skipped: 318 sub-agent threads, 4 outside any project. 63 Claude transcripts read,
    none failed: 42,249 entries (880 user messages, 8,179 replies, 32,751 tools, 354 reasoning, 85
    notes), nothing dropped. A full import into a throwaway engine took 3.2 s and added 30 projects,
    47 chats and 79 threads (880 turns, 42,375 items); 42 threads resumable, 63 without history
    (Codex and OpenRouter), none unreadable, no engine errors. Left with 1.x: 716 checkpoints, 4
    drafts. 1.x's folder listing and the database's and WAL's modified times didn't change.
  - **Tests:**
    - `packages/import-v1/src/snapshot.test.ts` (4): a closed database copies with the same bytes
      and no file made beside it; with 1.x running, WAL-only data is copied and the database and WAL
      are unchanged; locked → `locked`, damaged → `corrupt`, another program's database → `notV1`,
      absent → `missing`, and no copy is left.
    - `packages/import-v1/src/read.test.ts` (3): placement (chat, project, 1.x worktree, archived,
      a transcript no list names; sub-agent and no-project skipped; left-behind counts), transcripts
      (legacy row or chunks, order, a deleted transcript), and the worker reader deleting its copy.
    - `packages/core/src/import/import.test.ts` (3, a real engine): it runs once by itself, a chat
      lands in the chats project, a Claude thread keeps its session, the history is one completed
      turn (note, user, tool, reply), 1.x's file has the same bytes and no new file beside it, a
      restart doesn't run it again and Import again adds nothing; after `cleanup.remove` of a
      thread, a chat and a project with its thread, Import again adds nothing and counts them as
      removed; a damaged database fails with "damaged" and the engine still works.
  - **Shots** (dev:ui with a synthetic 1.x folder, 1366×900, light and dark) in
    `%LOCALAPPDATA%\mythra-dev\shots\import\`: `old-data-*` (Settings › Mythra 1.x after the
    first-run import) and `imported-thread-*` (an imported Claude thread).
  - **Docs:** protocol.md (the capability, topic, entity type and command, `importedFrom` on Project
    and Thread, §5.3b's hook, new §5.3c), product.md §2.23, and PLATFORM-034 and PLATFORM-035 in
    platform.md.
  - **Left open:**
    - PLAN §4's old-data cleanup (show the old data's size; move it to the Trash with the keychain
      entries and the private codex-home) isn't built, because this item must never change 1.x's
      data. It needs an item of its own.
    - Images come over as a count. Codex threads come over with their titles only: Codex kept their
      history in its own files.
    - Imported turns take the thread's last 1.x activity as their time; a turn 1.x recorded no
      duration for shows "Worked for 0s".
    - Resuming an imported Claude session wasn't tried live (paid). If Claude no longer has the
      session, the fresh-session fallback runs, and the note's "picks this conversation up" is wrong
      for that thread.
    - A chat's files in 1.x's `normal-chats` stay there; the 2.0 chat gets a new, empty folder.
  - **`pnpm check`:** passed in 27.8 s after merging main (157 test files, 1288 tests, 1 skipped).

- **Land (M4.8 ticked; 2026-12-21, branch `t3/receipt-land-button`; decisions/0010):** one Land
  button on a kept attempt's Receipt, with two choices: "Merge into my branch" and "Push and open a
  pull request" (via `gh`).
  - **What you see:**
    - The kept attempt's action bar gets **Land**. Its dialog shows the route (`mythra/<slug>` →
      `main`, or → `origin/main` on `acme/web`) and the two choices. A choice that can't run is shown
      dimmed with the reason ("This project has no remote to push to.", gh missing or signed out,
      "main already has everything in this attempt."), and screen readers hear "Unavailable:". It
      also shows the checks that run first and the files that would conflict. The start button says
      what it does ("Merge into main", "Push and open pull request").
    - While Land runs, the Receipt's Land section shows the step (checks, merge, push, pull request).
    - When it's done, the section shows the outcome: "Landed in main as abc1234." with the
      retention inventory (Removed: the worktree folder and the space freed, the branch; Kept: the
      remote branch, the pull request, snapshots, the thread and its transcript). For a pull request
      it says "Pull request #1 is open on acme/web. Once it's merged, main updates here.", with
      **Open pull request** and **Check pull request**.
    - After a conflict: "Both change" lists the files, and **Hand to the agent** (the key button)
      sends the agent a brief to merge the target in and resolve them.
  - **Engine** (`packages/core/src/land/`; `land.preview`, `land.start`, `land.refresh`; capability
    `land`; `Thread.land` is a `LandRecord`):
    - **Merge:** the merge is planned in memory (`merge-tree --write-tree`); a conflict stops it
      there. Otherwise it makes the merge commit when the target moved on, runs the project's
      approved checks on exactly that tree, then fast-forwards the target, in its folder or by
      compare-and-set `update-ref`. Last come cleanup and the inventory.
    - **PR:** the same, against the fetched upstream base. Then the push, with an exact lease, and
      `gh pr create`. Each has its intent recorded first.
    - **`land.refresh`** runs when the thread is opened (one look per mount, and only for a Land
      that's waiting on GitHub) or from **Check pull request**. Nothing polls. A merged pull request
      fast-forwards the local base (never a reset; skipped with the reason otherwise), then cleanup
      runs.
    - **Cleanup** removes the worktree and branch only when nothing is uncommitted, the branch is
      merged (an ancestor, or its work landed by rebase via `git cherry` or by squash via a tree
      compare) and Land holds the checkout's Git-op lease (by resolved path). Nothing may be queued
      there and no Run session or terminal may be open; otherwise both stay, with the reason.
  - **Never twice for one click:**
    - The UI locks after the first click.
    - The command's receipt and in-flight join mean the same `cmd.id` never runs twice, and the
      Land's id comes from it.
    - `expectRev` and `previewId` must still match (`REVISION_CONFLICT`, `STALE_SOURCE`).
    - The claim is one actor step that refuses a running Land and takes the Git-op lease by
      compare-and-set (`acquireGitOp`).
    - The push and the pull request each have an intent written before they run.
    - A timeout records `unknown`. Recovery turns `intent` into `unknown` and never redoes it, and
      `land.refresh` only looks it up.
    - gh's "already exists" reuses that pull request (**GIT-026**, new in `docs/providers/git.md`).
  - **Sub-agents** (after M3.31): Land's precondition reads the lease. `heldByOwnGroup` refuses
    with `THREAD_BUSY`, and another holder gets `LEASE_BUSY`. The claim and the target folder's
    hold go through `acquireGitOp`. No separate sub-agent guard.
  - **gh:**
    - Run from PATH with prompts and update checks off, and a time limit on every call.
    - If it's missing, signed out or the remote isn't GitHub, only the pull request choice is
      unavailable, with gh's reason. Merge still works.
    - Mythra never runs `gh auth login` and never changes gh's or Git's config.
    - Tests and dev:ui use a fake `gh` (`apps/engine/src/dev/fake-gh.ts`) and throwaway local bare
      repos behind a GitHub URL.
  - **Engine stop:** a drain that waits (an update) counts a running Land as work and lets it finish
    (`EngineActivity.runningLands`, E9 and the idle condition). Closing stops it at its next step
    (`interrupted`; `drainLands`). Recovery turns a `checking` or `landing` Land into `interrupted`.
  - **Migration:** none (the Land record lives in the thread document); the next free number is v10.
  - **Tests:**
    - `packages/git/src/land.test.ts` (7): conflict planning changes nothing; a clean merge's commit;
      fast-forward in a folder keeps unrelated edits and refuses over others; squash and rebase count
      as merged and cleanup removes them; unmerged work stays; push once with an exact lease; gh
      missing or signed out, and "already exists".
    - `apps/engine/src/features/land.test.ts` (4):
      - A conflict leaves every ref and both folders' HEAD, index and status identical.
      - A failing check stops it with main untouched; then it lands and cleans up while the engine
        drains. With the old "draining stops Land" guard this ends `interrupted`.
      - A double click (with a resend) gives one push in the bare repo's reflog and one
        `pr create`. A squash merge on the remote then fast-forwards main and removes the attempt.
      - Cleanup keeps the attempt under a terminal's lease or with uncommitted work, and says why.
    - `apps/web/src/receipt/Land.test.tsx` (3) and `land.test.ts` (2):
      - A double click sends one `land.start`. Without the lock it sends two.
      - A refusal shows the engine's reason.
      - The pull request choice shows gh's reason.
      - The button is never offered twice for one commit, and the thread only looks when it can
        learn something.
  - **dev:ui:**
    - `pnpm dev:ui --port <n>` (or `MYTHRA_DEV_UI_PORT`) runs a second dev UI beside another
      agent's on 5173.
    - The seed gives acme-web an `origin` (a local bare repo behind `github.com/acme/web`) and adds
      five Land scenes: landed, a conflict, a pull request open, billing-api with no remote, and one
      ready to land.
  - **Shots** (1280×800 and 1920×1080, light and dark) are in `%LOCALAPPDATA%\mythra-dev\shots\land\`:
    `ready-*`, `dialog-*`, `dialog-no-remote-*`, `conflict-*`, `pr-open-*`, `landed-*`.
  - **Also touched:**
    - `checks.ts` and `check-plan.ts`: Land's checks run under its own lease (`held`).
    - `compose.ts`: a `land` test seam.
    - `http.ts` and `vite.config.ts`: the dev port.
    - `engine/activity.ts`.
    - The PLAN §2 Land line now matches decisions/0010, in its own commit.
  - **Left open:**
    - No Land-specific sub-agent test: M3.31's `lease-group.test.ts` covers `acquireGitOp`'s
      `THREAD_BUSY`, which Land uses.
    - `checks.ts` is at 438 lines (warns).
    - Squash or rebase landing into the local branch isn't offered (decisions/0010 has two choices).
    - Remote branches are never deleted.
  - **`pnpm check`:** passed in 31.4 s after merging main twice (161 test files, 1305 tests, 1 skipped).

- **Remove the 1.x importer (M3.33 ticked; 2026-12-21, branch `t3/remove-v1-importer`;
  decisions/0011):** 2.0 brings nothing over from 1.x. It starts empty, and 1.x's data stays where
  1.x keeps it.
  - **Removed:**
    - `packages/import-v1` (the reader, its worker and its test fixtures) and core's `import/` (the
      run, the writer, the status and the first-run trigger).
    - The engine's wiring: `oldData` in `createEngine`, `startComposedEngine` and `main.ts` (with the
      `import-v1-worker.mjs` `workerUrl`), the desktop bundle's `import-v1-worker` entry, the dev UI's
      sample 1.x folder (`v1-sample.ts`), and the depcruise rule `import-v1-imports-only-protocol`.
    - The wire surface: capability `oldData`, topic `oldData`, entity type `oldDataStatus`
      (`OldDataStatus` and its parts), command `oldData.import` and their two fixtures, and
      `importedFrom` on Project and Thread. The client's `oldData` snapshot field, singleton and
      `selectOldDataStatus` went too.
    - Settings › Mythra 1.x (`OldData.tsx`, `useOldData`, its section and palette words) and the
      sidebar's `useImportRefresh`. The "Brought over from Mythra Code 1.x" note was a notice item
      the importer wrote, so no new thread gets one; no UI code was specific to it.
    - Bulk cleanup's import hook: `removedBefore` and `ImportCandidate` (`engine/cleanup/removals.ts`).
      Cleanup itself never called it; its test lost only the two `removedBefore` assertions.
    - Leftovers: `chatFolderPath` folded back into `makeChatFolder`, and the harness's `oldData`
      option.
  - **Quirks:** PLATFORM-034, 035 and 036 are obsolete, not deleted. No registry has gaps in its IDs,
    and these are named in this file and in commit messages. Nothing else does what they're about:
    the store's backups use `VACUUM INTO`, not `backup()`, and the only read-only open is of the
    engine's own database.
  - **Migrations stay forward-only.** v9 (`imports`, the index on `importedFrom`) stays in the list
    unchanged, so the beta's v9 database is never ahead of the code. **Migration v10**
    (`drop_imports`) removes what only the importer used:
    - `importedFrom` from project and thread documents, since a doc holds its entity as the protocol
      schema shapes it;
    - v9's index, which cost a JSON extract on every thread write;
    - v1's `imports` and `import_map` tables.

    What an import brought in stays: those projects, threads and their history are the user's, and
    bulk cleanup removes them like any other.
  - **A v9 database opens like any older one:** the store copies it first
    (`backups/mythra.db.<stamp>.v9.bak`), then runs v10 in one transaction. If v10 fails, it rolls
    back and the copy stays.
  - **No protocol bump:** removing a capability, topic, command and entity type would bump N
    (protocol.md §2). But this surface never shipped in a release, the engine and the UI ship in one
    build, and no remote client (M6) exists yet. Receivers ignore unknown fields anyway.
  - **Tests:** `packages/core/src/store/migrate.test.ts`, "opens a v9 database the 1.x import ran
    on". A v9 database with an imported project and thread, an `imports` row and an `import_map` row
    opens at the current version with a v9 backup, without the tables or the index, and with both
    rows minus `importedFrom`. It fails if v10 skips a document. Gone: `import.test.ts` (3),
    `read.test.ts` (3), `snapshot.test.ts` (4, and 1 skipped), and the fixture test's cases for
    `oldData.import` and the `oldData` topic: 13 tests and about 1.7 s of worker time. The suite's
    wall time on this PC moved within its noise (base 38.9 s and 32.0 s, this branch 31.3 s and
    32.2 s, back to back).
  - **Docs:** protocol.md (the capability, entity type, topic, command, both `importedFrom` fields,
    §5.3b's import bullet and §5.3c), product.md (§2.23, and the import in §2.21, §2.22 and the Alpha
    1 table), platform.md (the three quirks) and README.md's package list. PLAN.md's approved test
    list strikes the importer test, in its own commit.
  - **Left open:**
    - The beta's state folder keeps the empty `import/` folder the importer made its copy in. No copy
      is left in it on this PC, and nothing deletes the folder.
    - If M3.32 also adds a migration, whichever merges second renumbers.
    - The release notes (M7.7) still have to say that 2.0 starts empty and 1.x keeps its data.
  - **`pnpm check`:** passed in 31.8 s (158 test files, 1294 tests, 1 skipped); the base had 161
    files and 1305 tests, 2 skipped.

- **M3.32 API-key billing for Claude and Codex (2026-12-21, branch
  `t3/api-key-billing-claude-codex`; decisions/0011):**
  - **The choice:** `settings.providers.<id>.billing` is `subscription` (absent, the default) or
    `apiKey`. It's a field in the settings document, so there's no migration. Each detection and
    each session gets the choice (`DetectContext.billing`, `OpenOptions.billing`). A change
    re-detects that provider once `settings.update` commits (`billing-choice.ts`). Bindings capture
    the billing at each send. The runner keys a live session on billing and auth fingerprint, and
    opens it with the turn's own binding, so a running turn keeps the billing it started with and
    the next turn opens a session on the new one. `ProviderInfo` gains `billingOptions` (`selected`,
    `signInLabel`), and `ProviderKeyInfo` gains `rejected`.
  - **The keys:** each has its own keychain entry under the build's service, `claude-api-key` and
    `codex-api-key` (`@mythra/voice`: `readProviderKey`, `saveProviderKey`), apart from the
    dictation key OpenRouter shares. `providers.setKey|clearKey` for Claude and Codex are served by
    `features/provider-keys.ts`, and re-detect that provider after the command commits. The key is
    never in a reply, a row, an event or a log line.
  - **Claude** (CLAUDE-076, 077): only on API key, the saved key goes in as `ANTHROPIC_API_KEY`,
    with `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` so the agent's commands, hooks and MCP servers don't
    get it. An inherited key is dropped under either billing. No `--bare` or `apiKeyHelper` is
    needed. The process reports `apiKeySource: "ANTHROPIC_API_KEY"`, `tokenSource: "claude.ai"`
    and no plan. A sign-in that would pay instead is refused (`keyNotUsed`) before any content. The
    scrub starts Claude Code in Ask whatever was asked, so the permission callback keeps the modes
    and emulates Auto-edit for files inside the folder. Only the five aliases are listed on a key,
    so the pricing table gains Claude's aliases.
  - **Codex** (CODEX-062, 063, 064): `createCodexBillingAdapter` keeps the sign-in adapter as it
    was. A keyed app-server process has `MYTHRA_OPENAI_API_KEY` in its environment, and each
    thread's config names `mythra-openai` at OpenAI's Responses API. Mythra never runs `codex
    login` and never touches `auth.json` or `config.toml`. Commands see the key blank, ChatGPT
    connectors, remote plugins and memory generation are off, and the thread reports
    `modelProvider: "mythra-openai"`. `account/read` still reports the home's sign-in, so the auth
    is the key's hash. A resume moves a thread between the two providers. A thread opened on
    another provider is refused before `turn/start`, and every billed request checks that the key
    is still the session's.
  - **States:** no key gives "Needs your … API key" (`needsSetup`), and nothing starts. A key the
    provider refuses (a free `GET` of its model list answering 401 or 403) gives "Key rejected".
    Neither falls back to the other billing. On the key, cost estimates and spending limits apply
    and plan limits aren't read.
  - **UI:** Settings › Providers has a "Who pays" control under Claude and Codex, read from
    `billingOptions`. Choosing API key with no key saved asks for the key first and switches only
    once it's saved. Going back to the sign-in is one click. The key row shows Saved or Rejected,
    with Replace and Remove, and says "Not in use" while the sign-in pays. The provider row says
    "Billed to your … API key". The model picker's group already names who pays ("Codex · API
    key").
  - **Live runs:** no API-key calls were made. The Claude spike used the CLI as signed in on this
    PC, with a fake key. A proxy refused every outside connection and `ANTHROPIC_BASE_URL` pointed at
    a local stand-in for the Messages API, so nothing was billed. Codex ran in a throwaway
    `CODEX_HOME` with a decoy key against a loopback stand-in (`scripts/record-openai-key.ts`).
    Before and after, `~/.codex/config.toml` and `auth.json` had the same SHA-256 checksums. No test
    sessions were left in either history.
  - **Tests:** 21 new, in four new files plus additions:
    - `provider-claude/src/api-key.test.ts` (7);
    - `provider-codex/src/openai/openai-key.test.ts` (7);
    - core `billing-switch.test.ts` (2);
    - `apps/engine/src/provider-keys.test.ts` (1);
    - one Settings UI test, a billing row and two pricing rows.

    Checked failing without the fix:
    - Claude: an ambient key survived, an open with no key saved started anyway (a silent
      fallback), and a command printed the key;
    - Codex: the routing params, the needs-key fallback, the provider refusal and the resume;
    - core: a switch failed the next turn, or re-billed a running one;
    - UI: billing switched before the key was saved.
  - **Shots** (1280×800, light and dark) are in `%LOCALAPPDATA%\mythra-dev\shots\api-keys\`:
    - `providers`;
    - `claude-asks-for-key`;
    - `claude-key-rejected`;
    - `claude-needs-key`;
    - `codex-key-not-in-use`;
    - `picker`;
    - `picker-claude-needs-key`.

    The dev UI's Claude and Codex slots offer the choice (`dev/billing-slot.ts`). Codex starts on a
    saved dev key, as the harness billed it before.
  - **Left open:**
    - Unverified: whether encrypted reasoning carried across billings is accepted (CODEX-064).
    - Bash still asks under Auto-edit on a Claude key (CLAUDE-077).
    - OpenRouter doesn't report `rejected` yet.
    - `runner.ts` is at 409 lines (it was 404, and warns).
  - **`pnpm check`:** passed in 31.8 s (162 test files, 1315 tests, 1 skipped).

- **M3.34 API-key follow-ups (2026-12-21, branch `t3/api-key-permissions-openrouter-credits`;
  decisions/0011):**
  - **Full access and Edit files on a Claude key** (CLAUDE-077, rewritten). A second spike started
    the installed Claude Code (CLI 2.1.346, SDK 0.3.353) through the SDK with a decoy key, a
    throwaway `CLAUDE_CONFIG_DIR`, a stand-in for the Messages API and a proxy refusing every outside
    connection. It ran the same 42 scripted calls in ten cases, sub-agents (foreground and
    background), an MCP tool and protected paths included:
    - With the subprocess scrub, Claude Code starts in its default mode, so in every mode 32 calls
      reached the permission callback: before this item, Full access on a key went through
      Mythra's callback for each call, and Edit files asked for everything but in-folder edits.
    - A `setPermissionMode` after `initialize` is honored with the scrub still on: Full access then
      sends no call to the callback and Edit files sends exactly the 16 it sends on a sign-in,
      while commands still see `KEY=[]`.
    - `apiKeyHelper` keeps the mode too, but the helper must read the key from a place any command
      can read, and the key goes out as `authorization` as well, so it wasn't used.

    So on a key the adapter asks for the mode again after `initialize` (`takeMode`) and keeps it
    only when the answer names it; otherwise the emulation stays. The key stays in the CLI's
    environment only and is never written to disk. The record is
    `fixtures/claude/permissions-on-key.json` (no key text, no user paths), and the recorder is kept
    opt-in (`MYTHRA_RECORD=1 node packages/provider-claude/src/live/record-permissions.ts`).
  - **OpenRouter "Key rejected"** (OPENROUTER-009): detection asks the free `GET /api/v1/key` beside
    the model list. A 401 or 403 there, or a refused `/models/user`, gives `apiKey.rejected` with
    status `error`, even while a kept model list answers. Settings and the picker word it as they
    do for Claude and Codex. Any other failure of `/key` changes nothing.
  - **OpenRouter credits on the Usage page** (OPENROUTER-009): the adapter's credits source reads
    `/key` (`limit`, `limit_remaining`, `limit_reset`) and `/credits` (`total_credits`,
    `total_usage`), and reports the lower of the key limit's remainder and the account's balance,
    and which it is.
    - `/key` must answer, or the read fails; `/credits` refused (an organization member's key)
      leaves the key's limit as the only bound.
    - Wire, additive: entity `providerCredits` (id: the provider; `remainingUsd` null when the read
      failed), `credits` in the usage topic's snapshot, `capabilities.credits`, and the command
      `usage.refreshCredits` (host scope, like `providers.refresh`).
    - Engine (`features/credits.ts`): reads when the Usage page asks, after each turn on that
      provider ends (core's new `providerTurnEnded` hook, once per turn), and after the key
      changes. One read per provider at a time; asks during a read share one more read after it. No
      timers. A failed read publishes `remainingUsd: null`; a provider that isn't ready shows
      nothing.
    - UI: Usage lists "$12.50 in credits left", "$4.25 left on this key's limit · resets monthly",
      "No credits left" (in the accent) or "Credits unavailable" above the plans, for each ready
      provider with `capabilities.credits`; it never reads a provider name. The page asks for a
      read when it opens.
  - **Tests:** 9 new (2 new files):
    - `provider-claude/src/api-key.test.ts` (3): Full access on a key asks nothing while its
      command prints `KEY=[]`; Edit files on a key asks exactly what it asks on a sign-in; a CLI
      that keeps the default mode still gets nothing asked in Full access. The fake CLI now starts
      in the default mode when scrubbed, takes `set_permission_mode`, and its `modeAsks` scenario
      asks what the record says each mode asks.
    - `provider-codex/src/openrouter/key-credits.test.ts` (2), against a loopback stand-in.
    - `apps/engine/src/features/credits.test.ts` (2), through the engine and the fake provider.
    - `apps/web/src/usage/math.test.ts` (1) and the `usage.refreshCredits` protocol fixture (1).

    Checked failing without the fix:
    - Claude: Full access ran in `default`, and Edit files asked 10 more: `mkdir`, `touch`, `cp`,
      `rm`, `rmdir`, `sed -i`, `mkdir && touch`, `.env`, `src/.hidden/x.txt`, and the sub-agent's
      `mkdir`.
    - OpenRouter: a refused key was an error without `rejected` while a kept list answered.
    - Credits: no read followed a turn, and asks during a read started reads of their own.
  - **No real key and no paid call:** there is no 2.0 OpenRouter, Anthropic or OpenAI key on this PC,
    and the 1.x keychain entries weren't read. Only stand-ins answered. `~/.codex/config.toml` and
    `auth.json` had the same SHA-256 checksums before and after. No Claude or Codex session was
    left in either history; the spike folder is deleted.
  - **Shots** (1280×800, light and dark) are in `%LOCALAPPDATA%\mythra-dev\shots\api-keys-2\`:
    - `usage-credits`, `usage-limit`, `usage-down`: the Usage page with an account balance, a
      key limit, and a failed read;
    - `providers-rejected`: Settings › Providers with OpenRouter's key rejected;
    - `picker-rejected`: OpenRouter's models disabled in the picker. The reason, "Your OpenRouter API
      key was rejected. Replace it in Settings › Providers", is the hover title, which a headless shot
      doesn't draw; the shot script printed it.

    The dev UI's OpenRouter slot answers by the saved key's text (`dev/openrouter-slot.ts`):
    `bad…` is refused, `…limit…` has a key limit, `…down…` fails the read, anything else has a
    balance.
  - **Left open:**
    - Whether OpenRouter books a turn's cost before the read right after it is unverified; if it
      doesn't, the number catches up at the next read.
    - The Edit files emulation is still there for a CLI that won't take the mode.
    - `runner.ts` (409), `checks.ts` (438) and `parser.ts` (406) still warn on size.
  - **`pnpm check`:** passed in 36.6 s (164 test files, 1324 tests, 1 skipped).

- **M3.35 Usage history (2026-12-21, branch `t3/usage-history`; decisions/0012):**
  - **Research, before any code** (decisions/0012's two exceptions: provider logs read for numbers
    only; 1.x and T3 Code studied for how they collect and price, never for the look):
    - **1.x** kept a separate SQLite usage index: content-hash keys per request, file cursors
      checked by head and tail hashes, threaded workers, Codex `token_count` epochs and fork
      handling, unpriced models allowed, and ranges up to All time and Custom.
    - **T3 Code** keeps a JSON scan cache, keys Claude by `message.id:requestId` taking each
      count's largest value, prefers Codex's `token_usage_record`, scans on the main thread, offers
      24 hours and 7, 30 and 90 days only, prices from LiteLLM, shows unknown models at $0
      ("unpriced"), and has no OpenRouter and no project breakdown.
    - **Taken:** both key schemes and the largest-value merge; incremental cursors checked by a
      hash; worker threads (1.x); and beyond T3, project breakdowns, custom and all-time ranges,
      and "no price" instead of $0.
    - **This PC's records:** Claude Code's session logs (1,089 files, 8.6 GB, 243K lines with usage
      for about 119K requests; Claude Code deletes them after 30 days); Codex's rollouts (495
      `.jsonl`, 7.9 GB, and 327 `.jsonl.zst`, 2.5 GB compressed, 5.4 GB raw, one of them 1.3 GB);
      Cursor keeps nothing usable (CURSOR-024); OpenRouter's per-day API needs a provisioning key
      (OPENROUTER-010), so its requests come from Codex rollouts on Mythra's OpenRouter route and
      Mythra's own turns.
  - **The index** (migration 11, `v11-usage-history.ts`): `usage_history` (one row per request:
    time, provider, model, folder, session, input, output, cache read, cache write, 1-hour cache
    write, reasoning), `usage_history_folders` (folder → project), `usage_history_sessions` and
    `usage_history_files` (each log's cursor). No message text is stored. The scan runs in a pool of
    workers (`packages/usage/src/history/worker.ts`, bundled as `usage-worker.mjs`), biggest files
    first, committing every 4,000 rows; it starts 3 s after the engine, when a query finds it older
    than a minute, and 5 s after a provider turn ends, never blocks a command and is stopped on
    shutdown. A plain log resumes from its cursor, checked by a hash of the 64 bytes before it (a
    replaced file is read again from the start); a half-written last line waits for the next scan;
    a `.zst` archive is read whole when it changes.
  - **De-dup:** Claude requests by `message.id` + `requestId` (CLAUDE-078), Codex by response id or,
    in older rollouts, by each new running total (CODEX-065); copies merge by each count's largest
    value and the earliest time, so a resumed session or a log read again adds nothing. A fork's
    replay of its parent counts nothing (on this PC's logs that was 92 requests with no model). A
    Mythra turn whose provider session is in the logs is counted from the logs only; the rest come
    from Mythra's own records. Model rows add up aliases and dated ids under the pricing table's id.
  - **Measured** (i9-14900KF, NVMe): the first full scan through the engine took 10.5 s for 1,912
    logs (19.0 GB) and indexed 244,122 requests, about 119K from Claude Code and 125K from Codex
    (the workers alone took 6.0 s; discovery 166 ms; no malformed lines). A rescan of one grown
    log took 205 ms. `usage.history` answered in 0.56 s for 30 days by day,
    0.80 s for all time by week and 0.83 s for all time by day (285 groups).
  - **Wire, additive:** capability `usageHistory`, query `usage.history` (presets today, 7/30/90
    days, this and last month, this year, all time, or any from–to; by day, week from Monday, or
    month, in the caller's time zone; at most 1,500 groups), entity `usageHistoryStatus` (singleton
    `usageHistory`) in the usage topic's snapshot as `history`. protocol.md §5.9 has the shapes.
  - **Costs:** every token kind is priced (input, output with reasoning inside it, cache reads,
    5-minute and 1-hour cache writes) and labelled an estimate. Every model in this PC's logs has a
    table price except `codex-auto-review` (Codex's review model, no public price), which shows "no
    price" and stays out of the estimate; no table rows were needed. OpenRouter's routed models use
    their maker's entry, `:free` ones cost nothing.
  - **UI** (Usage page, under the existing sections, `apps/web/src/usage/history/`): "All AI usage on
    this computer" with one filter row (range menu with a custom from–to, Day/Week/Month), seven
    tiles, and two stacked column charts (estimated cost and tokens) stacked by token kind or by
    provider. The legend hides or shows a series in both charts; a Chart/Table switch shows each
    chart as a table. Hover or arrow keys (Home, End, Page Up/Down, Esc) pick a group; one tooltip
    lists every series and a live region reads it. Breakdown tables by provider, model or project
    sort by any column. Each provider says where its numbers come from, or that it keeps no usage
    record. Series colours `--series-1..4` were checked with the dataviz validator: light passes
    with a contrast warning for amber (2.05:1) and magenta (2.54:1), hence the legend and table
    view, worst adjacent CVD ΔE 20.8; dark passes, worst 15.5. The UI reads the capability and the
    data, never a provider name.
  - **Tests:** 20 new. `packages/usage/src/history/scan.test.ts` (9): a request's blocks and its
    resumed copy count once, `<synthetic>` and a quoted `"usage":{` count nothing, Codex records
    over counts, OpenRouter and LM Studio rollouts, an old rollout's repeated totals and a fork's
    replay, `.zst` equals plain, an appended log isn't counted again, a half-written last line is
    left and a malformed one skipped, a replaced file is read again, and a line split across reads.
    `report.test.ts` (9): New York's DST day, Kolkata's half-hour offset, a 1,029-day custom range
    by day, week and month, last month and this year in Berlin, every token kind's cost, an unknown
    model as "no price", aliases under one row, OpenRouter's routed and free models, and projects.
    `apps/engine/src/features/usage-history.test.ts` (1): a Mythra turn its log holds counts once,
    one it doesn't counts from Mythra, a grown log merges, and spending limits don't move. Plus the
    `usage.history` protocol fixture. Checked failing without the fix: with the session exclusion
    removed, the engine test counts 3 Claude requests instead of 2.
  - **Shots** (1280 wide, light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\usage-history\`:
    `30-days`, `all-time-by-week`, `custom-range-by-provider` (with a tooltip), `breakdown-by-model`
    and `breakdown-by-project`. `pnpm dev:ui --real-usage` (new) reads this PC's logs, read-only.
    The dev harness has no Cursor adapter, so Cursor's "keeps no usage record" line shows only in
    the app, and its Codex slot names two models, so the rest show by id.
  - **Left open:**
    - The Claude adapter reports `inputTokens` with cache reads and writes folded in, beside
      `cachedInputTokens` (`provider-claude/src/usage.ts`, `resultUsage`), so Mythra's own Claude
      estimates and API-key budgets price cache reads twice. The history uses Mythra's Claude
      records only for sessions Claude Code didn't log (rare, CLAUDE-074), which carry the same
      over-count. Needs its own item.
    - Server-tool and advisor sub-requests inside one Claude request aren't priced apart.
    - Queries take 0.5–0.8 s on 244K requests; a daily roll-up would cut that if it grows.
  - **`pnpm check`:** passed in 37.5 s (167 test files, 1344 tests, 1 skipped).

- **M3.36 Usage page order (2026-12-21, branch `t3/usage-page-reorder`):**
  - **Why:** Morgan couldn't read the top half of Usage: a big "Spent on API keys" chart that stays
    empty on a plan, the plan bars beside it, the spending limits under it, and the M3.35 history
    below the fold.
  - **New order:** (1) one compact row (`usage/PlanRow.tsx`): each plan's windows as its provider
    reports them ("Claude Max · 16% this week · resets Sunday"), the credits left on a key that
    reports them (M3.34), and the spending limit closest to its end, with a Change button that opens
    Settings › Providers; (2) the usage history as the page's main part, with a billing filter
    **All | Subscription | API key** beside its range.
  - **Billing split, in the engine** (no migration, schema stays v11): every request counts as
    `apiKey` or `subscription`, so the two add up to all (`packages/usage/src/history/billing.ts`).
    A Mythra run goes by its turn's binding: a plan is subscription; `apiKey`, `cloud` and `unknown`
    are API key, as `spentUsd` counts spend. A logged request in a provider session Mythra ran turns
    in takes the billing and thread of the latest turn that started at or before it (`turnAt`;
    sessions whose turns all agree are grouped per session in SQL, mixed ones per request). A
    logged request outside Mythra is API key only for a key-only provider (OpenRouter), else
    subscription. Additive wire: `UsageHistoryQuery.billing?` (`all` when absent),
    `UsageHistory.billing` and `UsageHistory.threads`; the fixture and protocol.md §5.9 follow.
  - **Labels stay honest:** All reads "Estimated cost" ("At API prices, plans included", column
    "Est. cost"); API key reads "Spent on API keys" ("Estimated at API prices", column "Spent");
    Subscription reads "Equivalent API cost" ("Not money spent", column "Equivalent"). A line under
    the filters says what the figures are. The words follow the answer on screen, not the button.
  - **Where every old capability lives now:**
    - Range picker (today, 7 and 30 days, this month) → the history's range menu (the same presets
      and more, plus custom).
    - "Spent on API keys" headline and the spend-per-day chart → the history on API key: the first
      tile, the cost chart by day, week or month, and its table view. The daily limit's dashed line
      on that chart is gone; the limit's state shows in the top row and in Settings.
    - Breakdown by model, provider, project and thread with a billing note per row → the history's
      breakdown tabs, with a new **Thread** tab (`threads`); billing is the filter.
    - Plan bars, OpenRouter credits and the budget line under the headline → the top row.
    - Spending limits (daily, monthly, per thread; set, change, raise, turn off; the 80% status;
      held runs with Allow once and Resume) → Settings › Providers (`settings/SpendingLimits.tsx`),
      under the providers, shown while a provider is billed to a key (`billsKey`) or a limit is still
      set, so it can be turned off. Budgets have no provider, so it's one group that names the
      providers it covers. `limits.set`, the budget engine and the thread and composer warnings
      and holds are unchanged; the sidebar's "$x today" too.
  - **Removed:** `usage/DayChart.tsx`, `usage/Breakdown.tsx`, `usage/Limits.tsx`, `useUsageQuery`,
    `useSettingsRev`, the page's range picker and headline, `RANGES`, `rangeDays`, `spendByDay`,
    `totalSpent` and their tests; `Usage.module.css` went from 647 lines to 116 (the limits' rules
    moved with them). `Meter` moved to its own file.
  - **Dev harness:** the dev Claude and Codex slots report plan windows on their sign-in
    (`dev/billing-slot.ts`), so the top row shows real-looking bars.
  - **Tests:** 5 new, 4 removed with the helpers they covered. `report.test.ts` (2): every request
    splits into subscription or API key and the two add up to all (totals, buckets, providers,
    threads); a logged request takes the billing and thread of the Mythra turn it ran in.
    `usage-history.test.ts` (1): a key-billed Claude turn's logged requests count as API key, a
    plan-billed Codex turn's as subscription, a Claude session outside Mythra as subscription and an
    OpenRouter rollout as API key, with each filter's threads, and the filters add up to all.
    `Settings.test.tsx` (2): no limits while the only provider is on its plan (a key saved but not in
    use), limits once it's billed to the key; a daily and a monthly limit set before the move show
    their figures and the 80% warning, and Change then Save sends the whole list, the other limit and
    both ids kept, with the settings revision. `math.test.ts`: `limitsOffered` for a key-only
    provider with and without a saved key.
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\usage-layout\`: `usage-top-1280`,
    `usage-top-1920`, `usage-filter-api-key`, `settings-providers-key-billed-limits` and
    `settings-providers-subscription-no-limits`, from `pnpm dev:ui --real-usage` (this PC's logs,
    read-only), with OpenRouter's fake slot on a dummy key.
  - **Left open:**
    - A key-billed Codex turn's native sub-agents log under their own session, so they count as
      subscription; so does key use outside Mythra (Claude Code with `ANTHROPIC_API_KEY`), whose
      logs don't say who paid.
    - The history's API-key figure comes from the logs (cache writes priced apart), so it can differ
      a little from the sidebar's "$x today", which comes from Mythra's own records.
    - Budgets count every provider's API-key spend together; a budget per provider needs a protocol
      change and Morgan's sign-off.
    - After switching a provider back to its sign-in, its plan shows "Its limits aren't reported"
      until the next limits read, up to 5 minutes later (M3.14's freshness rule).
  - **`pnpm check`:** passed in 38.0 s (168 test files, 1346 tests, 1 skipped).
- **M3.37 Plan limits, clearer and never blank (2026-12-21, branch
  `t3/clearer-never-blank-plan-limits`; Morgan's feedback on M3.36):**
  - **Layout.** The top of Usage is one box with a grid every plan shares (CSS subgrid,
    `usage/PlanRow.tsx`, `PlanRow.module.css`): the plan's name on the left, then one line per
    window, "5-hour", "This week", "This week · Fable", with its meter, its figure and when it resets
    in the same columns for every provider. OpenRouter's credits ("Key limit") and the spending limit
    closest to its end (with Change) are lines in the same grid. Three layouts were tried in the real
    app (`shots\limits\tried-*`): this grid, a card per plan side by side, and a column per window
    kind. The grid won: each plan reads down one column of labels, and the cards put the weekly
    windows far to the right again; the columns line up window kinds but leave a per-model window
    in a column only one plan fills, and credits and spending limits don't fit them.
  - **Remaining or used.** `settings.usage.show` (`"remaining"` by default), set in Settings ›
    General › Usage or with the Left/Used toggle on the box. It applies to plan windows ("62% left"
    or "38% used"), credits ("$4.25 left of $5.00" or "$0.75 of $5.00 used"), spending limits on Usage
    and in Settings › Providers ("$0.09 left of $0.55", "16% left: near the limit"), and the budget
    headroom a paid launch shows. Meters drain as limits are used up when showing what's left. The
    warning (dot and accent) is read from what's used, ≥80% or the budget's own state, so it never
    moves with the choice (`usage/shown.ts`). The composer's hold and the thread's limit notice name
    no amounts, so they're unchanged.
  - **Never blank.** The engine keeps each plan's last windows in its store (migration 12,
    `provider_limits`, keyed by window and the sign-in's fingerprint) and shows them as soon as the
    provider is detected at start, with "as of 3 min ago" once they're a minute old. It reads again
    on start, when Usage or Settings opens (`usage.refreshLimits`), when billing switches back to the
    sign-in, after each turn on that provider, and 30 s after a window's reset; at most once a minute
    per sign-in, one read at a time. The five-minute gate is gone (it only rationed reads, and each
    read is a passive probe with no model request): what's shown is at most a minute behind a
    trigger, and never blank while a read runs or fails. A window whose reset passed shows "100%
    left · reset at 2:40 PM" at once, also when it passed while Mythra was closed. Under an API key
    a plan's windows are kept but hidden; another account's are never shown. A Claude probe that
    can't read the account is now a failed read (values kept), not "no limits".
  - **Who paid.** Codex sub-agents log under their own session id with the top session in
    `session_id` (CODEX-066), so the history stores each session's root (migration 12 adds `root` and
    `billing` to `usage_history_sessions` and rescans once) and a key-billed turn's sub-agents count
    as the key. Claude Code logs the credential each session used (`api-request-route`, CLAUDE-079,
    proven on a loopback recording with a decoy key): sessions outside Mythra on a key now count as
    API-key spend. Codex's rollouts don't say (a missing `plan_type` also happens on plans), so its
    use outside Mythra stays plan use, and the history's source line says so for each provider
    (`sources[].outside`). OpenRouter's credits now carry `totalUsd` for "left of".
  - **Tests:** 12 new. `plan-limits.test.ts` (4, rewritten): a push merges, a read replaces, no
    limits clear; reads on start, on a refresh a minute old and after a turn, never twice a minute;
    a passed reset shows as reset at once and is read 30 s later, also after a restart; a switch to
    a key keeps the plan hidden and unread, and the switch back shows it before the read answers,
    never to another account. `plan-limits-kept.test.ts` (1): limits survive a restart on the real
    store and show at once, with their age, while the reads fail. `shown.test.ts` (6): both ways
    for windows, credits, budgets and headroom; the warning doesn't move with the choice; labels;
    reset and age text. `scan.test.ts` (2) and `usage-history.test.ts` (1): sub-agents and route
    lines. `Settings.test.tsx` reads the spending limits both ways.
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\limits\`: `tried-grid`,
    `tried-cards`, `tried-columns`, then `final-left`, `final-used`, `final-kept` (from the new
    `pnpm dev:ui --stale-limits`: figures two minutes old and a window that reset),
    `settings-general`, `settings-providers-used` and `settings-providers-left`.
  - **Left open:** Codex use outside Mythra on a key, and Claude Code on an `apiKeyHelper`
    (`token`), still count as plan use: their logs don't say who paid. Codex's per-model buckets
    aren't shown yet (CODEX-054). At start the kept windows wait for the provider's detection (a few
    seconds), since only the sign-in says whose they are.
  - **`pnpm check`:** passed in 62.0 s (170 test files, 1359 tests, 1 skipped), with the machine at
    about 80% CPU from other work; the 12 new tests take about 1.5 s together.
- **M3.38 More than one Claude and Codex account (2026-12-21, branch
  `t3/multiple-claude-codex-accounts`; decisions/0013):**
  - **What T3 does (behaviour only, from its docs and source).** Codex: a "shadow home", a second
    `CODEX_HOME` with its own `auth.json` and everything else linked to the main home, on file
    credential storage, so both accounts share one session store. Claude: a `CLAUDE_CONFIG_DIR` per
    account, signed in with `claude auth login --claudeai` (on Windows the paste-code flow, with
    `BROWSER=true`); a session resumes only in the folder that made it (CLAUDE-008). No automatic
    switcher: its FAQ cites the providers' terms. Its Usage › Limits pools a provider's quotas across
    machines and hubs, counts the same account signed in twice once, draws a segment per account and
    lists resets soonest first; it averages the accounts, where Morgan's design adds them up.
    **Taken:** a folder per account named by the provider's own variable, the provider's own login,
    file credentials for Codex, nothing automatic, the same sign-in counted once. **Not taken:** a
    shared Codex session store (see the carry below), and the paste-code-only flow (Mythra's
    terminal shows the browser flow and takes a pasted code too).
  - **Accounts.** Settings › Providers lists each Claude and Codex account: the user's own sign-in
    first ("Your own sign-in. Mythra never changes it or signs it out."), then extra ones, each with
    who it's signed in as and its plan. "Add another account" names it and opens the sign-in;
    rename, "Use for new threads" and remove (after a confirm) are in its menu. Records live in
    `settings.providers.<id>.accounts`, `mainAccountName` and `defaultAccount`, changed only by the
    new `accounts.*` commands (capability `accounts`); an account is detected like the provider, from
    its own folder, and published as `ProviderInfo.accounts` (email shown to the user only, never
    logged). Two folders signed in as the same person are flagged in Settings and count once.
  - **Isolation and sharing.** An extra account is `<state>-accounts/<provider>/<id>` (beside the
    state folder, as CODEX-056 needs for Codex's sandbox; dev and beta builds have their own state
    folders), and the provider runs with `CLAUDE_CONFIG_DIR` or `CODEX_HOME` set to it; `HOME` and
    the user's folder are never changed (CLAUDE-008). Shared from the user's folder, read-only:
    Claude's `settings.json` (copied when it changes, with every way of signing in or choosing who
    pays stripped: `apiKeyHelper`, `forceLoginMethod`, AWS helpers, credential env; an unreadable
    copy is dropped; CLAUDE-003) and `CLAUDE.md`, linked skills, agents, commands and output styles;
    Codex's `config.toml` (models, MCP servers, sandbox; copied, with
    `cli_auth_credentials_store = "file"`, CODEX-004), `AGENTS.md` and command rules (copied, so an
    "always allow" never reaches the user's own, CODEX-040), linked prompts and skills (not
    `.system`). Never shared: `.credentials.json`, `auth.json`, Claude's `.claude.json` (it names the
    account; so user-scope MCP servers don't reach an extra Claude account, CLAUDE-080), sessions,
    logs and sandbox state. Removing an account closes its sessions and deletes its folder only,
    never what its links point at and never anything outside the accounts folder; the user's own
    can't be removed.
  - **Sign-in.** `accounts.signIn` runs the provider's own subscription login in a terminal in
    Settings: `claude --setting-sources "" auth login --claudeai` (CLAUDE-009, now active) or
    `codex login`, with the stripped provider env (CLAUDE-001) and the account's folder variable;
    never an API-key login, and Mythra never sees a password. Cancel closes it; one nobody finishes
    is asked to stop after 10 minutes. When it exits the account is detected again. Live check on
    this PC (Claude Code 2.1.346, codex-cli 0.177.1): both logins started in a throwaway folder and
    waited for the browser (Claude: "Paste code here if prompted"; Codex: its local server on 1455),
    then were closed; neither completed, and `~/.codex/config.toml`, `~/.codex/auth.json` and
    `~/.claude/.credentials.json` kept their checksums.
  - **Threads.** `Binding.account` (absent: the user's own) is captured when a thread is made, from
    the provider's default account; the composer shows an account chip when the provider has more
    than one, and a thread that has run moves only after a confirm. `providerSession.account` records
    where the session ran, and a session resumes only there; `thread.update` can't change the account
    of a thread with a session (`INVALID_STATE hasSession`). Sub-agents inherit the parent turn's
    account. Every account's sessions go through the same billing checks (CLAUDE-001's stripped
    env, the billing the session reports), and plan limits stay kept per sign-in (M3.37).
  - **API keys.** Who pays stays one choice per provider (M3.32, decisions/0011): the key isn't tied
    to a sign-in, so under the key every account bills it, Settings says so, and the limit offer
    never names a key-billed account (moving would not give the thread more room). Accounts are only
    about plans.
  - **Hand-over.** A turn a plan limit stopped shows the limit and when it resets, and, when another
    signed-in account of that provider has room, "Continue on <account>"; one click
    (`thread.continueOnAccount`, never automatic, no setting for it) moves the thread and sends
    "Continue where you left off". An account at its own limit, signed out or on the key is not
    offered, and the engine refuses it too. The conversation goes along as `Thread.carry`: Claude
    copies the session's transcript and its folder into the other account and resumes it (Claude
    Code's own `/login` keeps a conversation across sign-ins the same way), falling back to Hand
    off's briefing (M3.7) if that resume fails; Codex always starts from the briefing, since resuming
    a rollout in another home needs the unstable `path` resume and whether another ChatGPT account
    accepts its encrypted reasoning is unverified (CODEX-064). A notice says which was used and why,
    and that the prompt cache starts over.
  - **Usage.** With two or more signed-in plan accounts, a provider's row pools its windows: capacity
    adds up ("80% left of 200%" or "120% of 200% used"), the meter is scaled to it, the reset shown is
    the soonest, and a window only some accounts report pools only those ("1 of 2 accounts"). A
    "2 accounts" button opens each account's own windows, left or used and reset times, and says
    which window counts whom; pooling is display only. Plan limits are read, kept and published per
    account (`ProviderLimit.account`, id `<provider>@<account>:<window>`). The history scan also
    reads each account's folder (migration 13: `usage_history.account`) and `usage.history` returns
    `accounts`, each sign-in's share; a request in a Mythra session counts for its turn's account, a
    carried copy once. The history's breakdown has a By account view.
  - **Found on the way.** The client keyed plan windows by provider and window only, so an extra
    account's windows would have overwritten the user's own (`entityIdOf`, fixed and tested).
  - **Tests:** 19 new. `core/engine/accounts.test.ts` (3): an extra account runs from its own folder
    and a session resumes only on its own account, also after a restart; a thread a limit stopped
    moves only when the user asks, never to a signed-out or key-billed account, and carries a
    briefing; removing an account deletes its folder and nothing it links to, never the user's own.
    `provider-kit/accounts.test.ts` (3): removal never follows links or leaves the accounts folder;
    shared files are copied only when they change and the user's are never written; shared folders
    follow the user's removals and keep the account's own entries. `provider-claude` (3) and
    `provider-codex` (1) `accounts.test.ts`: an account's folder gets no credential, no key and no
    `.claude.json`, settings are stripped, the sign-in arguments, the carry copies only that session.
    `plan-limits.test.ts` (1): each account's windows are kept apart and the one at its limit is
    known. `usage-history.test.ts` (1) and `report.test.ts` (1): usage per account, a carried copy
    once. `client/store.test.ts` (1): the found bug. `web/composer/accounts.test.ts` (2): only another
    signed-in account on a plan with room is offered. `web/usage/pooled.test.ts` (3): sums and the
    soonest reset, partial windows, the same sign-in once.
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\accounts\`:
    `settings-two-accounts-each`, `thread-account-picker`, `limit-offer-continue-on-work`,
    `continued-on-work` (the notice after the click), `usage-pooled-row-left`,
    `usage-pooled-row-used` and `usage-accounts-popover`. `pnpm dev:ui` now seeds a Work account for
    Claude and Codex through the real sign-in flow with a fake login (`dev/account-slot.ts`,
    `seed-accounts.ts`) and a thread stopped at Personal's 5-hour limit.
  - **Left open:** an extra Codex account's first sandboxed command on Windows may run Codex's
    sandbox setup again in its own home (not verified: there's no second real account here). User
    MCP servers from `~/.claude.json` don't reach extra Claude accounts (CLAUDE-080). The dev
    harness's fake has no transcript carry, so its notice shows the briefing path.
  - **`pnpm check`:** passed in 69.8 s (177 test files, 1384 tests, 1 skipped), with other sessions
    running on the machine; the new tests take about 3 s together.
- **Plans (M5.1, M5.2, M5.3 and M5.4 ticked; 2026-12-21, branch `t3/m5-plans-board-dispatch`):** a
  project's `PLAN.md` shows up as a board, its items go to agents from there, and an item is ticked
  once its work landed. Specs: product.md §2.23, protocol.md §5.12 and §6 "Plans", screens.md › Plan.
  - **What you see:**
    - **Plan** in a project's ⋯ menu and in Ctrl+K: To do (under the plan's headings), With agents
      (first what landed and isn't ticked yet) and Done (folded per heading). This repo's plan reads
      as 77 of 105 done in the scene below.
    - Pick up to ten items (click, or arrows and Space), add a note, choose model, access and account,
      **Send 3 items** (Ctrl+Enter). The rows move to With agents and show what each thread does.
    - Land's dialog has "Tick M4.2 in docs/rebuild/PLAN.md once it lands". Otherwise **Tick it…** on
      the board or the Receipt shows the exact change first. About this thread names the item.
  - **M5.1, the parser** (`packages/plans`, a leaf with no I/O; dependency-cruiser keeps it one):
    headings, checkbox items, nesting, wrapped lines, IDs, `[P]` and tags; code blocks, comments, front
    matter and quotes are skipped. The revision is a hash of the file. An item's digest covers all it
    says and its sub-items, not which boxes are ticked or how it's wrapped. A sent item keeps an anchor
    (ID, words, place, neighbours), and `locate` finds it again after edits, reordering and
    renumbering, or says that several could be it.
  - **M5.2, the board and its links:** `plan.list` and `plan.read` read the files as they are in the
    project folder, only inside it (links and junctions resolved), up to 1 MiB. The one thing stored is
    `Task.planItem`; which item that is now and how far it got is worked out on every read, so **there's
    no table and no migration**.
  - **Done criteria wait for M4.1.** Each task is seeded from its item: its open sub-items, else the
    parts of its sentence. That goes through a small interface, `EnginePorts.criteria`
    (`CriteriaSeeder`), whose default (`core/src/plans/criteria.ts`) sends one `criteria.pin` per
    statement as the user who sent the item. Here the engine answers `CAPABILITY_UNSUPPORTED` and nothing
    is pinned. In a trial merge with M4.1's branch (`082e813a`) every statement of three sent items was
    pinned, in order, with no change to this code. That merge conflicts in two files, and both sides stay
    in each: `engine/src/compose.ts` (the capability list) and `core/src/land/facts.ts` (imports).
  - **M5.3, sending** (`plan.dispatch`): one transaction on the global lane makes a task, a thread and
    a new worktree per item, all from the project folder's HEAD, so a double click or a resend starts
    nothing twice. Items are named by what the board showed; one that changed, is ticked, is with an
    agent, or is part of such an item is refused with why, and the others start.
  - **M5.4, ticking** (`plan.tickPreview`, `plan.tick`, `plan.leaveOpen`; `land.start` `tickPlan`): the
    plan is read again from the branch the work landed on, and the item is found in it. Exactly what
    was sent is `ready`. A changed text, ID, place or sub-item, open sub-items that go with it, several
    candidates, or a pull request need the user's decision on the patch shown. The tick is one commit
    that changes only the boxes, under a new Git-op lease `tick`; the branch moves by compare-and-set
    and its folder follows. Uncommitted changes to the plan, or work in that folder, block it. Land ticks
    by itself only on a merge, with the box on, and only what's `ready`.
  - **Found on the way:**
    - Two moves of one branch at the same moment, in a project folder no thread uses (so no lease),
      could put the winner's files back. Land and the tick now share `land/branch.ts`, one move at a time
      per repository (GIT-008).
    - The shared arrow-key helper (`useRovingRows`) never got past the second row of a list whose rows
      share a parent, as the board's do. The sidebar's don't, so it wasn't affected.
    - `useEngineQuery` kept showing the last query's answer when a different one failed.
    - Quitting on a Receipt made the next start forget the thread you had open (`routes/last.ts`).
  - **Tests:** 25 new. `plans/parse.test.ts` (5): this repo's own plan parses whole; what only looks
    like an item; labels; criteria; a tick changes one character, CRLF and byte order mark kept.
    `plans/identity.test.ts` (13): an item through edits, moves, renumbering and deletion, and never a
    guess between two. `core/plans/criteria.test.ts` (1): statements are pinned in order, again when the
    task changed meanwhile. `engine/features/plans.test.ts` (3, real Git): a batch works in separate
    worktrees and a double click sends once; Land ticks its item and nothing ticks before it landed;
    nothing is written while there's something to decide or an agent works in the folder, and a
    double click ticks once. `web/plan/plan.test.tsx` (3): what an agent has is never offered, a pick is
    dropped when its item changes, arrows reach every row.
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\plans\`, from `pnpm dev:ui`, which now
    seeds a project with this repo's own PLAN.md and items sent, landed and waiting: `01-board`,
    `02-items-picked`, `03-items-sent`, `04-tick-asks-first`, `05-tick-which-item`,
    `06-land-ticks-it`, `07-receipt-ticked`, `08-thread-sent-from-plan`, `09-about-its-plan-item`,
    `10-no-plan-yet` and `11-agents-panel-open`.
  - **Left open:** the plan is read again when threads change, after your own commands and when the
    window comes back, not when the file changes on disk. An item sent and never landed (its thread
    discarded) just returns to To do. `mythra_plan_read` for agents stays after 2.0, as the plan says.
  - **`pnpm check`:** passed in 75.1 s (182 test files, 1415 tests, 1 skipped) with other sessions
    keeping the CPU at 100%. The new tests take about 20 s of worker time then, nearly all of it Git in
    `engine/features/plans.test.ts`. In the trial merge with M4.1 the suite took 86 s on the same busy
    machine and `pnpm check` was stopped at its 90 s limit, so the two together are close to the budget.
- **M4.3 Try another approach (2026-12-21, branch `t3/try-another-approach-repro-checks`):**
  - **What it does.** `attempt.tryAnother` starts attempt B, C, … at the same task: its first
    message, with images and skills, on any model, in a worktree of its own. That worktree is
    restored to the snapshot the first attempt started from, uncommitted files included, never the
    branch's tip or an attempt's files. It works while the source still runs, and the new agent sees
    nothing of the others.
  - **The original base** is the task's pinned base. A task whose first attempt works in the project
    folder didn't have one, so it's pinned now, from that attempt's first turn. A restart before the
    worktree is made uses the same snapshot. If that's gone, making the worktree fails; it never
    falls back to HEAD.
  - **No lease on the source,** on purpose: the base is a pinned snapshot, so nothing is read from
    the source's checkout. The new worktree's own first turn takes its lease as usual.
  - **Criteria** belong to the task (M4.1), so nothing is copied: every thread with that task id is
    held to the same ones, and starts without verdicts.
  - **One way to make an attempt.** Hand off and this command share `core/attempts/new-attempt.ts`
    (the thread, its pending worktree, the notice, the first message). A double click makes one
    attempt: the command is guarded by the task's revision and always moves it.
  - **UI.** A dialog (from the Receipt, the thread menu and About this thread) suggests another
    ready provider and shows what's left on its plan limits before anything starts. The Receipt
    lists the task's attempts once there are two, and About this thread links to them. Attempts
    share a title, so each one after A shows its letter in the sidebar and the header, and as "Title
    · B" in the Inbox, the palette, the cleanup list, menus and toasts.
  - **For M4.5:** the `task` topic now brings each attempt's latest Receipt and the check runs it
    names, as the spec said (it sent empty lists).
  - **Found on the way.** In Hand off, an access level picked in the dialog was lost when the model
    or effort changed after it. Both dialogs use `useTarget` now, which keeps it.
- **M4.4 Reproduction checks (2026-12-21, same branch):**
  - **What they are.** A command that fails while the problem is there, made on a Receipt for one
    task. It runs on the task's base and on each attempt, and counts as fixed only when the base
    fails and the attempt passes. Every Receipt runs what's missing. A result for the same files and
    check version is used again, the base's by every attempt (lifecycle.md §9.1 K11–K15).
  - **Disposable trees** (`git/disposable.ts`): each run gets a linked worktree with exactly one
    snapshot in it, hashed again before anything runs, prepared with the project's worktree command
    and deleted after. A record is written before the folder and removed after it, so what a crash
    or a locked file leaves is found and deleted at the next start, and before the next run. They
    hold no lease and wait for no turn, because nothing else ever works in them.
  - **Pinned scripts** (`exec/checks/pins.ts`): approving a check keeps the files its command runs
    by digest: the ones it names, the `package.json` scripts it reaches and the files those name, a
    Makefile or justfile, and declared `inputs`. Every run gets those versions, so an attempt's
    edits to them never run. "Use attempt B's version" approves an attempt's own instead.
  - **Edited tests.** An edited script is flagged (`reproScriptEdited`). What a script imports isn't
    followed, so any test or test configuration the attempt changed marks its run `needsReview`: the
    Receipt then doesn't call a pass a pass, and names the files. Ordinary checks run the attempt's
    own tests, so the same warning stands beside their passes. Changed snapshot files
    (`__snapshots__`, `.snap`) count as changed tests now.
  - **Found on the way.** `git worktree remove` on Windows walks into a junction and deletes what it
    leads to: a worktree whose `node_modules` was a junction to the project's own emptied the
    project's. Mythra deletes the folder itself now (GIT-031, its own commit).
  - **Tests:** 25 new. Fifteen of the guards behind them were taken out one at a time, and a test
    failed each time. `core/attempts/try-another.test.ts` (1): a sibling starts from the task's
    first message and files while A works and after A committed, a double click makes one attempt,
    and a restart keeps the same base. `engine/features/repro.test.ts` (2): the base and both
    attempts through the real engine, an edited script that still fails and is flagged; an engine
    stop and the next start leave no copy, and a second check doesn't stop the first one's runs.
    `git/disposable.test.ts` (2): nothing left after a success, a failure or a crash.
    `exec/checks/pins.test.ts` (7 cases): the files a command names, a script edited, deleted or
    written by the attempt, never writing through a link. `web/receipt/repro.test.ts` (12 small
    cases): what the two runs say together. `git/worktrees.test.ts` (1): GIT-031.
  - **Shots** (light and dark, M4.3 and M4.4) in `%LOCALAPPDATA%\mythra-dev\shots\attempts\`:
    `receipt-a-fixed`, `receipt-b-edited-tests`, `try-another-dialog`, `add-reproduction-check` and
    `about-thread-attempts`. `pnpm dev:ui` seeds a "ledger" project whose tests really run: A fixes
    both bugs, B edits the test that would have caught it and skips another, C still works.
  - **Left open:** the side-by-side matrix (M4.5). A copy has no installed packages unless the
    project prepares its worktrees; the form says so. On Windows a tool that isn't installed ends a
    check of either kind as `failed`, not `errored`: `cmd /c` exits 1, and the 9009 that `line.ts`
    looks for only comes from batch files (as before this change).
  - **`pnpm check`:** passed in 69.4 s with other sessions running (51.8 s on a calmer PC): 182 test
    files, 1410 tests, 1 skipped. Under full load the tests step can pass its 90 s limit.
- **M4.1 Done criteria (2026-12-21, branch `t3/done-criteria-and-staleness`):**
  - **What you see.** A pin, **Add to Done when**, beside your message, beside the paragraph of a reply
    under the pointer, and beside a command in the Work log. It takes what you selected there (else the
    paragraph) to a small dialog: Statement, Command or Manual check, the text, and one sentence on what
    will prove it. What you pinned hangs under that message as **Done when**, one line per criterion: its
    glyph, its words, how it was shown ("passed 05:52 PM · 829 ms", "signed off 05:52 PM", "failed ·
    accepted 05:55 PM: that rule goes away with the next config update"), and what you can do about it:
    Re-run, Sign off, Accept… (with a reason), Approve again; under ⋯ Edit…, History…, take back your
    word, Remove (with "Add it back"). The Receipt starts with the same lines and "2 of 5 met"; About
    this thread shows the count, and **Show** scrolls to the lines (ia.md §8: one place to act).
  - **The rules, in one place each.** Criteria belong to the task, verdicts to one attempt, criterion
    version and tree. Nothing is copied to a new attempt, so it inherits the criteria and none of the
    verdicts. `verdictOf` and `isMet` (`@mythra/protocol`) are the only tests of "done", for the engine
    and the UI: an override, an agent's claim, a stale pass and an unknown one are never met. The state
    machine is `reduceCriterion` (`core/lifecycle/criterion.ts`, V1 to V8 in lifecycle.md §9.4).
  - **Engine** (`packages/core/src/criteria/`). `criteria.pin`, `.edit`, `.remove`, `.signOff`,
    `.override` and `.revoke`, the query `criteria.history`, capability `criteria`. An agent can do none of
    it. A pinned command uses the project's check with that command, or gets one of its own that runs for
    this task only (`CheckDefinition.taskId`) and is turned off with its last criterion. The engine
    writes a check's verdict by comparing (the newest result of the criterion's check has none yet), so
    a crash between a run's end and its verdict loses nothing. No verdict is ever deleted or changed; a
    take-back adds `revokedAt`.
  - **For other items** (protocol.md §5.4):
    - M4.3: a new attempt needs the `taskId` and nothing else. The `task` topic has the criteria, the
      verdicts, the threads, their latest Receipts and check runs, for every attempt.
    - M4.4: `verdictOfRun` decides what a run proves: never one with `target: "base"`, nor a pass that
      `needsReview`. `criteria.pin` takes a reproduction check's `checkId`.
    - M4.5: `useStandings`, `Lines` and `metLine` (`web/done-when/`), `runsNow` (`web/receipt/evidence.ts`).
    - M5.2: `criteria.pin` after `thread.create`, or `engine.pinCriterion` in the same transaction. What an
      item asks for hangs under the message the board sent, and About this thread and the Receipt count it.
  - **Migration v14** (`criterion_versions`, `criterion_evaluations`). The brief said v12 is the last one;
    v13 was already there (M3.38).
  - **Found on the way, and fixed:**
    - Approving a changed check again pinned its files as they are in the project's folder, not in the
      worktree that changed them, so it could never pass there. `checks.reapprove` now pins those of
      the checkout it last ran in.
    - A turn that changed nothing got a Receipt that said "No checks ran for this attempt", and the Inbox
      forgot the failure: checks that already have a result for this tree don't run again, and the new
      Receipt didn't list them. Now it does.
    - A check that passed on Re-run left its thread under "Failed checks". The Inbox and the Receipt now
      go by a check's newest run on the attempt.
  - **Tests:** `protocol/verdicts.test.ts` (13 rows) and `core/lifecycle/criterion.test.ts` (17: V1 to V8
    and the refusals). `apps/engine/features/criteria.test.ts` (3, a real engine with Git, checks and the
    file watcher, one task through all three): a verdict holds for the files and the version it judged,
    and a crash loses none; every attempt inherits the criteria and none of the verdicts, other tasks
    neither; an override never reads as met, dies with the files it accepted, and stays in the history.
    `engine/desk.test.ts` (5: a check run again counts by its newest result), `checks.test.ts` (the
    second Receipt lists the standing result), `handoff/briefing.test.ts` (an accepted failure is told
    as one). `repro.test.ts` pins its reproduction check, and `plans.test.ts` finds what a sent item asks
    for on its task. Web: `done-when/model.test.ts` (9), `Lines.test.tsx` (a double click on Sign off sends one,
    for the files as they are now, and a refusal is shown, not resent), `receipt/evidence.test.ts` (6).
  - **Shots** (1280×800, light and dark; `lines` and `receipt` at 1920×1080 too) in
    `%LOCALAPPDATA%\mythra-dev\shots\criteria\`: `lines`, `lines-hover`, `menu`, `pin-reply`, `add`,
    `accept`, `history`, `about`, `receipt`, and M4.2's `stale-lines`, `stale-receipt` and
    `stale-reproduction`, all of the merged app. `pnpm dev:ui` seeds the threads (`dev/seed-criteria.ts`).
  - **One step from the prototype:** the lines' actions stand in one column on the right, not after the
    words, because real criteria wrap.
  - **Where it met M4.3, M4.4 and M5** (merged from `3c697c2d`):
    - A reproduction check can prove a criterion, as the acceptance demo asks (product.md §4). Its run on
      the attempt counts. Re-run uses the latest Receipt's files, and the button says so, so after an edit
      only the next Receipt can make its verdict current.
    - A reproduction that passed before the files changed still counted as fixed. Now it's a ghost, and the
      line says the next Receipt runs it again ("Run again" uses this Receipt's files, as its tip says).
    - All attempts share the base's run, so every open window hears of it, whichever attempt ran it.
    - The Inbox goes by one run per check, on the attempt: the Receipt's own, or the newest that ended
      since.
    - Saving a check again keeps the task it was made for, and removing a criterion never turns off a
      reproduction check. A removed attempt is left out of the `task` topic.
    - `pnpm dev:ui` gave all its scenes 120 s together, and on a busy PC the merged ones need longer. The
      limit now runs from the last scene that was ready.
  - **Left open,** all for M4.5: the attempts side by side; a note on a sign-off (the wire has `note`, the
    UI doesn't ask); picking a reproduction check in the Add dialog (typing its command makes an ordinary
    check); saying "I looked" for a reproduction that passed after the attempt changed its tests.
- **M4.2 Staleness (2026-12-21, branch `t3/done-criteria-and-staleness`):**
  - **What you see.** Change a file, a criterion or a check, and what was found before goes back to an
    open ring that says what it was and why it no longer counts: "passed 05:52 PM · 685 ms, before the
    files changed", "signed off 05:52 PM, before you edited this". Put the files back and it counts
    again. The Receipt says "The files changed after this Receipt. Its risks and changes are from before
    that.", dims the old check results ("1 out of date") and keeps Re-run at hand; Keep then asks once
    ("Keep it anyway"). History… has every version and every verdict.
  - **Freshness is computed, never stored** (lifecycle.md §9.3), by one pure function: a Receipt depends
    on its tree, a check run on its tree and its check, a verdict on those and the criterion's version.
    Every Receipt, run and verdict the engine serves carries it (capability `staleness`).
  - **It's pushed.** While someone has a thread or its task open, and for a minute after, the engine
    watches that checkout (`core/evidence/`) and sends what changed. It reads the tree 300 ms after the
    last edit, and never for files Git ignores. Once everything is stale it reads less often, and then
    not at all while an agent writes: the end of the turn tells it. A read leaves nothing in the
    repository (GIT-030). Everything that names a tree (`criteria.signOff`, `.override`) reads the files
    first and refuses one you haven't seen (`STALE_EVIDENCE`); `checkout.liveTree` gives the UI what's
    there now.
  - **New Git quirks:** GIT-029 (`check-ignore` refuses literal pathspecs) and GIT-030 (hashing a work
    tree fills the repository with loose objects). They were 027 and 028 in `082e813a`; the branch
    `t3/kill-reopen-tests-codex-fixtures` uses those numbers for two others.
  - **Cost.** With no client open, the same tests start exactly as many processes as before (counted on
    the review, lease, hand-off and Land tests, against `d7d097fe`). With a thread open, a pause in the
    edits costs one read of the tree: six short Git processes.
  - **Tests:** `core/evidence/live-trees.test.ts` (2) and `read.test.ts` (1: a run on the base isn't held
    against the attempt's files), `git/snapshots.test.ts` (2: the hash leaves no object behind, ignored
    paths), `lifecycle/check-run.test.ts` (freshness rows), and the engine tests above, which edit real
    files and wait for the watcher.
  - **Left open:** ordering the Inbox by stale results (M4.6).
  - **Seen once, fixed in M1.9 (PLATFORM-042): a closing terminal could take the engine down.**
    `pnpm dev:ui` stopped with an uncaught `EPIPE` ("This socket has been ended by the other party")
    right after the fake sign-in's terminal ended, with the CPU at 97%. The trace fits node-pty 1.1.0's
    output worker (`conoutSocketWorker.js`): it pipes to a socket without an error handler, and nobody
    listens for the worker's `error`. Ten tries to repeat it failed; M1.9 forced it.
  - **Slow tests on a loaded PC, not stuck ones.** While other sessions held the CPU at 100%, six older
    engine tests (in `lease-group`, `followups`, `review` and `undo`) went over the 30 s limit in 2 of 11
    rounds. With a 120 s limit, 12 runs of those files all finished at 67 to 99% CPU, no test over 18.2 s.
  - **`pnpm check`:** passed in 75.0 s on the merged tree (195 test files, 1503 tests, 1 skipped). A run
    just before, with other sessions holding the CPU at 97%, stopped at the tests step's 90 s limit; the
    suite on its own then passed in 77.7 s.
- **M7.2 Release tooling, the PC half (2026-12-21, branch `t3/release-tooling-staging-drill`):**
  - **Commands** ([releasing.md](../operations/releasing.md) has the whole procedure). `pnpm release:build`
    builds this machine's half from the current commit under the real identity, signs it with 1.x's updater
    key and checks the signature against the public key in the repo. `pnpm release:publish` checks both
    halves (every file's SHA-256, signature, signed version, same commit), writes `latest.json`, uploads a
    draft, compares what GitHub received, and publishes a prerelease. `pnpm release:promote` reads the
    published `latest.json` back and makes that release the latest. `pnpm release:status` says what is
    built, signed and published. Publish and promote do nothing without `--dry-run` or
    `--confirm <version>`. No script runs a test, and every step has a hard limit that prints its name and
    log (`scripts/lib/steps.mjs`).
  - **The release identity** is new: `tauri.release*.conf.json` hold the continuity values, and
    `scripts/continuity.test.mjs` compares them with values written out in the test, and the two public
    keys with the signatures of the published 1.37.3. The beta stays `tauri.conf.json`'s own identity.
    The engine's keychain service is now the build's identifier, so the release no longer shares the
    beta's keys (M7.3's open point); dev and beta keep theirs.
  - **The key** is read by path by Tauri's signer; its DPAPI password exists only inside the PowerShell
    process that starts the signer. Neither is printed, logged or copied.
  - **Tried with the real key, without publishing:** `release:build` made a 28.8 MiB setup from
    `0cd14a36`, with the real identity, feed address and public key in it (never installed, and deleted
    after). `release:status` and both dry runs then said what's in the way: the Mac's half, the release
    notes, a commit that isn't on GitHub, and that a test version can't be promoted. Without a flag, with
    the wrong version or with both flags, publish and promote stop at once (exit code 64).
  - **Signing for Windows (D6) is prepared and off.** The switch is `bundle.windows.signCommand` in
    `tauri.release.windows.conf.json` ([steps](../operations/releasing.md#windows-code-signing-off)). A
    staging build with a stand-in for the tool shows what Tauri does with it: it ran on 11 files, the setup
    last, and the updater's signature made after that was right. On this PC Tauri doesn't find `signtool` by
    itself (`TAURI_WINDOWS_SIGNTOOL_PATH`). `artifact-signing-cli` turned out to be one developer's project,
    not Microsoft's; the D6 write-up says so now. The engine's `.node` modules would stay unsigned.
  - **For the Mac half:** `HALVES.macos` in `scripts/release/build.mjs` is the one place to fill in
    (M7.4). Checking, `latest.json`, publish, promote and status already handle both platforms.
  - **Before a release:** `version` in `tauri.conf.json` has to be raised, `docs/releases/<version>.md`
    written, and the commit has to be on GitHub (M7.9).
- **M7.5 Staging kit and update drill, the PC half (2026-12-21, same branch; decisions/0015):**
  - **The updater** is new (`apps/desktop/src-tauri/src/updater.rs`), and only builds with a feed have it.
    It checks one second after the app opens (Morgan's rule for every app), every six hours, and from
    "Check for updates" in Settings › General and the tray. Nothing is downloaded before a yes. Then:
    download, check the signature and the version signed with it, ask wait / stop / cancel if agents are
    working, drain the engine, wait for its verified exit, start setup, which opens the new version.
  - **The kit** (`scripts/staging/`) builds "Mythra Code Staging" (`com.mythra.code.staging`, data in
    `~/.mythra/code-staging`) with a throwaway key and a feed on 127.0.0.1. `pnpm staging:clean` removes
    all of it.
  - **The 1.x end is real.** 1.37.3's source is in this repo's own history (`a50aedc4`), so the kit rebuilds
    it with the staging identity, key and feed (18 minutes, once). It runs in 1.x's release-QA mode, which
    keeps it away from the real 1.x's data, keys and providers.
  - **`pnpm staging:drill` passes** (10 of 11 times on this code, the last time merged with M4 and M5; the
    one failure was a crash of 1.37.3 itself, below). 1.37.3 updates itself to 2.0.0, and 2.0.0 to 2.0.1
    with a thread kept. 2.0.1 refuses a file with another file's signature, and an old signature under a
    new version. With a Run going, Cancel changes nothing, and Stop updates to 2.0.2. Uninstalling keeps
    the data. A fresh install opens from the Start menu, and the updated app had exactly its files. The
    real app and the beta were unchanged each time.
  - **Setup bugs the drill found, fixed here** (PLATFORM-025, PLATFORM-041). After the app exits, Defender
    and Windows' app inventory service open its files again and again for a fraction of a second. About one
    update in nine stopped halfway on "Error opening file for writing: mythra-node.exe", and once a silent
    uninstall did nothing. Setup's helper has a new step, `--installer-clear`: it moves the old program
    files into a folder beside them and deletes it, all or none, so setup writes new files where nothing
    is. That also removes the last version's engine files, which an update used to leave. The drill holds
    a file the same way during one update; under that hold, the earlier setup failed (tried once).
  - **A crashed window now comes back** (PLATFORM-021, in a commit of its own). The drill met this too:
    RivaTuner's overlay, which runs on this PC, takes WebView2 down in about 1 start in 25, two or three
    seconds in. The window then stayed white, without even its close button, while the engine and the tray
    went on. The registry already said that the shell brings it back, but nothing did. `revive.rs` does now:
    a new window, or a reload when only the page's process died, and a question once that has happened
    twice in two minutes. 1.37.3 crashes the same way and doesn't recover, so the drill opens it again.
  - **UI:** Settings › General ends with an Updates group (decisions/0015). Shots of the real app, light and
    dark, with the native questions: `%LOCALAPPDATA%\mythra-dev\shots\updates\`.
  - **Left for the release** ([update-drill.md](../operations/update-drill.md#at-release-time)): the same on
    the published files in a second Windows account, a 1.x with an agent at work (its QA mode blocks
    agents), and 1.37.3 finding 2.0 in the real feed, which can only happen after promoting. If one of
    those fails, the 1.38.0 bridge is described there; 2.0 would then need a feed address of its own.
  - **Seen, not fixed:** a toast clicked in Windows' notification center does nothing, whatever it's about
    (apps/desktop/README.md, "Gaps"). The protocol's `engine` topic is declared but the engine refuses it.
  - **Tests:** `release.test.mjs` (16: the signature check, the flags, one feed from both halves, and every
    case in which nothing may be uploaded or promoted, against a stand-in for `gh`), `continuity.test.mjs`
    (7), `steps.test.mjs` (1: a step at its limit ends all it started and shows its log),
    `Updates.test.tsx` (2), and in the shell `installer.rs` (3 more), `updater.rs` (1) and `revive.rs` (1).
  - **`pnpm check`:** passed in 76.1 s, merged with `main` at `99459a3a` (199 test files, 1529 tests,
    1 skipped).
- **M4.5 Full Receipt (2026-12-21, branch `t3/full-receipt-findings-review`):**
  - **What you see.** A task with two or more attempts opens on one table: a column per attempt, a row for
    each done criterion, check, risk and so on. Each column's head says where the attempt stands, how long
    it ran and what it cost, and pressing it chooses that attempt: everything below is then about it, Keep
    and Land included. "Compare with A" puts another attempt's diffs beside its own, file by file.
  - **Findings.** Press a line number in a diff, or drag over several, and write what should change: a
    blocker, something to fix, or a note. It stays under those lines as the attempt goes on. Once they're
    gone it says "Outdated", with what they said, and stays in the list until you resolve it.
  - **Request changes** shows the message to the attempt's agent before anything goes: the open findings,
    worst first, and the Done-when commands that fail on its files. You can edit it, and one press sends
    exactly that, once. While the agent works it waits in the queue.
  - **For M4.7 (Second opinion).** `Finding` in `@mythra/protocol` has the agreed fields, plus three optional
    ones that only the engine sets: `receiptId` (which Receipt's diff the lines are in), `outdated` and
    `quote` (what the lines say). Write one with core's `engine.locateFinding` (outside a lane: it asks
    Git) and `engine.addFinding` (in your transaction, on the global lane), with `source: "review"` and
    `reviewRunId`. A range with a line the diff's file doesn't have is refused (INVALID_PARAMS), so expect
    that of a model's. The UI already names those "Second opinion". `core.committed` is now a set of
    listeners.
  - **Following lines** (lifecycle.md §9.5) is a pure function of the lines as they were written about and
    Git's patch since, never of the last place found. So nothing drifts, and lines a later run puts back
    are found again. The engine does it after every Receipt and at its start, and writes the answer only
    while that Receipt is still the newest.
  - **Protocol, all additive** (protocol.md §5.4a, capability `findings`): `findings.add`, `.resolve`,
    `.reopen`, `attempt.changesPreview`, `attempt.totals`, `task.findings`, `ReviewRef` kind `finding` and
    `diff.file`'s `from`. `attempt.requestChanges`, declared since M0.4, is served now. **Migration v15**
    (`findings`).
  - **Decided here:**
    - No finding blocks Keep or Land. The user's word closes one: sending doesn't, and an agent can't.
    - "Cost" is money for an API key and the plan's name for a subscription, with what it would be at API
      prices in the tooltip. It includes the attempt's sub-agents; the time is its own runs'.
    - Only commands that fail on the files as they are now go into the message. A statement nobody signed
      off isn't a failure, and one the user accepted isn't asked for again.
    - `AttemptRow` is gone: the table replaces the attempt list M4.3 put on the Receipt.
  - **Found on the way, and fixed:**
    - A landed attempt's Receipt couldn't show its diffs any more, because its worktree was gone. They're
      read from the project's repository now.
    - A renamed file's diff showed the whole file as new. It shows what changed.
    - An edited commit message stayed in the Keep dialog when you went to another attempt's Receipt.
  - **Tests:** `core/findings/lines.test.ts` (21 rows of where lines go, against Git's own patches) and
    `message.test.ts` (8, the message). `apps/engine/features/findings.test.ts` (3 on one attempt, with a real
    engine and Git): findings follow a rename and a rewrite, a crash loses none, a resolved one rests, two
    clicks send one message, and an attempt's totals count its sub-agents. Web: `receipt/diff.test.ts` (7:
    which lines a selection is about), `matrix.test.ts` (2: each attempt's own evidence, and a pass that
    proves nothing isn't drawn as one) and `Review.test.tsx` (2: a finding is added once, on the picked
    lines, and survives a refusal and a run that ends meanwhile; the message is sent as edited, once).
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\receipt\`: `side-by-side`, `compare`, `pinned`,
    `outdated`, `write`, `request-changes`. `pnpm dev:ui` seeds them on "Round invoice totals to whole cents"
    (`dev/seed-attempts.ts`).
  - **Left open:** a finding can't be edited (resolve it and write another), and nothing marks the ones
    already sent. A block moved into another file isn't followed; it's outdated, with its text. From M4.1's
    list: a note on a sign-off, picking a reproduction check in the Add dialog, and saying "I looked" for a
    reproduction that passed after the attempt changed its tests.
  - **`pnpm check`:** passed in 38.9 s, merged with `main` at `94e249cd` (206 test files, 1585 tests,
    1 skipped).
- **M4.7 Second opinion (2026-12-21, branch `t3/second-opinion-review-m4-7`):**
  - **What you see.** The Receipt has a "Second opinion" section. "Ask for one…" opens a dialog that says who
    reviews (a model and an account of any provider but the author's), who pays, what's left on that plan and
    what the reviewer gets. An API key is said in bold: "An API key pays for this review". "Start review"
    starts one. Its line says "Reading the changes", with the time and Cancel, and then "1 blocker, 2 to fix,
    1 note", what it thinks of the change as a whole, how long it took and what an API key paid.
  - **What it finds are findings like yours** (M4.5): in the same list, marked "Second opinion", under their
    lines in the diff, followed as the attempt goes on, resolved by you, sent by Request changes. One about a
    place the diff doesn't have (a file the attempt never touched, lines that aren't there, the change as a
    whole) says "Not on a line of the changes", and its text starts with the place it named. What can't be read
    as findings is shown as the reviewer wrote it, so a garbled or cut-off answer loses nothing.
  - **It can only read.** It works in a throwaway copy of the Receipt's files, beside the state folder
    (`~/.mythra/code-reviews`), in its provider's read-only mode and without Mythra's agent tools. Whatever it
    asks for is refused, and the Receipt says how often. The copy is hashed again at the end: if a file changed
    all the same, the review failed. Files that tell agents what to do (`AGENTS.md`, `.claude`, `.codex`, …)
    are in the copy as they were before the change, so an author can't instruct its own reviewer.
  - **Only the user starts one** (lifecycle.md §9.6, one pure reducer). Nothing retries or repeats it: after a
    crash or a restart it has failed. One runs per attempt at a time. Idle exit and a drain wait for it, and the
    tray's "Stop running work" cancels it.
  - **Protocol, all additive** (protocol.md §5.4b, capability `secondOpinion`): `review.start`,
    `review.cancel`, `ReviewRun` and `task.reviewRuns`. **Migration v16** (`review_runs`). provider-kit's
    `OpenOptions.readsOnly` asks an adapter to take away every tool that isn't for reading.
  - **Changed in M4.5's code.** A `Finding` with an empty `path` and lines 0 to 0 is on no line
    (`engine.unpinnedFinding`). Only a second opinion's can be: `findings.add` still refuses it. `place.ts`,
    `message.ts` and the Receipt's list know it. `attempt.totals` leaves out what a review used, or an attempt
    on a plan would look as if it had cost money. Spending limits and the Usage page do count it.
  - **Decided here:**
    - What the author says about its own work isn't in the brief, so the reviewer judges the change and not the
      claims. It gets what each check found, not the output.
    - A provider can review if it isn't `Receipt.provider` and has a `readOnly` permission mode. The dialog
      suggests the first with room on its plan, and nothing starts at a plan's limit.
    - Findings never hold back Keep or Land, and the end of a review is no Inbox entry and no notification.
    - What it wrote is kept when it fails, takes over 30 minutes or the engine stops, but not when you cancel.
  - **Quirks.** CLAUDE-035 is active now: a session that may only read gets `Read, Glob, Grep` as an allowlist
    and none of the folder's settings. CODEX-056 covers the new folder. CODEX-048 has one more open question:
    whether a read-only turn adds a trust entry to the user's config.toml, which would be one per review.
    (It doesn't; M2.3 below.)
  - **Tests:** `lifecycle/review.test.ts` (20), `features/second-opinion.test.ts` (4 on one attempt, with a
    real engine and Git: the brief, a good answer, half a one, prose, a file that changed, cancel, a crash),
    `second-opinion-reply.test.ts` (8: what models make of "answer in JSON"), `-session.test.ts` (3: refusals,
    and nothing sent when someone else would pay), `-copy.test.ts` (1), `findings/place.test.ts` (1), one more
    in `provider-claude/setup.test.ts`, and `receipt/SecondOpinion.test.tsx` (3: the API key is said, two
    presses start one review, none starts at a plan's limit, nothing it said goes missing).
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\second-opinion\`: `findings`, `running`,
    `dialog-api-key`, `dialog-plan-limit`. `pnpm dev:ui` seeds them on "Round invoice totals to whole cents"
    (`dev/seed-second-opinion.ts`).
  - **Left open:**
    - No real provider has reviewed anything yet, because that costs money. The first real one of each (M4.9)
      should confirm Claude's tool list in `init.tools` and compare config.toml before and after Codex.
    - Only Codex has a sandbox under its read-only mode, and OpenRouter, which runs on it. With Claude and
      Cursor the refusals and the hash at the end are what holds, and the dialog says so. A Codex reviewer can
      still use MCP servers from the user's own Codex settings.
  - **`pnpm check`:** passed in 59.2 s, merged with `main` at `c7dcf77f` (213 test files, 1630 tests,
    1 skipped).
- **M1.9 Kill and reopen, the PC half (2026-12-21, branch `t3/kill-reopen-tests-codex-fixtures`;
  decisions/0014):** the parent box stays open for the Mac.
  - **How it works.** Every test ends a process it started itself, by its handle, and looks at the next
    start through a real client, as the UI does. The engine runs as its own process with the fake
    provider behind `mythra-spawn`, so nothing is paid. To hit a moment and not a time, the tests stop
    Git, `gh`, a provider's open or an answer at a chosen step (`src/testing/holds.ts`) and kill there.
  - **The engine killed** (`apps/engine/src/`):
    - `kill-reopen.test.ts`, one kill with everything going on at once. A running tool with an open
      approval: the turn is `interrupted`, the late answer refused. A send the provider hadn't
      confirmed: delivery unknown and held. An answer the user gave that the provider hadn't got:
      claimed once, never given again. A queued message: held, sent once when released. Sub-agents:
      one that had finished, one at work, one whose provider was opening, one whose worktree was being
      made, and a launched thread at the same point. Every process below the engine is gone, the leases
      are free, and the new engine sends nothing by itself.
    - `kill-reopen-land.test.ts`, one kill with twelve threads each at another step. Keep with its commit
      made. Land with the attempt's files moved, with Git still writing the project folder's files, with
      main moved, the worktree removed, the push landed, the pull request opened. A plan's tick with the
      folder moved, and a plan item's worktree half made. A check, Land's own check, and a second opinion
      with its reviewer at work. The UI shows what Git says, no folder stays half moved, nothing is
      committed, pushed, opened or asked twice, and each can go on.
    - `kill-migration.test.ts`: killed inside a migration on the start after an update. The next start
      finishes it, and each start's backup is whole. `store/crash.test.ts` covers a cut backup.
    - `mcp/restart.test.ts`: halted between two commits about a sub-agent, seven places.
  - **A provider killed** under a running engine (`kill-provider.test.ts`): with a tool at work and an
    approval open the turn fails and the next message resumes; before it confirmed a send, delivery is
    unknown and nothing is sent again.
  - **The app killed** mid-approval (`kill-shell.test.ts`): engine and agent go on, the reopened app
    answers exactly once, and quitting ends them all. A stand-in plays the Tauri shell's part.
  - **Leak guard** (`scripts/leak-guard`, on for every test file through `vitest.config.ts`). Each test
    worker joins a Windows Job Object of its own, so the guard sees everything its files start, also
    where the processes in between are gone. After a file's last hook it waits up to 10 s for them to
    end; what still runs then is ended, and the file fails, naming the command, the PID and the test. A
    file that never got that far (its worker died, or its cleanup threw) is checked by the run, which
    fails and names it. Off Windows it covers direct children.
  - **Bugs found and fixed.** Each has a test that fails on the old code, except the one marked (read).
    - *Land, Keep and ticks.* Land killed between moving the files and the branch left an attempt that
      couldn't be landed or kept, or staged changes in the project folder that the user never made; a
      plan's tick did the same, and was then refused for good (GIT-032). A merge that had landed was
      shown as interrupted for good, and didn't say its item wasn't ticked. Keep cut after its commit
      left staged reversals that blocked Land.
    - *Git and a killed engine.* Since M7.6 the engine starts the real Git, and Windows ends that one
      with the engine. A crash during Land left the project folder locked with a file missing. Commands
      that may write the user's files, index or branches are now started detached, so they finish; the
      others still share the engine's console, as M7.6 wants (PLATFORM-038). Commands that write a work
      tree get ten minutes, not one, since the limit now ends the real Git too (read).
    - *Worktrees.* A half-made one could never be made again, so that thread's first message couldn't
      run (GIT-028), and it came back from the wrong files: a sub-agent's from HEAD, a plan item's from a
      later commit. Making several at once in one repository failed about once in 1,000 on a busy PC, and
      the message wasn't sent (GIT-008). So did several snapshots of one folder at once (GIT-033).
    - *Starting again.* The engine didn't start ("database is locked") when another program had the
      database open at that moment. A backup cut short passed for a good one, and could push the good
      ones out (PLATFORM-039). Copies of the repository's index that a crash left in the temp folder
      stayed for good; they go after a day now (`packages/git/src/scratch.ts`).
    - *Sub-agents.* A result nobody had claimed yet, or one being steered into the parent, was lost; one
      could be held and given as well; one that had finished was reported as interrupted; one whose
      provider was opening stayed "working"; a paid launch waiting for approval could never be approved.
      All of it is settled in one place now (`packages/core/src/delegation/recover.ts`; lifecycle.md
      §10.4, subagents.md §4.6).
    - *Second opinions.* What one had used was saved only once its copy was gone, so a crash during a paid
      review left that out of the spending limits. It counts as soon as the provider reports it now, as a
      turn's does (protocol.md §5.4b).
    - *Processes.* The Node fallback spawner cut `taskkill /T` short after 3 s and ended the root itself,
      which left the rest of the tree running with nothing pointing to it (PLATFORM-037). That is how a
      busy PC can end up with idle node processes like the 36 of 2026-12-19.
    - *Terminals.* A terminal's late output ended the engine with `EPIPE`, which M4.1 had seen once, and
      so did a new size for a terminal whose command had ended at once (PLATFORM-042). Closing one
      signalled the shell's old PID five seconds later (PLATFORM-027).
  - **Decided here: the kill tests stay in `pnpm check`,** with no opt-in script. Three pairs of runs of
    the whole suite, in turn: 48.1, 48.6 and 75.1 s with them, 55.2, 38.9 and 51.1 s without. That's
    about 9 s, less than another session on the PC adds.
  - **Left open:**
    - Git itself ended while it writes files (a power cut) isn't covered. Git commands that write
      outlive a killed engine on purpose, and recovery waits for them (PLATFORM-038).
    - During Land, Undo or making a worktree, a one-word Git filter that starts a console program can
      flash a window (PLATFORM-004).
    - A launched thread doesn't record which files it asked for, so a worktree that has to be made again
      uses the launcher's and says so in a notice.
    - By reading: a kill just between sending a plan's item and pinning its done criteria would leave
      them unpinned.
    - The process tests need a current `mythra-spawn` build and skip without one.
  - **Numbers:** the quirk this branch first called GIT-027 is GIT-032; M7.6 has 027.
- **M2.3 Codex recordings (2026-12-21, same branch):** the contract suite runs on what the installed
  Codex 0.177.1 really says; the hand-written frames it ran on before are gone.
  - **Recorded** (`packages/provider-codex/fixtures/codex/`; how: docs/providers/codex.md, "Recordings").
    On the ChatGPT sign-in, with four tiny turns on gpt-6-luna: `login`, `plain`, `approval`,
    `interrupt`, `steer`. For free, with the same Codex and a stand-in for OpenAI's servers on this PC:
    `resume`, `question`, `usagelimit`, `crash` and `windowslogin.json`. `askfirst` and `sandboxcwd` are
    the older recordings, with their folders renamed.
  - **The large Windows login.** The real login is 3,923 bytes and Credential Manager takes 2,560. A
    decoy of 4,236 bytes fails there with Codex's own error, and signs in with the config Mythra writes
    for an Isolated home and for an extra account. A test compares today's configs with the recorded
    ones (CODEX-004).
  - **Privacy.** Folders, ids, names, plan use and MCP servers are replaced before a recording is
    saved, and `recordings.test.ts` fails when one holds a path, an address, a token or a real id.
  - **The user's Codex home is as it was:** `config.toml` and `auth.json` have the same checksums as
    before, no session was saved, no trust entry added, and no memory job started or stopped.
  - **Bugs found and fixed:**
    - Every failed Codex turn read "Codex reported a system error." and lost its reason. So a plan at
      its limit was never recognised, and "Continue on another account" (M3.38) couldn't appear for
      Codex. The hand-written frames had the order wrong, which is why the tests passed (CODEX-015).
    - When Codex exits during a turn, the message was full of terminal colour codes (CODEX-068).
  - **Learned about Codex:** a thread that is saved starts Codex's own memory jobs, and stopping Codex
    soon after leaves them marked as running (CODEX-067). Mythra's one-off turns don't start any. The
    three jobs from 2026-12-20 were still marked as running on 2026-12-21.
  - **For Morgan:**
    - Codex adds every project it works in to `config.toml` as trusted, except in Read only (so not for a
      second opinion). A project's worktrees share one entry. Mythra can stop that by telling Codex
      itself, but then a folder the user marked "untrusted" would count as trusted (CODEX-048).
    - `gpt-6.3-astra` lists a new effort, `persistent` ("Keep working on long-running tasks"). Mythra
      offers it as it is (CODEX-006).
    - A turn that ends by itself can leave a command running, shown as cancelled. Only Stop ends those
      (CODEX-051).
  - **`pnpm check`** (both items): passed in 51.9 s, merged with `main` at `ee694d28` (222 test files,
    1685 tests, 1 skipped).
- **M4.6 Full Desk (2026-12-21, branch `t3/desk-ordering-keyboard-budget-headroom`; product.md §2.8 and §2.11):**
  - **What you see.** The Inbox lists every task now, not only what waits on you: Needs you, Failed checks, Ready to
    review, **Ready to land** (kept, not landed yet), then Running, Follow-ups waiting and Idle, folded because nothing
    in them waits on you. A sentence under the title says how it's ordered. You can **pin** a thread on top and
    **move** one up or down; both last, and "Back to the default order" takes the moves back. While the page is
    open a row keeps its place, and a new one goes in where the order says.
  - **Without a mouse.** J/K, Enter, T, R, Ctrl+Enter, Ctrl+Backspace, L, E, P, Alt+↑/↓. `?` shows them all, and so
    do Settings › Keyboard, the row's new ⋯ menu and Ctrl+K. What can't be done says why on the row. After an
    answer, a Land or an archive, focus is on the next row. No key is taken from a text field, a terminal, or a
    menu or dialog that's open. Neither a held key nor a second quick press answers two requests.
  - **Disk space.** The Inbox ends with a line on what Mythra's worktrees and snapshots take. The dialog behind it (also
    in Ctrl+K) has the parts, a **budget** (off until you set one) and a cleanup by Land's rules: work that's done
    with is picked already, a thread that could still go on only when you pick it, and what stays says why.
  - **Before an extra run.** Try another approach and sending plan items show what's left on the sign-in they'd use.
    Nothing starts until you tick "Start it anyway" when it's billed to a key or a cloud account, when a plan
    window is used up or may not have the room, or when it would go over the disk budget. More runs, another model
    or account, or a new reason asks again. Nothing picks another account by itself (decisions/0013).
  - **Engine** (`packages/core/src/disk/`): it measures one folder at a time, in the background, while a client shows
    the sizes or asks, and keeps the last ones across a restart. A file pnpm links from its store isn't counted,
    because removing the worktree wouldn't free it. A sub-agent's worktree over the budget is refused with
    `disk_budget` (subagents.md), before anything is created.
  - **Protocol, all additive** (protocol.md §5.10b, capability `disk`): the `disk` topic, `disk.measure`, `disk.preview`,
    `disk.clean`, `settings.inbox` (pins and moves), and `worktrees.diskBudgetBytes: null` in a patch to turn the
    budget off. **No migration:** the sizes are one row in `meta`.
  - **Second opinion (M4.7) keeps a check of its own.** It landed while this was being finished. Its dialog says who
    pays, shows what's left and doesn't start at a plan's limit, but it asks for no tick on an API key or near a
    limit. The Receipt isn't this item's, so that's unchanged. `useStartGate` and `StartNotice`
    (`apps/web/src/usage/StartCheck.tsx`) would make it ask the same way: give them the provider, account, model,
    project and number of runs, and keep the button off while `gate.waits`. They count a worktree per run for the
    disk budget, and a review makes none, so that part needs a switch. Its copies do count in the disk sizes.
  - **Decided here:**
    - The agreement is asked in the app, not by the engine. No provider says what a run will take, so the room is a rule
      of thumb: 20% of a window of hours, 10% of a daily one, 5% of a weekly one and 3% of a monthly one, more for
      many runs at once. Figures older than 15 minutes are dated.
    - The budget never blocks a new thread (a quiet note says it) and never deletes anything.
    - It has one home, the Disk space dialog. Settings doesn't repeat it.
    - Stale results don't move a row (M4.2 left that open): the engine knows whether results are stale only for threads
      somebody has open, so the order would depend on what you looked at.
    - A reproduction run never calls a model (M4.4), so it needs no check.
    - In Ctrl+K, Allow and Deny are for the request that was selected when it opened, and never the first row.
  - **Found on the way, and fixed:**
    - A dialog stopped hearing Esc and Tab when the button that had focus was turned off.
    - Deliver and Dismiss on held sub-agent results could only be clicked. They have the keys of Allow and Deny now.
    - Two quick presses of Ctrl+Enter, or a slow double click on Allow once, allowed two commands, the second one
      unread: its card opens where the answered one was. An item the page selects by itself takes no answer for half
      a second now.
    - Git's reason for a kept branch read "1 commit(s) on … aren't on any other branch". It says "It has 1 commit no
      other branch has."
    - Removing a worktree could lose work a clean `git status` hides: commits on a detached HEAD, which its branch
      doesn't have, and somebody else's worktree in an ignored folder inside it (Claude Code makes them in
      `.claude/worktrees`). Such a worktree stays now and says why, for Land's cleanup and for removing a thread too
      (`packages/git/src/hidden-work.ts`, GIT-034). One with submodules says that as well: Land merged, and then
      called itself failed because of them.
  - **Tests:** 95 in 11 new files, about 4 s together. `inbox/order.test.ts` (13: the default order, pins, moves, and
    rows that stay put), `useInboxKeys.test.tsx` (16: each key, nothing taken from fields and dialogs, a second quick
    press answers nothing, moves saved in turn), `view.test.tsx` and `palette/inbox.test.tsx` (1 each),
    `usage/start-check.test.ts` (22: windows, old figures, resets, keys, cloud), `StartCheck.test.tsx` (3: the real
    dialog on an API key starts nothing until it's ticked), `disk/words.test.ts` (17), `protocol/disk.test.ts` (10:
    the budget), `core/disk/sizes.test.ts` (7), `core/disk/disk.test.ts` (1, with a real engine and Git: cleanup keeps
    what has changes, is in use or changed since you looked, and the sizes survive a restart) and `git/disk.test.ts`
    (4). One more in `git/worktrees.test.ts`: the work a clean status hides.
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\desk\`: `inbox`, `keys`, `palette`, `disk`,
    `headroom-attempt`, `headroom-plan`.
  - **Left open:** the first measurement of many big worktrees can take minutes (nothing waits for it, and the numbers
    fill in). A file some program holds open can leave a worktree half deleted, as with Land's cleanup (M4.8).
    Discarding an attempt doesn't commit its changes, so its worktree stays until its thread is removed (Edit in the
    sidebar, which asks first); Disk space says so. That removal, once you agree to lose the uncommitted changes it
    counts, still takes what the status hides: it doesn't count it. **On a thread page** two quick presses of
    Ctrl+Enter still answer two open requests: `requestKeys.ts` and the empty composer's Ctrl+Enter skip only a held
    key. That isn't this item's code, so it's unchanged.
  - **`pnpm check`:** passed in 66.6 s, merged with `main` at `942141eb` (233 test files, 1785 tests, 1 skipped).
- **M7.7 README, user docs and release notes (2026-12-21, branch `t3/readme-user-docs-release-notes`):**
  - **What's there.** `README.md` is a front page for people who use the app; setup, commands and layout moved to
    `docs/development.md` and were brought up to date. `docs/guide/` has twelve short pages and an index, with six
    screenshots of the sample data (676 KB). `docs/releases/2.0.0.md` has the notes: what 1.x users must know
    first, what's new, what was dropped and why, and the known limits.
  - **How it was checked.** Every name in bold was looked up as visible text in `apps/web/src` or the shell, and
    what the pages say the app does was checked against the code, the specs and this log. Links, anchors and
    images resolve. Nobody outside the project has read the pages yet.
  - **Decided here:**
    - The guide calls the Desk **Inbox**, because the app does (decisions/0008).
    - One page more than the item asked for, "Working in a thread": access levels, queue and steer, Undo and Hand
      off had no other home.
    - The release notes list as dropped only what the plan and the decisions record. From PLAN.md's "Not
      planned", three things aren't there because 1.x never had them: a race between models at the start, hidden
      provider names, and telemetry.
  - **Before 2.0.0 is published** (the list is in `docs/releases/README.md`): the version is still
    `2.0.0-alpha.1`, so `release:publish` looks for `2.0.0-alpha.1.md` until it's raised to `2.0.0`. "Windows only
    for now" is wrong once the Mac half is in the release. The unsigned-installer lines follow D6.
  - **Found on the way, not changed:**
    - **A thread can be stuck for good after a restart, because the app has no button for it.** A message that was
      still waiting to start when the engine stopped (behind another thread in the same folder, say) comes back with
      the hold `engineRestart`, and one that was being sent with `deliveryUnknown`. Only `thread.releaseHold` and
      `turn.resolve` clear those, and nothing in `apps/web` calls either. A new message just joins the queue, and
      Send now is refused. With `deliveryUnknown`, so are Stop, Archive, Keep, Land and Hand off. It doesn't take a
      crash: a normal quit or an update stops only turns that started (`readLiveWork` in `activity.ts`), and a
      provider that dies before it confirms a send does it with the engine still up. Seen with the fake providers.
      The notes and the guide say to start a new thread.
    - **Another provider's model, picked in a started thread, gets none of the conversation, and nothing says so.**
      The new provider is asked to resume the old one's session, and starts a new one when it can't (`sessionPlan`
      in `account-session.ts` and `openOn` in `providers.ts` don't look at the provider). Seen with the fake
      providers. The guide points to Hand off for this.
    - **Every user's agent is told that the user is called Morgan.** 25 lines of text that ship say so ("work
      Morgan should be able to open and steer"): the tool descriptions and instructions in
      `apps/engine/src/mcp/descriptions.ts`, and answers to agents in `mcp/tools.ts`, `core/src/delegation`,
      `core/src/followups` and `protocol/src/mcp/followups.ts`. "The user" would do.
    - The uninstaller's "Delete the application data" also deletes 1.x's threads, because the release keeps 1.x's
      identifier. The notes and the guide warn about it.
    - The same two buttons have different names in a thread (Allow, Allow for this session) and in the Inbox
      (Allow once, Allow for this thread). The guide gives both.
  - **Left open:**
    - 1.x's own README lists things 2.0 doesn't have and no decision mentions: the local site preview, project
      knowledge, editing the global instruction files in the app, project profiles, several linked pull requests
      per thread, cloning and publishing a repository, and staging files by hand. The notes don't name them; they
      ask people to say what they miss.
    - Not tried with a real account, so described from the code: OpenRouter, Cursor, a second opinion, and moving a
      conversation between two accounts.
  - **`pnpm check`:** passed in 69.3 s, merged with `main` at `e93f2fc7` (233 test files, 1786 tests, 1 skipped).
- **Release blockers from M7.7 (2026-12-21, branch `t3/fix-m7-release-blockers`; towards M7.8, decisions/0014):**
  four problems M7.7 found while writing the guide and left alone. All four are fixed. No plan item is ticked.
  - **What you see:**
    - **A restart no longer leaves a thread stuck.** A message that never went out says "Mythra restarted before the
      agent got this message": **Send it now** or **Don't send**. One nobody confirmed says "Mythra can't tell
      whether the agent got this message": **Send it again**, **It arrived, carry on** or **Don't send**. The card
      is above the message box and in the Inbox. Nothing goes out without a press. After it the thread takes
      everything again: messages, Stop, Archive, Keep, Land and Hand off.
    - **Another provider's model asks first** (product.md §2.12). Picking one in a thread with a conversation opens
      "Continue on Codex?": **Hand off…** (Hand off, on that model), **Start fresh on Codex**, or Cancel. Nothing
      changes before that. After a fresh start, a note under the box says what the next message will do, and the
      thread keeps a warning line where the new agent began. Another model or account of the same provider asks
      nothing and keeps the conversation, as before (M3.38).
    - **One set of names for permission answers:** Allow once, Allow for this thread, Deny. The same on the thread's
      card, in the Inbox, in Ctrl+K and in the record.
    - **User guide** is in Ctrl+K ("help" finds it) and in Settings › General. It opens in the browser, also while
      the engine is away.
  - **Engine:**
    - The commands for a held message were there (`thread.releaseHold`, `turn.resolve`, `turn.stop`); no button used
      them. One rule changed: dropping a message that waited (Stop or Archive, T4) also lifts the `engineRestart`
      hold about it. Before, the thread stayed on hold with nothing left to answer.
    - A session resumes only on the provider and the account that made it. `providerSession.provider` says whose it
      is; in a thread from before, it's the provider the thread is on. An agent that starts without the
      conversation so far is always said in the thread, once (notice `freshStart`). That includes a provider that
      lost its own session, which nothing showed either.
    - Both are additive in the protocol, and there's no migration.
  - **Decided here:**
    - "Send it again" is never the highlighted button and no key presses it: if the first one did arrive, it repeats
      the work.
    - A thread that an older build left on hold without a message gets one button, **Carry on**.
    - A sub-agent on hold is in the Inbox, the one exception to decisions/0006: its parent agent can't answer for
      its message.
    - Going back to the first provider before anything is sent goes on with the conversation, on the account it's
      on. A sub-agent's thread can't be handed off, so it offers only the fresh start.
    - The names go by the kind of answer the engine reports, and adapters keep their own labels. Codex's "Deny and
      stop" keeps its name, because it also ends the turn. The Inbox called it "Deny".
    - The guide opens the way links in Run's output do (`apps/web/src/frame/guide.ts`). Mythra never loads it itself.
  - **Tests:** 23 in 6 new files, about 6 s together. Each fix has tests that fail on the old code.
    `held/held.test.tsx` (9: each choice sends its one command, and no key resends), `core/engine/holds.test.ts` (3:
    a restart, a choice, and the thread is free again), `ProviderChange.test.tsx` (4),
    `core/engine/provider-change.test.ts` (2), `inbox/RequestCard.test.tsx` (3) and `frame/guide.test.tsx` (2).
  - **Tried in dev:ui** with fake providers and an engine that really stopped and started in between: Send it now, Don't
    send (on a message that waited), Send it again, and It arrived. After that a new message was answered, Archive
    worked and Hand off was on offer. Only tests cover Carry on, and Don't send on an unconfirmed message.
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\blockers\`: `1-held-restart`, `1-held-unknown`,
    `1-inbox-held`, `2-other-provider`, `2-hand-off`, `2-fresh-note`, `2-fresh-start`, `3-permission-thread`,
    `3-permission-inbox`, `4-help-palette`, `4-help-settings`.
  - **Left open:**
    - Not tried with a real provider. The guide link wasn't pressed in the app, because that loads the page: a test
      checks the address it hands to the browser.
    - A restart can set a third hold, `checkoutQuarantined`, that nothing clears: `checkout.resolveQuarantine` has no
      handler and nothing polls (L8). It can't happen today, because no adapter reports its process and recovery
      always frees the folder. An adapter that starts to report one needs both first.
    - M7.7's other two findings: agents told that the user is called Morgan was fixed in `293503d5`, and the
      uninstaller isn't part of this.
  - **`pnpm check`:** passed in 50.5 s (239 test files, 1810 tests).
- **Uninstaller keeps 1.x data (2026-12-21, branch `t3/uninstaller-keeps-1x-data`), for M7.8:**
  - **The bug.** The box "Delete the application data" in Tauri's uninstaller deletes the two folders named after
    the identifier, `%APPDATA%\com.kiwi.harness` and `%LOCALAPPDATA%\com.kiwi.harness`. The release has 1.x's
    identifier, so those are 1.x's: its threads, settings, chats and sign-ins. Of 2.0's own data, in
    `~/.mythra`, it deleted nothing (PLATFORM-043).
  - **Now** the uninstaller never deletes anything of 1.x's. Its box says "Also delete my Mythra Code 2 threads,
    settings and keys (1.x data is kept)". Ticked, and after one more question, it deletes 2.0's folders in
    `~/.mythra` and 2.0's three keys, each by its exact name. Without it all data stays, as before (M7.3).
  - **How.** Tauri's script is unchanged. Our hook unticks the box before that script looks at it, and setup's
    helper does the deleting (`--installer-erase`, `erase.rs`). It doesn't follow links, which NSIS's own delete
    does: an added account's folder has links into the user's `~/.claude`. The box's text comes from
    `nsis/English.nsh` through Tauri's `customLanguageFiles`. The continuity values are as they were.
  - **Decided here:**
    - The release leaves the window's own files in `%LOCALAPPDATA%\com.kiwi.harness\EBWebView`. 1.x's window uses
      the same folder, so no part of it is 2.0's alone. 2.0 has only its look and what was open last in there.
      The beta's identifier was never 1.x's, so the beta does delete its own.
    - The question's default is **No** (keep the data), and Escape cancels the uninstall.
    - `uninstall.exe /S /DELETEAPPDATA` deletes without asking. An update never deletes anything.
    - Whatever a program still has open after 10 s is left, and the uninstaller says so.
  - **How it was checked.**
    - `pnpm staging:drill`, twice, every step. A real 1.37.3 still updates itself to 2.0. A plain uninstall keeps
      all of 2.0's data (seven folders, three keys). One in the window with the box ticked deletes all of it. After
      both, 1.x's stand-in files and key, the window's files and the folder an account links to are still there.
      The real app, the beta and the real 1.x's data folders were as before.
    - Tauri's uninstaller, compiled with the old hooks and with ours, in a throwaway profile folder. With the box
      ticked the old one deletes 1.x's data and keeps 2.0's. Ours keeps 1.x's every time: not ticked, ticked with
      Yes, No and Cancel, silent, an update, with a file held open, and with the program deleted by hand.
    - `scripts/uninstaller.test.mjs` (4 tests) fails with the old hooks. Four new tests in `erase.rs`.
  - **Shots** in `%LOCALAPPDATA%\mythra-dev\shots\uninstaller\`: `release-page`, `page-ticked`, `question`,
    `done`, and `old-page` for comparison.
  - **Docs:** the guide says what the box deletes and what stays, and the release notes no longer warn about it.
  - **Left open:**
    - **Mythra Work has an uninstaller of its own, and its list for Mythra Code is 1.x's** (`src-tauri/catalog.json`
      in that repo). Uninstalling 2.0 there deletes 1.x's caches in both `com.kiwi.harness` folders, which is
      ticked from the start, and with "Chats, projects and settings" ticked also 1.x's threads. 2.0's own data
      isn't in the list. That has to change in Mythra Work before 2.0.0 is published.
      **Done in Mythra Work 0.2.1** (published 2026-12-22): its groups for Mythra Code switch by installed
      version. Below 2.0.0 (pre-releases included) it's 1.x's list as before. From 2.0.0 it's 2.0's folders
      (`~/.mythra/code`, `code-window`, `code-worktrees`, ...), with 1.x's leftovers as two separate choices
      (cache ticked, conversations not). See `docs/UNINSTALL.md` §3.1 in that repo.
    - The real identity itself, which can't be tried on this PC. It's in the release-time steps now (step 5 in
      `update-drill.md`, in a second Windows account).
    - 1.x's own uninstaller still has Tauri's box. It runs if someone starts 2.0's setup by hand over 1.x and
      leaves "Uninstall before installing" chosen. The box isn't ticked there unless they tick it.
    - 2.0's window could have a WebView2 folder of its own (a small change in the shell). Then the uninstaller could
      delete that too. It would have to come before 2.0.0, or people lose their theme and layout once.
  - **`pnpm check`:** passed in 48.0 s, merged with `main` at `c169e81e` (240 test files, 1814 tests).
- **M4.9 Acceptance demo, the PC half (2026-12-21, branch `t3/acceptance-demo-m4-9`; decisions/0014):** the demo of
  PLAN §1 with real agents, twice in Mythra and once in a separate T3 Code. Times, mistakes, missing evidence and
  what to fix are in [research/acceptance-demo.md](../research/acceptance-demo.md).
  - **The answer:** Mythra meets the bar on this PC. Opened again after the close, it showed both attempts after
    0.5 s, and the three questions were answered after 10 s, without a conversation. T3 Code took 73 s and has no
    answer to "what's still unverified?". The reader was an AI agent, the changed test was staged, and the step to
    another computer waits for the Mac (M6.7).
  - **Found on the way, and fixed:**
    - **No agent on Codex could use Mythra's own tools outside Full access** (reports, sub-agents, follow-ups,
      pictures), and nothing said so. They run at every level now (CODEX-069).
    - **Codex's question about a tool of the user's own** (MCP servers) was refused unseen. It's asked like any other
      now: Allow once, Allow for this thread, Deny (CODEX-070).
    - **A second opinion from Codex had the user's own tools.** Codex uses a tool unasked when it calls itself
      harmless or the user allowed it before, in Read only too. A review starts without them now, and without
      plugins, web search and image generation (CODEX-071). M4.7 had left the servers open.
    - **The table of attempts** says "It changed tests" beside a done criterion's pass too, tells adding to tests
      from changing them, counts the lines, and says "Checks failed" where the Inbox does. An edited script's note
      says that the approved one ran.
    - **Esc closes a project's settings** also after the first Esc left a field, or after Add took its button away.
  - **Settled for M4.7:** real second opinions ran both ways. Claude's had exactly `Glob, Grep, Read` and no MCP
    server (CLAUDE-035), and Codex's left the user's `config.toml` byte for byte as it was.
  - **Tests:** 8, and each fails on the old code. `provider-codex`: `parser.test.ts` (3, on the new recordings
    `mcptools` and `readsonly`, which are free and offline) and `session.test.ts` (1). `web`:
    `receipt/matrix.test.ts`, `receipt/repro.test.ts`, `attempts/data.test.ts` and `frame/keys.test.tsx` (1 each).
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\acceptance\`, numbered in the order of the demo.
    `09a` and `09b` are one Receipt before and after the fixes. The guide's picture of the Receipt is retaken.
  - **Needs a decision:**
    - Should a pass count when the approved script is the only test file the attempt changed? The approved copy is
      what ran, but the flag holds it back (lifecycle.md §9.1), so an attempt that adds a test there looks less
      proven.
    - Should Mythra make Codex ask before every tool of the user's own at Ask first? The ones that call themselves
      harmless run unasked. `default_tools_approval_mode = "prompt"` does it per server; tried offline.
  - **Left open:**
    - Nice to have, in the write-up's section 7: the agent's last message when it filed no report, later messages on
      the Receipt, "Leave them running" on the X, and opening on the Inbox when something finished meanwhile.
    - Cursor as the reviewer: it asks before the user's tools and is refused, but one the user allowed for good in
      Cursor may still run. Not tried.
    - On the PC, Codex wrote a trust line for each demo folder into `config.toml` (CODEX-048). They're removed.
  - **`pnpm check`:** passed in 79.1 s, merged with `main` at `b71ab64a` (242 test files, 1822 tests).
- **2.0's window has a folder of its own (2026-12-22, branch `t3/separate-webview2-data-folder`), for M7.8:**
  - **Before.** Tauri keeps the window's files (WebView2's caches, and the page's storage with the theme and the
    layout) in the folder named after the identifier. The release has 1.x's, so 2.0's window would have shared
    `%LOCALAPPDATA%\com.kiwi.harness` with 1.x's, and the uninstaller had to leave 2.0's part of it behind. It was
    left open in "Uninstaller keeps 1.x data", above.
  - **Now** the release's window has `~/.mythra/code-window`, beside the data root (PLATFORM-044), and 2.0 keeps
    nothing in 1.x's two folders. The uninstaller's box deletes the new folder too, by its exact name. The beta and the
    dev build have theirs where they were. The continuity values are as they were.
  - **How.** One function names the folder (`window_files` in `paths.rs`). The window is made with it (`chrome.rs`),
    and the uninstaller's helper deletes what it names (`erase.rs`).
  - **What only the window keeps:** Settings › Appearance, which panels are open and how wide, the thread that was open
    last, the project picked last in New thread, and the view of the Usage page. Everything else is in the engine.
    Nothing is moved over: a 2.0 with the release's identity was never published, and 2.0 never read 1.x's settings.
  - **Decided here:**
    - Beside the data root, not in it: the engine sets the permissions of everything in there at every start, just
      when WebView2 starts too.
    - Not in a folder inside `%LOCALAPPDATA%\com.kiwi.harness`: that one is 1.x's, and Mythra Work's uninstaller
      deletes it whole.
    - Not with `dataDirectory` in `tauri.conf.json`, which Tauri would make `%LOCALAPPDATA%\main\…`, and not with its
      `profile_identifier`, which on Windows is a second profile inside 1.x's folder.
    - Only the beta, dev and perf builds use Tauri's folder. A build with any other identifier gets one of its own, so
      a new one can't end up in 1.x's by accident.
  - **How it was checked.**
    - `pnpm staging:drill`, twice, every step. After a real 1.37.3 has updated itself to 2.0, 2.0's window runs on
      `~/.mythra/code-staging-window`, and from then on no file in 1.x's two folders appeared, changed or went: not
      through two more updates, two uninstalls and two installs. A plain uninstall keeps the new folder, and one with
      the box ticked deletes it. With the window forced into 1.x's folder, as before, the new step doesn't pass.
    - By hand on the staging app: a theme picked in Settings is still there after a restart, and after a plain
      uninstall and a new install. `uninstall.exe /S /DELETEAPPDATA` deletes its folder and nothing of 1.x's.
    - `cargo test`: 32, one of them new. `scripts/uninstaller.test.mjs` has a new test, which fails when the release is
      put back in Tauri's folder or the window stops asking `window_files`.
  - **Shot:** `%LOCALAPPDATA%\mythra-dev\shots\window-folder\uninstalled.png`, the uninstaller's list of what it
    deleted and kept.
  - **Docs:** the guide's privacy page has the new place and lists the window's files with what the box deletes. The
    update page and the release notes were right already.
  - **Left open:**
    - ~~Mythra Work's list for Mythra Code needs `~/.mythra/code-window`~~: done in Mythra Work 0.2.1 (above).
    - The Mac (M3.8): WebKit keeps the storage by bundle identifier, so there 2.0 would still share 1.x's. The two use
      different names in it, so nothing clashes. Tauri's `profile_identifier` would separate them (macOS 14 and
      later).
    - The real identity, which can't be tried on this PC. The release-time steps in `update-drill.md` look for the
      folder now.
  - **`pnpm check`:** passed in 49.8 s, merged with `main` at `cc5b255c` (242 test files, 1823 tests).
- **The approved script's pass counts, and Codex asks before it uses your own tools (2026-12-22, branch
  `t3/receipt-pass-and-codex-mcp-ask`; decisions/0016):** the two questions M4.9 left open, decided for the release
  candidate. A coordinator default: Morgan may overrule either. No plan item is ticked.
  - **What you see:**
    - **On the Receipt,** a pass counts when the only test the attempt changed is the reproduction check's approved
      script. It has the green mark, in the table too, and proves a done criterion. The flag stays: "Edited this
      check's script. The version you approved ran instead, so the pass counts". Any other changed test still holds
      the pass back.
    - **Codex at Ask first** asks before each use of one of the user's own tools, also one that calls itself harmless:
      from their MCP servers, their plugins and ChatGPT's apps. Allow once, Allow for this thread, Deny. The other
      three levels and Mythra's own tools are as they were.
    - **Claude Code** needed no change. It asks about every such tool already, whatever its label says (an offline probe
      with 2.1.346, in its registry now).
    - The Access menu's text says nothing about such tools, so it's as it was. The guide explains them (threads.md).
  - **How, on the Receipt.** The edit isn't in the run's `needsReview` any more but in a field of its own,
    `replacedScripts`. So the rule everything reads, a pass counts without `needsReview`, didn't change. The field is
    additive in the protocol, and there's no migration.
  - **How, with Codex.** `default_tools_approval_mode = "prompt"` works per place, and no setting covers them all
    (CODEX-072). So a thread at Ask first names each one in its own config: every server, every plugin's servers, and
    ChatGPT's apps, which do have a setting of their own (`apps._default`). `config.toml` isn't touched. Told to ask
    every time, Codex forgets "for this thread", so Mythra's session remembers it.
  - **Decided here:**
    - A script the attempt wrote for the check, and nobody approved, holds the pass back: that one did run. It says
      "Wrote a script for this check that you haven't approved".
    - What the user allowed for good in Codex's own settings runs unasked. What a plugin's maker allowed doesn't.
    - At Ask first, plugins Mythra can't name stay off, or one that Codex installs meanwhile would join the thread
      unasked. It's there the next time the thread is opened.
    - In a folder Codex doesn't know, a new thread at Ask first starts twice. Codex names the project's own servers only
      once it trusts the folder, which it does by itself at the first start (CODEX-048).
  - **Tests:** 11 new ones and four changed. Nine of these fail on the old code. `provider-codex`: `own-tools.test.ts`
    (2), `openrouter.test.ts` and `parser.test.ts` (1 each). `engine`: `repro.test.ts` (2) and `second-opinion.test.ts`
    (1). `web`: `receipt/repro.test.ts` and `receipt/matrix.test.ts` (1 each). The other six test a function the old
    code doesn't have, or hold on to what must not change.
  - **Recordings,** both free and offline, of the installed Codex 0.177.1: `asktools` (new: a tool from each place) and
    `mcptools` (again). No real turn was used, on Codex or on Claude. The recorder keeps the user's own setup out of
    every recording now, and folders are replaced in keys too.
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\approved-script\`: `table`, `reproduction`.
  - **Left open:**
    - In Edit files and Read only, Codex still goes by what a tool says about itself.
    - A plugin installed on the ChatGPT account also works in a thread on an API key or on OpenRouter, except at Ask
      first. `features.remote_plugin`, meant to keep it out, doesn't do that per thread. Found here, not fixed
      (CODEX-063).
    - Reading an MCP resource isn't a use of a tool, to Codex and to Claude Code. Neither asks about it.
    - Offline, Codex can't say which plugins the account has. After 15 s an Ask first thread starts without them.
    - With two reproduction checks on one task, an edit to the script of one is still a changed test for the other.
    - A pass that an edited script held back before this change stays so until the check runs again.
  - **`pnpm check`:** passed in 46.5 s, merged with `main` at `63631ce4` (243 test files, 1834 tests).
- **M4.9 follow-ups: the X, the Inbox and the Receipt (2026-12-22, branch `t3/demo-followups-inbox-receipt-close`;
  decisions/0014):** points 1 to 4 of the demo's "Nice to have" list
  ([research/acceptance-demo.md](../research/acceptance-demo.md), section 7), and its two conditions that were only
  partly met. No plan item is ticked.
  - **Closing with agents at work.** The X asks **Leave them running**, **Stop them and quit** or **Cancel**. Leaving
    them only hides the window, as "Keep running in the tray" does, and the engine hears nothing of it. Draining and
    quitting are as they were.
  - **Where the app opens.** On the Inbox when a thread finished, failed or began to wait on the user since the window
    was last open, also when it comes back from the tray. Otherwise where it was, which can be the Inbox too now. It
    holds what the engine's Desk says waits now against what waited then (`inbox/news.ts`, `frame/opening.ts`). No
    times are compared.
  - **A task's attempts stand together in the Inbox** (`inbox/groups.ts`): the task's row, then a line for each attempt
    with its letter, model and state. The task's row opens the Receipt with the attempts side by side. The block stands
    where its most urgent attempt belongs, and M4.6's order, pins, keys and steady places go by the block.
  - **The Receipt quotes the agent's last message** when it filed no report, and says that it's the agent's own words.
    The engine keeps it with the Receipt (`Receipt.lastMessage`, at most 16 KiB), so older Receipts have none.
  - **The Receipt says what an attempt was told later:** "1 extra instruction" on its column, and "Got 1 extra
    instruction from you" under its outcome, which opens to the words. It's read from the threads
    (`AttemptTotals.instructions`), so older attempts have it too.
  - Both fields are additive in the protocol, and there's no migration.
  - **Decided here:**
    - The dialog has one choice more than decisions/0007 names. Its default stands: with nothing running, the X quits.
      Enter picks "Leave them running", Escape picks Cancel, and only its own button stops anything.
    - A minimized window counts as open. A page with text that only it has stays, news or not, and Back goes to where
      the app was.
    - A section counts what its title says: two attempts that both ask are two, as in the sidebar. Pin and move take
      the whole task, also an attempt that's started later. Open thread, Land and Archive are for one attempt, so the
      task's row says "Choose one of its attempts first".
    - After an answer to one attempt the next request is selected, not the attempt beside it.
    - An extra instruction is one that reached the agent: a follow-up, a message sent into a run, or Request changes.
      A retry, a wake and a hand-off's briefing aren't.
  - **Fixed on the way:** a double click on a request in the Inbox could allow a command nobody had read (since M4.6).
    Its first half opens the request's card, which can put "Allow once" under the pointer for the second half. On
    other rows the second half opened another task. Now it always goes to the row the first half was on, and only
    opens it (`inbox/useDoubleClick.ts`).
  - **Tests:** 24 new ones, and one of the shell's. `web`: `inbox/groups.test.ts` (11), `inbox/inbox.test.ts` (7),
    `frame/opening.test.tsx` and `receipt/Said.test.tsx` (2 each), and `inbox/useDoubleClick.test.tsx` (1; on the old
    code it sends the answer). `engine`: `receipts.test.ts` (1), and `findings.test.ts` checks one thing more. Shell:
    `only_its_own_button_stops_the_agents`.
  - **Tried in the real shell,** a debug build with an identity of its own, on the sample data and fake agents.
    "Leave them running" kept all of them at work, and starting the app again brought the window back: on the Inbox
    when something had finished meanwhile, else on the thread it showed. Escape changed nothing. After "Stop them and
    quit" the engine and the shell were gone, and the runs were interrupted.
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\demo-followups\`: `1-close`, `2-inbox-attempts`,
    `3-receipt`. The guide's pictures of the Inbox and the Receipt are new too.
  - **Left open:**
    - An agent's messages into a thread it launched look like the user's to the engine. There the Receipt counts both
      and leaves out "from you".
    - These count as extra instructions too: "Continue where you left off" after a change of account, and a message
      sent into a run that the provider refused.
    - Chats and projects without Git have no Receipt, so what finishes there doesn't open the Inbox.
    - After "Stop them and quit", the stopped runs are new on the Inbox, so the app opens there the next time. The
      first time after this update it has nothing to compare with, and opens where it was.
    - Notifications (M2.12), found here and not fixed (they are now: the last entry in this file). A click on one only
      brings the window forward, because the app doesn't listen for `mythra:navigate`. It never says which thread it
      shows either, so one comes for the thread on screen too. And one finish can bring up to three, because its
      changes reach the shell one by one. That matters more now that agents can go on without the window.
  - **`pnpm check`:** passed in 46.9 s, merged with `main` at `cbfe205a` (247 test files, 1858 tests). The shell's
    tests: 33 passed.
- **M7.6 Performance, the PC half (2026-12-22, branch `t3/m7-6-perf-harness-pc`; decisions/0014):** every
  budget holds in the real window on this PC, also with the page slowed to stand in for a common laptop. The
  Mac half comes after the green light, so the plan's box stays open.
  - **What you notice:**
    - Your last thread shows 0.2 s after the window's page starts to load, not 0.4 s.
    - The first thread you open from New thread no longer waits a third of a second.
    - Usage opens in 0.2 s instead of 0.4 s. While it adds up a long history, agents' output goes on; before,
      it stood still for a second or two.
    - Scrolling a very long thread stays smooth, also while the graphics card is saving power.
  - **`pnpm perf`** (`apps/engine/src/dev/perf/`): opt-in, never part of `pnpm check`, Windows only. It builds
    the desktop shell under an identity of its own (`com.mythra.code.perf`), fills a throwaway folder through
    the engine and the fake providers, and drives the real window, WebView2, over its debugging port.
    - The folder holds a 10,000-message thread (tool calls, diffs, visuals, images), seven more that stream,
      30 idle ones and 244,000 usage requests. All eight stream at once, each from its own process, at about
      130 tokens a second.
    - Each run gets a fresh engine, window and copy of the store. It types 160 keys and scrolls for 5 s on the
      last page, then again with all 10,000 messages loaded, opens threads, and opens Usage. The first run
      isn't counted: it warms the caches.
    - It prints each number's median, range and budget
      ([motion.md](../design/system/motion.md#performance-budget)), and what the run was up against: how busy
      the PC was, and the graphics card's clock. An idle card runs at a tenth of its speed, which shows in the
      scroll numbers. A run in which no text streamed is an error, and a run whose window died starts again,
      with what WebView2's crash report names.
    - The default, five runs, takes about 8 minutes. `--slow 2` makes the page run about 2.1 times slower;
      `--shell <exe>` measures a shell built before, to compare two; `--json` keeps every run.
  - **Before and after:** medians of 5 runs each of `main` at `99459a3a` and of this branch, merged with `main`
    at `cc5b255c`, with the same harness, on an i9-14900KF with a 240 Hz screen that did nothing else (8% to
    15% busy), its graphics card saving power. Bold is over the budget; "slower" is `--slow 2`. The browser
    reports a keypress in steps of 8 ms, and none under 16. Three runs after the last merge (`a65e2617`) gave
    the same numbers.

    | What | Budget | Before | After | Before, slower | After, slower |
    |---|---|---|---|---|---|
    | Keypress to paint p95, last page | 50 ms | 16 ms | 16 ms | 16 ms | 16 ms |
    | Keypress to paint p95, all 10,000 loaded | 50 ms | 16 ms | 16 ms | 16 ms | 16 ms |
    | A key's work on the page p95, all loaded | | 8.5 ms | 5.4 ms | 17.0 ms | 7.8 ms |
    | Scroll frame p95, last page | 16.7 ms | **20.7 ms** | 8.3 ms | 8.4 ms | 8.4 ms |
    | Scroll frame p95, all loaded | 16.7 ms | 16.7 ms | 8.2 ms | 16.8 ms | 8.3 ms |
    | Longest scroll frame, last page | 50 ms | 37.7 ms | 20.8 ms | 33.5 ms | 21.0 ms |
    | Longest scroll frame, all loaded | 50 ms | 37.6 ms | 16.7 ms | 37.6 ms | 16.7 ms |
    | Scrolling time below 60 fps, last page | | 20.6% | 1.2% | 2.4% | 1.2% |
    | Scrolling time below 60 fps, all loaded | | 19.4% | 0.0% | 21.1% | 0.0% |
    | App start: first paint | 500 ms | 148 ms | 136 ms | | |
    | App start: the last thread shows | 500 ms | 440 ms | 196 ms | | |
    | Open the long thread, first time | 100 ms | 34 ms | 35 ms | 97 ms | 93 ms |
    | Open it again, eight streaming | 100 ms | 24 ms | 24 ms | 57 ms | 56 ms |
    | Open a one-turn thread | 100 ms | 14 ms | 15 ms | 33 ms | 22 ms |
    | Load all 10,000 messages | | 2.1 s | 1.9 s | 5.2 s | 4.1 s |
    | Page's main thread busy, eight streaming | | 5.2% | 3.4% | 12.4% | 7.2% |
    | Open Usage, 30 days | | 433 ms | 191 ms | 528 ms | 275 ms |
    | Usage, all time by day | | 1,164 ms | 502 ms | 1,324 ms | 580 ms |
    | Longest wait for the engine's store, on Usage | | 1,055 ms | 20 ms | 1,176 ms | 20 ms |
    | Page memory (JS): last page / all loaded / after leaving | | 10.5 / 18.4 / 17.0 MB | 10.4 / 18.5 / 11.9 MB | 10.5 / 18.5 / 17.0 MB | 10.5 / 18.5 / 11.9 MB |
    | Shell and WebView2 memory, same moments | | 482 / 533 / 567 MB | 508 / 536 / 571 MB | 479 / 535 / 567 MB | 510 / 530 / 591 MB |
    | Engine memory: eight streaming / after Usage | | 142 / 206 MB | 170 / 220 MB | 139 / 203 MB | 168 / 214 MB |

    - **The engine** takes about a sixth of one core while eight threads stream, as before (16% and 17%, over 10
      and 20 runs). Single runs say 6% to 44%: it depends on the core Windows gives it.
    - **On a busy PC** the budgets hold too, at normal speed: the long thread opened in 44 ms with the PC half
      busy with other agents' work, and in 82 ms with it 80% busy. On the slowed page that was 125 ms with the
      PC half busy (`main`: 138), over the 100, and there `main`'s scrolling was over as well.
    - The first counted run of a set mostly has one scroll frame of 58 to 100 ms, in both versions, with no
      script running. A trace shows WebView2's graphics process at work, most likely compiling a shader: a
      profile's first start or two have such a frame, later ones don't.
  - **What was slow, and is fixed:**
    - **Pages waited 300 ms.** `React.lazy` showed the Suspense fallback, and React holds back whatever
      replaces one for 300 ms. The router now loads a page's code before it switches (`lazyRouteComponent`).
      The first thread opened from New thread: 351 to 359 ms before, 58 to 97 ms after.
    - **Every scroll step drew all the rows in view again.** Below 150% scaling the browser gives the
      conversation no layer of its own. While the graphics card saved power (210 MHz of 2,625, usual here), 42
      frames of a 2.5 s pass came late, and none do now (p95 20.2 ms before, 7.3 ms after). Each row is a
      layer now (`timeline.module.css`; motion.md, performance rule 5), for about 20 MB more memory. Text
      looks as it did: in four places, in light and dark, at most 68 pixels changed, by at most 3 levels of 255.
    - **Spinners kept the page drawing.** As each iteration of a CSS animation ends, the browser runs the page
      at the display's full rate for about 40 ms, and a spinner's iteration was one turn of 800 ms. Now it's
      3,600 turns (motion.md, performance rule 1).
    - **Streamed text cost more in a longer thread.** Every bit of it copied a table of all items and rebuilt
      every row. Items are now kept per thread, in order (`threadItems`, `selectItem`), and only the turn that
      changed is rebuilt (`timeline/rowList.ts`). With all 10,000 messages loaded, a key now costs the page
      what it does on the last page.
    - **Every update was a render of its own.** The client applies what arrived since the last frame together
      (`schedule` in `packages/client`, `beforeNextFrame` in the app).
    - **A thread you left stayed in memory,** in a selector's cache.
    - **Usage held up the store.** One statement added up all 244,000 requests, with 2 MB of page cache. It
      takes 10,000 at a time now, with 32 MB, which is where the engine's extra memory goes.
    - **Opening Usage also read the logs again at the same moment,** if the last look was over a minute ago, and
      that doubled the wait. It waits for the page's answer now. It also starts only the workers it has changed
      logs for: always six cost 0.2 s of CPU time, after every turn too.
    - **Git started twice.** The PATH's `git` is a launcher that starts the real one (GIT-027): 64 to 71 ms a
      command through it, 45 to 51 without. Each command also got a console of its own (PLATFORM-004): 62 ms
      against 35. A turn runs about 20 commands, and a snapshot now takes 7 instead of 9. Commands that write
      still outlive the engine, as M1.9 made them (PLATFORM-038); that costs nothing extra.
  - **The test suite** takes a third less time and half the processes. The first two rows were measured in turns,
    with the PC at least 70% busy. The last is later, on a quieter PC (15%), with what other items added since.

    | | Suite | CPU time | Processes | `pnpm check` |
    |---|---|---|---|---|
    | `main` at `23f3b9f7` (1,529 tests) | 76, 79, 79 s | 487 to 490 s | about 10,630 | 84, 76 s |
    | This branch then (1,537 tests) | 53, 52, 45 s | 324 to 339 s | about 5,515 | 52, 45 s |
    | Merged with `main` at `cc5b255c` (1,822 tests) | 47, 46, 46 s | 419 to 426 s | about 8,980 | 52 s; 75 s beside a staging build |

    - **Test files outside `apps/web` share processes** instead of getting one each. `vitest.setup.ts` gives
      each file fresh modules and puts the environment, folder, clock and stubbed globals back. A new rule in
      `AGENTS.md` asks a test to undo anything else it changes.
    - **Checked that no test leans on another's leftovers:** a look after every file found nothing left behind
      outside `apps/web`. Without the setup file, those tests also passed in four random orders and once all
      in one process. UI tests keep a process per file, because their page and React outlive a file.
    - **Less waiting:** a fake turn stays in a step until the test lets it go (`hold()`), instead of sleeping
      long enough for a busy PC. The fake Claude leaves shorter gaps, and test repositories write their config
      instead of running `git config` for each line. The Git fixes above did the rest.
    - No test was removed. The biggest single file now is `kill-reopen-land.test.ts`: 46 s of CPU time.
  - **Decided here:** Git gets no hidden console of its own, unlike the engine's other children. What those
    send to theirs (Ctrl+C, a new title) must not reach the engine's (PLATFORM-004).
  - **Tests** (8 new): the rows match a full rebuild whatever changes, and the rest of a long thread is left
    alone while text streams in (`timeline/rowList.test.ts`); every thread's items stay in order through any
    mix of changes (`client/store.test.ts`); waiting text is applied as one change, before whatever arrives
    after it (`client/subscriptions.test.ts`), also when the window gets no frames (`data/connect.test.ts`);
    the history adds up the same however it's sliced (`usage-history.test.ts`); Git itself is started, not
    the launcher (`git/run.test.ts`); and the staged state survives the user's `git gc`
    (`git/snapshots.test.ts`). The rows' layers, Usage's slices and when the logs are read again show only in
    `pnpm perf`.
  - **Shots** (light and dark) in `%LOCALAPPDATA%\mythra-dev\shots\performance\`: `long-thread-streaming` and
    `usage-30-days`, from the real window.
  - **For other branches:** `entities.item` is gone. Use `selectItem` or `threadItems`, and `itemOf(s, id)` in
    tests.
  - **Found on the way, not changed:** with the pointer beside the conversation, the wheel does nothing. The
    scroll area is as narrow as the text column (`.column` in `ThreadPage.module.css`), not as wide as the main
    area, which `timeline.module.css` says it is. Widening it makes the rows' layers wider too, so run
    `pnpm perf` after.
  - **Left open:**
    - **Closest to its budget:** opening the 10,000-message thread for the first time, on the slowed page: 93 of
      100 ms, and over it on a busy PC. A profile shows layout, rendering and paint, and no single cheap cause.
    - **Between 100% and 150% scaling** the rows aren't layers: an opaque row's edge would show there as a faint
      line. Scrolling still draws them again at every step. So do the other long pages (the Inbox, a Receipt's
      diffs) on any screen below 150%.
    - **Not measured:** an integrated GPU at 150% scaling (motion.md, performance rule 9). This PC has none
      switched on; its own card at 210 MHz is the nearest thing here.
    - **The window died in 4 of about 160 runs.** The last one's crash report names RivaTuner's overlay
      (`RTSSHooks64.dll`, PLATFORM-021). The three before looked the same, but their reports are gone.
    - Code blocks have no syntax colours yet. Run `pnpm perf` again when they land.
    - By reading: a Git filter or a `pre-push` hook that sends Ctrl+Break to its whole console would reach the
      engine, because the commands that start them share its console.
  - **`pnpm check`:** passed in 45.8 s, merged with `main` at `a65e2617` (247 test files, 1858 tests).
- **M2.12 follow-ups: notifications (2026-12-22, branch `t3/fix-notification-click-and-duplicates`;
  decisions/0014):** the two bugs the demo follow-ups found, fixed for the release candidate. No plan item is ticked.
  - **What you see:**
    - **A click on a notification opens what it's about:** the thread with the question or the approval, or the Receipt
      of the work that finished. It does so from behind another window, minimized, in the tray, and while the app is
      still loading. It comes before the Inbox's news.
    - **One notification for one run,** when its work is over: after its last check, or at the first one that fails. A
      reload, a new window or a reconnect doesn't bring it back. The same goes for an approval.
    - **None about the thread you're looking at.** Once the window is behind another one, minimized or in the tray, you
      aren't looking at it.
  - **What was wrong:**
    - *The click.* The page never listened for the shell's `mythra:navigate`. An event sent while the page loads, or
      when there's no window, was lost as well.
    - *The thread on screen.* The page never told the shell which one it shows (`shell_set_active_thread`).
    - *The duplicates* all came from the shell. The engine and the page send none. The shell took each change of the
      Desk for news, and one run's end is several: its turn ends, its checks begin, each check ends. A run with two
      checks that pass gave "Finished", "Follow-up started", "Finished". With one that fails it gave four. After an
      answered approval it said "Follow-up started" too.
  - **How:**
    - **The engine says when a thread's work is over** (`core`, `engine/finished-work.ts`), because only it knows which
      step was the last. `finishedWork` goes out on the `desk` topic under the run's own turn id (protocol.md §5.10).
      It's additive in the protocol and never stored; the snapshot has the last 50, for a shell that was away.
    - **The shell claims each request, run and end by its id** before it shows it or keeps it quiet (`attention.rs`).
      Its process outlives the page and the window, and so do the claims.
    - **A click waits in the shell until the page takes it,** once (`shell_take_navigation`). The page asks when it
      starts, and each time it hears of a click (`frame/notifications.ts`, `frame/opening.ts`).
  - **Decided here:**
    - While its sub-agents work, a run isn't over, because their results wake it. The run that handles the last of them
      is the one that's told. A run that breaks off is told at once.
    - A run the user stopped isn't told. Checks started by hand are news of their own.
    - With the window in front, "Finished" and "Follow-up started" stay quiet for every thread, as before. Another
      thread's request or failed check is told.
    - A Receipt doesn't show its thread's requests, so on a Receipt they're told.
    - A message that a spending limit holds a second time is told a second time.
  - **Fixed on the way:** after an overflow the engine sends the whole Desk anew, and the shell took the next change for
    a lost one and reconnected. And when the app opened on the Inbox, the last conversation could show for a moment.
  - **Tests:** 26 new ones, and six of the shell's. `core`: `finished-work.test.ts` (21, a table of what ends a run and
    what doesn't). `engine`: `features/finished-work.test.ts` (2), and `mcp.test.ts` checks two things more, about
    sub-agents and a restart. `web`: `frame/opening.test.tsx` (3, and its Inbox test is stricter). All four of those
    fail on the old page. The shell replays what the engine sends for two real runs (`shell/desk-runs.json`, which the
    engine's test holds to what it sends now) and expects one notification each. The old shell gave three and four.
  - **Tried in the real shell,** a debug build with an identity of its own, on a fake engine with scripted agents: in
    front, behind another window, minimized, in the tray, and while the page loads. A hook that isn't in the code
    logged each notification instead of showing it, and played the click on it. All 19 steps were right; the table is
    in [apps/desktop/README.md](../../apps/desktop/README.md). The rule for a message held twice came later, and has
    only its test.
  - **Shots** in `%LOCALAPPDATA%\mythra-dev\shots\notifications\`: `approval` and `receipt`, where two of the clicks
    led. Dark only, because no page looks different.
  - **Left open:**
    - **A click later, in Windows' notification center,** still does nothing (the release notes say so).
      `tauri-winrt-notification` lets go of a notification 10 ms after showing it, and has no way to keep it. Mythra
      would have to show them itself, with the `windows` crate: about 40 lines, but not right before the candidate.
    - A click on a real notification's popup wasn't tried. What it calls was, and it's the same function.
  - **Found on the way, not changed:**
    - Agents are offered `mythra_checks_run`, but every call is refused: "a turn is running in this checkout". They only
      call it during a turn, and checks never run during one (I-K3).
      **Fixed by the coordinator (2026-12-22):** `mythra_checks_run` and `mythra_checks_status` are no longer offered.
      Checks run by themselves when a turn ends, and an agent can still run a project's tests in its own shell.
    - The Inbox doesn't show that checks started by hand are running. The Desk sends no change when they start,
      because their rows are written outside the thread's own step; read anew, it does say so.
    - Both were tried with fake agents.
  - **`pnpm check`:** passed in 41.2 s, merged with `main` at `c9aa5f1d` (250 test files, 1884 tests). The shell's
    tests: 39 passed.

- **M7.8 release candidate, PC (2026-12-22, coordinator):** every PC item and M4, M5 are merged (decisions/0014).
  The beta-identity installer was built from `main` at `94f6dd9c` (`Mythra Code Beta_2.0.0-alpha.1_x64-setup.exe`,
  28.9 MiB) and installed silently into `%LOCALAPPDATA%\Mythra Code Beta`; the engine came up in 149 ms and the
  window opened on Welcome in light and dark. Found on the way and fixed first: reopening on a thread that's gone
  showed a card on every start (`94f6dd9c`), the mouse wheel beside the conversation did nothing (`c9aa5f1d`),
  and agents were offered check tools that always refused (`0b13a222`). Waiting on Morgan's test (M2.14); the box
  stays open until the green light.

- **M7.8 dev-build findings, round 1 (2026-12-22, coordinator):** Morgan's eighteen findings from the dev build
  (decisions/0017, F1–F18) were built by Opus 5.6 agents in worktrees and merged one by one, plus the project
  access-level fix (decisions/0018), request cards gliding like the composer, visuals using the chosen fonts, and
  two F18 follow-ups (whole quotes on shared pages, model names on older replies). Mythra Code now has its own
  GitHub OAuth App ("Mythra Code" on m17h; credentials kept outside every repo). Last, the test suite was cut from
  77–92 s to 47–60 s: it was bound by Windows process starts (about 6,200 Git commands and 400 Node programs), so
  fakes are bundled once per run, test repos and stores are copied from templates, and snapshots and Land run
  fewer Git commands. Two full suites at once still pass the 90 s cap; don't run them side by side.
  **`pnpm check`:** passed in 61.4 s on `main` (273 files).

- **M7.8 dev-build findings, round 2 (2026-12-22, coordinator):** G1–G16 (decisions/0019) were built by Opus 5.6
  agents in worktrees and merged one by one, plus follow-ups: Cursor's own sub-agents shown, personal sub-agent
  and follow-up limits applied, windows Mythra opens allowed to the front (PLATFORM-047). Parallel branches kept
  taking the same quirk IDs; the coordinator renumbered at merge (Settings › Updates: CLAUDE-083, CLAUDE-084,
  CODEX-074, CODEX-075; missing models: CLAUDE-085) and agents now number after main's highest. A last round
  cut the engine's Git process starts (5,788 to 4,114 in the suite). About 1,770 test folders left in `%TEMP%`
  by runs stopped at the 90 s cap were removed by hand.
  **`pnpm check`:** passed in 67.2 s and 61.8 s on `main` (289 files), on a quiet PC.

- **`pnpm check` faster again (2026-12-23, Opus 5.6 agent):** on a fairly quiet PC 51.7 s before and 42.1 to
  47.7 s after, in a new checkout 58.6 s before and 52.3 s after. No test was removed.
  - **What made it slow:** the suite is bound by how many processes Windows starts (about 265 Git commands a
    second, reached at ten at a time), so whatever else runs on the PC slows it: the same code took 52 to 71 s
    within half an hour. The tests added since round 1 cost little; `program-updates` (5.6 s) is the largest.
  - **Engine:** a turn or a check that ends with the files, index and HEAD it began with shares the snapshot
    ref that's there (`packages/git/src/known-pin.ts`) instead of making a commit and a ref for the same state.
    The engine's Git commands in the tests went from 3,076 to 2,774, and such a turn waits for two fewer.
  - **Tests:** the Git they start by name is the program itself, not its launcher (GIT-027), which takes two to
    three times as long. A new checkout starts the slow files first by name (`scripts/test-order`), as Vitest
    has no times to go by there. Twelve workers instead of ten.
  - **Seen, not changed:** the snapshots checks make (`refs/mythra/snapshots/checks/`) don't name their engine,
    so garbage collection never removes them. **Fixed in** "Check snapshots name their engine, so garbage
    collection removes them" (2026-12-23): they're `<hostId>.checks` now, kept while their thread isn't
    archived or their run is going, then collected like the others. Old `checks/` refs go once they're a day
    old, whichever engine made them: no engine's database ever pointed at one. Other refs from before refs
    named an engine (`turnStart/`, `turnEnd/`) still stay, as a database may need them.

- **Performance audit: start, hot paths, sidebar, idle (2026-12-23, Opus 5.6 agent).** Measured with the perf
  harness's engine and seed (10,000 messages, 244,000 usage rows), the bundled engine on its own Node, and the
  built UI in headless Chrome; no window or Rust was built. Other agents were busy on the PC, so before and
  after ran alternately and compare with each other, not with M7.6.
  - **Engine start:** spawn to a healthy port took 843 ms before and 570 ms after with that database
    (medians of 9; best 479 and 342), and 370 and 306 ms with an empty one. The Claude SDK, two fifths of the
    bundle, loads when Claude is first used (`provider-claude/src/sdk.ts`): what the engine reads at start went
    from 2,613 to 1,525 kB. And the start no longer counts the usage history by provider, a read of every row
    that kept the database busy for 88 ms, here and after each scan; the Usage page asks for it.
  - **Database:** statements are compiled once per connection (`store/tx.ts`). Replaying 3,366 recorded
    messages of eight streams takes 544 ms instead of 1,209. The Desk's snapshot, read at every connect,
    looked for busy threads up to nine times over; a read's queries can now take an earlier one's ids
    (`idsOf`): 21.8 to 4.6 ms with 380 threads, 146 to 18.7 ms with 3,040, and the same entries.
  - **Usage total:** each usage report (at most five a second) had the whole month read, sorted and priced.
    SQLite adds it up now: with 11,264 records, 89 to 1.4 ms on the engine's main thread and 35 to 14 ms in the
    database, and the same totals.
  - **Disk:** `changes` and `command_receipts` were never pruned, and eight busy streams write about 46 kB a
    second to the first. `engine/log-gc.ts` keeps a day of changes (nothing reads them back) and 7 days of
    receipts (what protocol.md §4.1 promises), in batches of 2,000, hourly. The file stops growing; it isn't
    shrunk. The three upkeep passes share `engine/periodic.ts`.
  - **Window:** the first script went from 1,470 to 1,134 kB (459 to 373 kB gzipped), as xterm loads with the
    first terminal (`drawer/terminalHost.ts`). A load runs 80 ms of script instead of 130.
  - **Sidebar:** any Desk change re-read every project's threads and drew every row. Now only the projects it
    was about are read, and an unchanged list or row isn't drawn again. With 20 projects and 380 threads, eight
    agents starting: 260 to 16 requests and 991 to 162 ms of script; a load: 40 to 20 list requests.
  - **Looked at and fine:** the engine's main thread with eight streams (2.6% of a core), its idle CPU (0.000%
    over 20 s), the page while eight threads stream (4 to 7%), the publish queues' size count.
  - **Tried and dropped:** starting provider detection after the port opens. No clear gain, and it would run
    while the window connects.
  - **Not done:** (1) appending to a streamed message rewrites its row: 18 µs at 2 kB, 0.6 ms at 100 kB,
    3.5 ms at 400 kB; it needs text kept apart from the item. (2) The sidebar still asks once per project at
    load; one request for all needs a protocol change. (3) The client's per-thread selector caches keep a small
    entry for every thread opened. (4) The New thread logo's idle motion costs 2 to 4% of a core while that
    page is on screen; it's Morgan's choice (2026-12-18). (5) Inbox, Usage and Settings are still in the first
    script, about 140 kB before compression.

- **Codebase health pass (2026-12-23, Opus 5.6 agent).** Nothing in the app was meant to change. Handwritten source
  went from 162,849 to 161,203 lines and tests from 47,452 to 46,343; the size check from 8 warnings to none, with
  no exceptions listed.
  - **Removed:** functions, types, CSS classes and four dependencies nothing used; about 750 exports are private
    to their file now. The state machines only their own tests ran are gone too: the budget, engine and Run
    session reducers, the check-run and wake reducers.
  - **T23 and T24 (lifecycle.md) are removed, not built.** They'd settle a turn after a restart from the
    provider's own history, which the plan keeps for resume only, and a message missing there proves nothing.
    The live session (T29 to T31) or the user (T25 to T27) settles it. `"reconciled"` stays in the protocol's end
    reasons, as taking it out would be a protocol change.
  - **One copy now:** the web app's window-wide values (`data/value.ts`), writing a new thread
    (`engine/new-thread.ts`), `mythra_thread_send` to a child or a launched thread (`delegation/send.ts`), the engine's
    one-shot model calls and pty plumbing (`features/one-shot.ts`, `pty.ts`), the drawn icons' frame (`ui/Glyph.tsx`).
  - **Split:** the runner (opening a session is `live-session.ts`), the Claude and Codex parsers
    (`turn-state.ts`, `open-items.ts`), the Claude fake's frames, the engine features' deps, the dev sample picture,
    the Codex recorder's driver.
  - **In the spec, not in the code:** the one notice per spending limit at 80% (lifecycle.md §4.4), what's left of a
    budget on a sub-agent's approval (`budgetHeadroom`: the UI shows it, the engine never sends it), and launch
    pacing (subagents.md §8, F22).
  - **Seen, not changed:** (1) `recordUsage` counts nothing when a session's running total drops, so what's used
    after a reset is undercounted until it passes the old total. (2) A project's choice cards don't answer the
    arrow keys; those in Settings do. `settings/parts.tsx` and `project/parts.tsx` differ in more small ways like that.
    (3) The web app has four icon sets beside `ui/Icon.tsx`, some drawing the same thing differently. (4) `samePath`
    ignores case on macOS in `project-config` but not in `relay`. (5) Link detection is written twice (`client`,
    `exec`); sharing it means putting it in `protocol`. (6) Engine test helpers live in three places
    (`test-support.ts`, `testing/`, `features/test-harness.ts`). (7) `packages/*/scripts` aren't type-checked.

- **Windows ready for 2.0.0 (2026-12-24, Opus 5.6 agent).** Nothing was pushed, uploaded or published.
  - **Version:** 2.0.0 in `tauri.conf.json`, `Cargo.toml` and `Cargo.lock`.
  - **`pnpm release:build`:** 3.8 min, `MythraCode_2.0.0_x64-setup.exe`, 31.4 MiB, signed with the key installs trust.
    The files inside were checked: 1.x's identity, the pinned Node 24.24.0, the engine with its native modules, the
    welcome's music, PLATFORM-098's argument, and GitHub sign-in. `release:publish --dry-run` names only the Mac's half
    and the unpushed commit. That build was deleted: both halves have to come from the commit M7.9 pushes.
  - **`pnpm staging:drill`:** the drill now listens too: the welcome has to be heard (PLATFORM-098). The first run stopped
    at its last look, because RivaTuner's overlay crashed WebView2 (PLATFORM-021, seen in the crash dump). 2.0 had brought
    its window back, but the drill took a picture of the one that was closing. It looks again now. Two full runs
    after that passed, on the same installers.
  - **Left for the release:** mythra.work links to 1.37.3's release.

- **The Mac's release tooling and checks (2026-12-24, Opus 5.6 agent; M7.2, M7.4, M7.5, M7.6 on the Mac).** Nothing was
  pushed, uploaded or published.
  - **`pnpm release:build` on the Mac:** 3.1 min. The app and the disk image are signed, notarized and stapled, and the
    updater's archive is signed with the key installs trust: a file signed with it on the Mac verifies with the public
    key 1.37.3 has. The final build has to come from the commit M7.9 pushes.
  - **`pnpm staging:drill`** passes: 1.37.3 updates itself to 2.0.0, 2.0 twice more, two false signatures are refused, and
    a fresh install from a disk image works.
  - **The PC again**, as shared code changed: `pnpm staging:drill` and `pnpm perf` still pass on Windows.
  - **Found on the way and fixed:** Mythra Work couldn't close the app for good, because the shell started a new engine
    (PLATFORM-107); questions came from another process (PLATFORM-108); after an update the app came back behind the
    other windows (PLATFORM-109); in full screen the header kept the gap for the window's buttons.
  - **The oldest macOS is 14.5 now**, not 13.5: the UI's colours need Safari 17.5's WebKit.
  - **`pnpm perf` on WebKit** (MacBook, Apple M4, macOS 27.0.1, 3 runs, medians, 8 threads streaming):

    | | At the last page | After all 10,000 messages |
    | --- | --- | --- |
    | keypress to paint, p95 | 24 ms | 24 ms |
    | keypress to paint, longest | 32 ms | 32 ms |
    | scroll frame, p95 | 19 ms | 19 ms |
    | scroll, longest frame | 47 ms | 41 ms |
    | memory, shell and web view | 488 MB | 583 MB |

    An idle WebKit page's frames read 19 ms at p95 too: its clock ticks in whole ms. First paint 128 ms, the last thread
    178 ms after the start; the long thread opens in 44 ms, and in 48 with 8 streaming; the engine uses 24% of a core and
    the page 14%. WebKit gives no heap, no long frames and no throttling, so those rows are Windows only.

- **Agents across threads, and sub-agent limits (2026-12-24, Opus 5.6 agent; I2, I3, I6).**
  - **I2:** `mythra_thread_launch` starts chats too (`where`), and works in chats. The new thread is an ordinary one, so its
    agent can have sub-agents. Where it works is `followups/place.ts`.
  - **I3:** `mythra_thread_find` (`delegation/find.ts`), and `mythra_thread_read` takes any of the user's threads for a
    top-level agent. A sub-agent stays in its own tree, and isn't offered the thread tools any more.
  - **I6:** `settings.subagentsAtOnce`, 6 a thread and 12 on the computer by default, enforced by a queue
    (`delegation/slots.ts`; turns wait with `waitingFor: "agentSlot"`). `fanout_limit` is gone. A project's
    `maxActiveChildren` has no default any more: it only lowers the setting. Launches per run went from 12 to 50.
  - **Live:** `pnpm live:smoke --paid acrossThreads` passes. Haiku started a thread whose agent started a sub-agent, and
    GPT-6 Luna, in a third thread, found and read the answer.
  - **Not covered:** sub-agents a provider starts by itself aren't counted (CLAUDE-082, CURSOR-025), and Cursor and
    OpenRouter weren't run live.
- **Queued agents, their demo, and the suite's time (2026-12-24, Opus 5.6 agent; follow-ups to I2–I6).**
  - **Why an agent waits:** `ChildTask.waitsForSlot` (`thread` or `machine`) is set by the engine's queue while a
    sub-agent is held, and stored (schema v22). The card and the Agents panel say "Waits for a slot in this thread" or
    "Waits for a slot on this computer".
  - **Demo:** `pnpm dev:ui --agents` raises the limits so all twelve agents work, and has a thread in a second project
    with a limit of three: six started, three queued.
  - **Suite:** the full suite starts about 4,970 processes instead of 5,500. What it no longer asks Git: whether
    a folder with no `.git` anywhere above is a repository (twice a turn in such a project), the tree of a commit just
    made, the same tree comparison twice, and a risk file's patch one at a time. An index lock that's already old
    isn't waited for. Three runs each in turn with `main`, on a PC in use: 62.7 s against 68.3 s.
  - **45 s isn't reached.** Nearly all of the time is starting Git: about 23 ms each alone, over twice that with twelve
    workers, while files and SQLite cost next to nothing. It would take some 1,400 processes less, and the tests that
    start the most (undo, own changes, Land) each guard something of their own.
- **Agents at work as one line (2026-12-24, Opus 5.6 agent; I7).** I4's card is gone. The agents record is now one line,
  "3 agents working · 1 waiting", that stays where the first agent was started and opens the Agents panel on them, also on
  ones finished in an earlier turn. A paid launch's billing moved from the record's rows to the panel's.
  `pnpm dev:ui --agents` no longer fails when a seeded turn ends before the seeder looks.
- **Agent updates fold into one line (2026-12-24, Opus 5.6 agent; follow-up to I7).** Agents that finished one by one
  each left an "Agent updates went to Opus 5.6" line. A turn now keeps one, where the first came, with how often and the
  time of the latest ("· 7 times"). It counts the times and not the agents, because one update can bring several results,
  a request or a follow-up, and the item doesn't say which. "Waiting on 6 agents" isn't repeated under it either.
- **A retried `mythra_thread_send` delivers once (2026-12-24, Opus 5.6 agent; follow-up to I2/I3).** Only a send that
  started a sub-agent's next run remembered its `clientRequestId`, so a retry after a steer, a queue or a start in a
  launched thread sent the message again, and the one that was remembered gave back the caller's run. Every send now
  writes what it did to `agent_sends` (schema v23), in the transaction that does it, and a retry returns that.
  - **The other write tools:** `mythra_delegate`, `mythra_thread_launch` and `mythra_followup_create` already claim
    theirs with the row they make. `mythra_task_cancel` and `mythra_followup_cancel` do nothing the second time.
  - **The Git LFS push test** (`github/network.test.ts`) commits the pointer itself instead of through Git LFS, which
    started some 20 Gits: about 4.2 s instead of 5.1 to 6.1 on its own. The rest is the push and the clone it guards.
- **Land and hand-off leftovers (2026-12-24, Opus 5.6 agent; follow-up to the landing and handoff bug hunt).** The five
  bugs that hunt only read about were all real.
  - **Uncommitted files in the attempt's folder** stopped Land with "Keep or discard them first", and neither was
    possible. It now names the files and the folder and says to stash them there, and the dialog has Look again.
    It doesn't say to commit them: Land refuses commits after Keep, so that was a second dead end.
  - **Queued messages** go into a "This checkout" briefing whole, 12,000 characters together instead of ten of 1,000
    each. The old thread's notice counts what the briefing that was sent has in full, and gives the rest in full.
  - **Open pull request** says why the browser didn't open, with the link and Copy link.
  - **An open pull request** stays on the Receipt through a later Land. If it's merged or closed meanwhile, that never
    counts as the later Land's.
  - **A Git op's lease** is stored with the op's id and freed only by it. The row knew a Git op by its name, so
    finishing a merged pull request freed any other Land's hold on that folder. The same went for Keep, Undo, a
    tick and removal. No schema change: `member_ids` holds it.
- **Opened again after Quit › Wait (2026-12-24, Opus 5.6 agent; from the reconnect bug hunt).** Reproduced in the real
  window (the perf shell on an engine with fake agents): over a minute with no reason given, and a close that did
  nothing until the old engine was gone. Now the banner says what the app waits for, the app goes on by itself, and
  closing takes under 0.1 s and leaves that engine alone (PLATFORM-112, lifecycle.md §10.2 B7 and B8, 0022's follow-up).
  - **An update meanwhile** counts the old engine's agents too, so it asks before it waits for them or stops them.
- **Stop them, in the banner after Quit › Wait (2026-12-24, Opus 5.6 agent).** An agent that asked for something after
  Quit › Wait held the reopened app up for an hour. The banner's Stop them asks once, then sends the old engine
  `drain(stop)`, as Quit's own Stop does. `/admin/status` also says how many questions and approvals wait
  (`openRequests`, a count it read already), and the banner puts that first. Seen in the real window, with one agent on
  an approval and one at work: that engine was gone 0.2 s after the confirmation and the app went on 0.3 s later.
- **The suite's time again, and links that don't open (2026-12-24, Opus 5.6 agent).**
  - **Snapshots ask Git less:** the tree's id is worked out from the index, and `write-tree` runs only for a tree the
    repository doesn't have (GIT-001). Keep reads a new commit from its own file. `write-tree` starts went from 540 to 285.
  - **Tests:** a test repository's first commit is written without starting Git (`first-commit.ts`), and test checks
    name Node by its path, so no `node --version` runs before each. In all about 5,900 process starts became 5,490,
    before the last two of these changes.
  - **Order:** the page tests waited for the last of the others to end. They now run beside them (`SlowFirst`), in
    processes: as threads they're in the test run's own process, and the leak guard ended other workers.
  - **45 s isn't reached.** Eleven `pnpm check` runs each in turn with `main`, on a PC other sessions were using: median
    71 s against 80 s, best 54 s against 57 s, stopped at the limit twice against four times. Runs vary by more than that.
  - **Open on GitHub** and **Get a key** say why the browser didn't open, with the link and Copy link, as Open pull
    request does; all three use `useOpenLink` and `NotOpened`.
- **Anonymous usage counts (2026-12-26, Opus 5.6 agent; I10, decision 0023).** `UsageReport` in protocol is all that is
  sent, and a test holds its fields. The turns come from the `turns` table when a day is over (schema v24 adds the
  install ID, the days used and an index), so nothing on the way of a turn counts anything.
  - **Added to what 0023 says:** a model not known to be public goes as `other`, since a custom endpoint's name can hold
    a company's; and nothing is sent while the first-run setup is still open, which is where people are told.
  - **The server** (`services/usage`: Worker, D1, dashboard) runs at `usage.mythra.work`. Wrangler stays at 4.168.0 until
    the repo's Node is 22.19 or newer.
    `GET /api/stats`, behind the dashboard's password, gives its numbers as JSON for Morgan's MC Analytics app; the
    answer's shape is in the service's README.
  - **What we receive and never receive** stands in full under the switch in Settings, and behind "What's shared" in
    the setup (Morgan). A test holds the first list to the report's fields.
  - **At release:** the README still says "no tracking"; 0023, 7 lists what changes with it.
- **No app before the welcome (2026-12-26, Opus 5.6 agent; Morgan saw it in the staging build).** On a first start the
  whole app showed for a moment before "Click anywhere to start". The plain background went away when the engine said
  there is a setup, and the setup faded in over the app from nothing. It's now there whole; only a setup or tour opened
  over the app fades in, and its code no longer blanks the app while it loads.
  - **A first connection that fails** showed the app too, until the next one. The background now stays until the engine
    has answered, with the engine banner over it, and the app under it takes no keys or focus.
  - **Someone past the setup** waits for nothing, as before. Recorded frame by frame in `dev:ui`: 3 of 114 frames had
    the app before (17 of 306 with a late engine), none after. `start.test.tsx` guards both.
- **Usage counts for everyone (2026-12-29, Opus 5.6 agent; U1, decision 0024).** The switch, its setting and
  `DO_NOT_TRACK` are gone. What is sent hasn't changed.
  - **Settings › Privacy** says why, over one box with both lists. The setup's sentence is a note under its settings,
    with the same box behind "What's shared".
  - **Someone who had it off in 2.0.0** counts from the update on: 2.0.0 left no `since` for them, so the first pass sets
    it to now. A test walks through it. The engine drops the saved setting as it loads, so an older window doesn't show a
    switch that's off, and ignores that window's changes to it.
- **Signing in from the app (2026-12-29, Opus 5.6 agent; U2, decision 0024).** Claude Code, Codex and Cursor sign in
  from Settings, setup, a thread whose message the provider refused, and the message box, for the user's own account too.
  - **One engine flow, two kinds of login.** Claude Code's and Cursor's are commands in a pty; Codex's is a page from its
    app-server, because `codex login` deletes the old sign-in before the new one is done (CODEX-084).
  - **Refused mid-turn:** "Please run /login" and Codex's 401s failed like anything else. They are `auth` now (CLAUDE-094,
    CODEX-085), and the provider is detected again, so Settings agrees with the thread.
  - **Found on the way:** detection followed a `CLAUDE_CONFIG_DIR` or `CODEX_HOME` the user had set, and sessions didn't.
    They do now.
  - **Never tried for real:** no real sign-in was completed, for any of the three, and Cursor's login wasn't run at all.
    The rest was tried in throwaway folders and with fakes. In `dev:ui`, files in the run's folder sign a provider out or
    make a sign-in wait, ask or fail (`dev/sign-in-slot.ts`).
- **The public words for 2.0.1 (2026-12-29, Opus 5.5 agent; U3, decision 0024).** The README and the guide say the
  usage counts are always on, with both lists kept in full, and that Claude Code, Codex and Cursor sign in from the
  app (providers.md, "Sign in, or sign in again"). Getting started and Coming from 1.x send people to **Sign in**
  instead of a terminal. `docs/releases/2.0.1.md` leads with signing in again, then says the switch is gone, also for
  anyone who had it off or set `DO_NOT_TRACK`. 2.0.0's notes stay as they were.
- **The sidebar's usage follows the thread or stays put, and a quieter new chat (2026-12-29, Opus 5.6 agent; U5 and U6,
  decision 0025).** A new chat has no row under its composer. The Usage card starts with *Switch automatically*, a
  pinned line holds in threads too, and OpenRouter's credits are in the row and the card.
  - **Always the parent:** the row walks up from a sub-agent's thread and opens the topics of the threads above it that
    aren't here, since a sub-agent's page opened directly brings only its own.
  - **Credits are read when a window opens** (not again within a minute) and when OpenRouter becomes ready. Before, a
    first key saved showed nothing until the Usage page opened or a run ended.
  - **Found on the way:** a press beside the card's buttons took the focus out of it, which closed it.
- **Cursor's plan usage (2026-12-29, Opus 5.6 agent; U7, decision 0025).** The month, and its Auto and API parts, on the
  Usage page like any other plan's limits, read from the CLI's own `/usage` screen (CURSOR-034).
  - **How:** a hidden terminal in the engine (`packages/exec`, with a small screen of its own instead of a new
    dependency), an empty home folder and no tools on the `PATH`, everything deleted afterwards. Tried for real on this PC:
    right every time, about 2 s each, no window, nothing left running, and the user's own Cursor files as they were.
  - **Windows only for now:** on a Mac the sign-in is in the login keychain, not in a file. A link to it in the empty home
    is enough for the CLI to find it (tried on Morgan's Mac), but Cursor's sign-in there had run out, so no
    figures were seen. CURSOR-034 says what is left to try.
  - **Found on the way:** the check for a saved API key (CURSOR-004) only looked at a file, which Cursor doesn't use on a
    Mac. It asks the keychain now, for the entry's description and never for the key.
  - **At most every five minutes,** across restarts too. Anything unexpected on the screen is no value, never a guess.
  - **Only read in the code, not seen live:** a used-up month, a team's plan, a signed-out CLI and its start-up questions.
- **The public words for the next version (2026-12-29, Opus 5.5 agent; U8, decision 0025).** Usage and limits has a
  section on the sidebar's row: *Switch automatically*, a picked line that holds in threads too, and a pick from before
  kept. It says OpenRouter's credits are in the row, and how Cursor's month is read, on Windows only, with nothing sent
  to a model. Providers no longer says Cursor reports no usage; Privacy says Mythra runs Cursor's tool to read it.
  `docs/releases/2.1.0.md` is a draft: no version bump, no date. Getting started's "a chat gets a private folder" stays,
  since it's still true; only the app stopped saying it. No guide image shows the card, a new chat or Cursor, so none is
  out of date.
