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
- **Codex adapter (M2.1, M2.2, merged):** M2.3 stays open until the "large Windows login" fixture is
  recorded. CODEX-048: running a command makes Codex itself write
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
    `terminal.close`, `draft.set` and `engine.drain`; everything else gets `ENGINE_DRAINING`.
  - **Known gaps:** `sub.open` ignores `since` and always answers with a snapshot (the publish bus
    keeps no catch-up ring); the `engine` topic isn't served by core yet; the `providers` topic
    isn't republished after detection finishes; `engine.setBackground` returns
    `CAPABILITY_UNSUPPORTED` (use `settings.update` on `engine.keepRunningInBackground`);
    `ExecPort.killTree` refuses, because a verified kill needs mythra-spawn's job; Claude billing and
    Codex's Isolated switch aren't read from settings yet (Claude subscription, Codex shared mode). A
    long-running Run session holds a `drain(wait)` until the limit.
  - **Detached survival** (the engine outliving the shell) can't be tested from an agent terminal,
    whose job forbids breakaway. Test it from Explorer.
