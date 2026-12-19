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
  - add `GET /admin/status` → `{state, activeWork}` to protocol.md;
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
  - `@napi-rs/keyring` has a `.node` binary that esbuild can't bundle. `desktop.mjs` must mark it
    external and copy it plus `keyring-win32-x64-msvc` into `binaries/engine/node_modules`
    (see `packages/voice/README.md`).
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
