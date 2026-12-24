# Rules for agents working on Mythra Code 2.0

These rules apply to every agent and every session, whatever the provider. `CLAUDE.md` points here.

## Before you start

- **Read [`docs/rebuild/PLAN.md`](docs/rebuild/PLAN.md).** It is the single plan, and where it
  disagrees with anything else in the repo, the plan wins. Then read the specs in
  [`docs/`](docs/README.md) that your item touches.
- **Do one plan item per session.** Tick its box in `PLAN.md` in the same change that completes it.
  If the plan is wrong, fix the plan in its own change. Don't work around it.
- **Stay inside the plan.** Adding anything the plan doesn't list means deferring something else,
  or Morgan's sign-off recorded in [`docs/decisions/`](docs/decisions/README.md).

## Before you hand back

- **Run `pnpm check` and make it pass.** It runs Biome, the type check, the boundary check, the
  file-size check, the quirk-citation check and the tests, and must finish in under 90 seconds.
  Say in your hand-back that you ran it, and paste the summary.
- Several agents often share one checkout. Touch only the files your item owns, and don't commit
  unless you were asked to; the coordinator commits.
- Clean up your temporary files. Use your scratchpad, or `%LOCALAPPDATA%\mythra-dev\spikes` for
  spikes, and delete it when you're done.

## Code

- **Stack:** TypeScript (strict), plain TypeScript plus Zod. No Effect. React 19 and Vite for the UI.
  pnpm workspaces. See PLAN.md section 2.
- **Boundaries** (dependency-cruiser enforces them):
  - `apps/web` imports only `@mythra/client` and `@mythra/protocol`, and no Node built-ins.
  - `core` never imports a provider.
  - Providers import only `provider-kit` and `protocol`. `provider-kit` imports only `protocol`.
  - No package imports from `apps/` (so `git`, `relay` and `plans` never import the engine).
  - `client` imports only `protocol`; `protocol` imports no workspace package. No cycles.
- **File sizes:** handwritten source warns at 400 lines and fails at 600; tests fail at 900. Entry
  points should stay under 150 lines and routes under 250 (advisory). Generated files are exempt
  (put them under a `generated/` folder, name them `*.generated.ts`, or start them with
  `@generated`). Any other exception goes in `scripts/size-exceptions.json` with a reason. Split
  the file before you reach for an exception.
- **Runs on Node 22.18+ and 24 without a build step.** Use `.ts` extensions in relative imports and
  only erasable TypeScript (no `enum`, `namespace` or parameter properties); `tsconfig.base.json`
  enforces both. `@types/node` is pinned to 22 so engine code doesn't use Node 24-only APIs.
- **State:** the lifecycle is one pure reducer with table tests. The UI shows the state the engine
  reports and never infers it from timers.
- **Execution rules** in PLAN.md section 2 are not optional: write RPCs are never retried blindly,
  nothing is replayed silently, each request is claimed once, checkout leases are checked by
  resolved path.
- **Processes are never killed by image name or by a stale PID.** Kill only a child you spawned and
  still own, through `mythra-spawn` once it exists.

## Providers and quirks

- Every known provider quirk has an ID in `docs/providers/*.md` (`CODEX-001`, `CLAUDE-012`, ...) with
  the symptom, the handling, the fixture that proves it, the last versions where it passed, and a
  removal condition. A newly found quirk gets an entry and a fixture in the same change as the fix.
- **Code that handles a quirk cites it:** `// quirk: CODEX-001`. `pnpm check` fails if a citation
  names a missing or obsolete quirk. Statuses are `active`, `unverified`, `deferred` (real, but the
  feature it affects isn't used yet, so no citation is required) and `obsolete`.
- **Enforcement starts with the adapter.** When the plan item that lands a provider's adapter is done,
  add a line `Citations: enforced` to that provider's registry. From then on, every `active` quirk in
  it must be cited somewhere in code, or `pnpm check` fails.
- **Any change to provider events comes with a fixture** (a scrubbed recording or a subprocess fake).
- The UI reads provider **capabilities**, never provider names. Unknown permission requests fail
  closed. Provider-native history is used only for resume, never to draw the UI.

## Tests

- **A test has to earn its place** by guarding a real bug or a known quirk. No coverage targets and
  no UI snapshot tests.
- **The whole suite stays under 90 seconds.** A test that pushes it over gets cut.
- **Test files share processes**, except those that need a page: `.test.tsx` in `apps/web`, each with a
  page and modules of its own. `vitest.setup.ts` gives every other file fresh modules and puts the
  environment, folder, clock and stubbed globals back. A test undoes anything else it changes (a
  listener on `process`, a global set by hand).
- **Starting processes is what the suite's time goes on** (each Git command costs 25 to 60 ms on
  Windows). Make a test's repository with `initRepo` from `@mythra/git/testing` and an engine's
  database with `newStore` from `@mythra/core/testing`: both copy one already made. A program many
  tests start gets a line in `scripts/test-bundles/global-setup.mjs`.
- **A test over about 5 s on a quiet PC does too much.** Every Git command in it waits for the last, so on
  a busy PC it's the first to hit the limit. Put its files in the first commit (`files` of `FeatureHarness`),
  share a costly start between the tests that need the same one (`beforeAll`), and don't walk through again
  what another test guards. If the engine itself runs a command more often than it needs to, fix that.
- **A flaky test is deleted or quarantined the same day.** Never retry it and never wait on it.
- **Waits poll state with no clock of their own** (the `until` helpers): the per-test limit is the one
  hang detector. Don't add a time budget per wait. Assert a duration only against something that
  would take far longer (a sleep the stop should cut short), never as a bare budget.
- **A test ends every process it starts.** `scripts/leak-guard` fails a test file that leaves one
  running, says which test started it, and ends it.
- **Test folders go in `tmpdir()`,** which is a folder of the run's own (`scripts/test-temp`): it's deleted when
  the run ends, or by a later run if this one was stopped. A test still removes what it makes.
- Paid live tests against real providers are opt-in only and never part of `pnpm check`.
- CI is advisory and never blocks a release.

## Releases

- **Release scripts run no tests, audits or QA steps.** They build, sign, upload and publish, and
  nothing else.
- **Every release step has a hard time limit.** When a step hits it, the step stops and prints its
  name and log. Nothing waits indefinitely.
- **Don't change the continuity values** (PLAN.md section 4): identifier `com.kiwi.harness`, product
  name `Mythra Code`, binary `mythra-code`, the two minisign updater public keys, the
  `latest.json` endpoint, and NSIS in `currentUser` mode. A continuity test checks them byte for
  byte. Dev builds and betas use their own identities (betas: `com.mythra.code.beta`).

## Mythra Work's About page

- **The "About Mythra Code" page in Mythra Work isn't in this repo.** It's `mythra-code/` (an
  `about.json` and WebP screenshots) in the public repo
  [`m17h/Mythra-About`](https://github.com/m17h/Mythra-About), locally
  `C:\Users\puzzl\.t3\projects\mythra-about`, where every app's page lives because some app repos are
  private. Format and limits: its README.
- **Check it** after a release that adds, removes or renames features, or changes platforms,
  requirements or UI the screenshots show. [Releasing](docs/operations/releasing.md) step 1 has the reminder.
- **Update it:** edit the folder, run `npm run about -- check C:\Users\puzzl\.t3\projects\mythra-about`
  from Mythra Work's repo (`C:\Users\puzzl\.t3\projects\mythra-work`), commit, and push Mythra-About's
  `main`. That push publishes it; do it when Morgan asked for the change. Work shows it after its next
  update check (GitHub can take about five minutes). It never needs a release of Work or of Mythra Code.
- **A page for a version that isn't out yet** sets `appliesFrom` to that version; Work keeps the old
  page until it's out. Screenshots are real UI with demo data only, never real names, paths or keys.

## Build hygiene

This PC must not slowly fill up with build output.

- Use **pnpm** only; its shared store makes extra worktrees nearly free.
- **One shared Cargo target directory.** Every cargo and tauri command gets `CARGO_TARGET_DIR` from
  [`scripts/cargo-env.mjs`](scripts/cargo-env.mjs) (`%LOCALAPPDATA%\mythra-dev\cargo-target` on
  Windows). A worktree never gets its own `target/`.
- `pnpm clean` removes build output and caches; `pnpm clean:deep` also prunes the pnpm store and
  deletes the shared Cargo target. Both reach into the **shared** Cargo target (Tauri bundles, or
  all of it), so don't run them while another agent is building; preview with `--dry-run`.
- Worktrees and branches are removed after they merge. Installer builds keep only the latest alpha
  on disk.

## UI

- **The UI is designed from scratch.** Never copy, port or open the 1.x UI for reference.
  `legacy/design/` is history, not requirements. The only 1.x assets that carry over are the logo,
  the app icon and the animated new-thread logo in `legacy/brand/`.
- Build from the chosen direction in `docs/design/` (M0.13) once it exists.
- Show UI work as screenshots of the real app, in light and dark.

## Platform

- **Alpha 1 is Windows-first.** Mac-only plan items wait. Still, don't break macOS: use path APIs,
  never hard-coded separators, and keep platform code behind one small module.
- `legacy/` is read-only reference. Don't edit it.
