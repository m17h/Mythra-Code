# Working on Mythra Code

For people and agents who change the code. If you only want to use the app, read the
[user guide](guide/README.md).

Agents: read [AGENTS.md](../AGENTS.md) first, then the [plan](rebuild/PLAN.md). The rest of the docs are
listed in [docs/README.md](README.md).

## Setup

You need **Node 22.18+ or 24** and **pnpm 12**. Don't upgrade the system Node for this repo: packaging
brings its own pinned Node 24.

```sh
npm install -g pnpm@12.30.1   # installs into your user profile; no admin needed
pnpm install
pnpm check
```

The desktop app also needs Rust. See [apps/desktop](../apps/desktop/README.md).

## Commands

| Command | What it does |
| --- | --- |
| `pnpm check` | Everything to run before handing back: Biome, type check, boundaries, file sizes, quirk citations, tests. Under 90 s. |
| `pnpm format` | Biome lint fixes and formatting, written to disk. `pnpm lint` only reports. |
| `pnpm test` / `pnpm test:watch` | Vitest. |
| `pnpm typecheck` | `tsc` (TypeScript 7) over every project, in parallel. |
| `pnpm boundaries` | dependency-cruiser package boundaries. |
| `pnpm size` / `pnpm quirks` | The file-size and quirk-citation checks on their own. |
| `pnpm dev:ui` | The real UI on a throwaway engine with fake providers and sample projects. Prints the address. `--all-providers` sets up OpenRouter and Cursor too. `--first-run` seeds nothing, so the app opens on the first-run setup; `--returning` opens it as someone who used Mythra before gets it, over the sample projects or, with `--first-run`, over nothing; with `--no-agents` no agent is ready there until a file `agents-ready` exists in the run's folder. `--agents` seeds only threads with 2, 5 and 12 sub-agents at work, one with 3 at work and 3 waiting for a slot, and one that starts and finishes some when you send it a message. `--slow-agents` makes Claude Code and Codex take 3 s to start, and prints each start. |
| `pnpm dev:web` | Only the UI's Vite server, for an engine you started yourself. |
| `pnpm --filter @mythra/engine start` | The engine on its own, run from source. |
| `pnpm desktop:dev` | The desktop app from this checkout, with an identity and data of its own. |
| `pnpm desktop:build` | The beta's installer. |
| `pnpm perf` | Measures the real desktop window with many threads at work. Windows only, not part of `pnpm check`. |
| `pnpm live:smoke --paid` | Drives the engine with the real providers. It uses your plan, so it's opt-in only. |
| `pnpm staging:drill` / `pnpm staging:clean` | Rehearses the update from 1.x with a staging build, and cleans up after it: [update drill](operations/update-drill.md). |
| `pnpm release:status`, `release:build`, `release:publish`, `release:promote` | [Releasing](operations/releasing.md). |
| `pnpm clean` | Removes `dist/`, caches, `*.tsbuildinfo`, staged sidecars and Tauri bundles. Add `--dry-run` to preview. |
| `pnpm clean:deep` | Also prunes the pnpm store and deletes the shared Cargo target. |
| `node scripts/cargo-env.mjs` | Prints the shared `CARGO_TARGET_DIR` that cargo and Tauri scripts use. |

## Layout

```
apps/desktop              Tauri shell, mythra-spawn, installer and packaging
apps/engine               mythra-engine: wires the packages, HTTP/WebSocket server, lifecycle
apps/web                  React UI
packages/protocol         Zod schemas, PROTOCOL_VERSION, wire fixtures
packages/core             store, migrations, thread actors, lifecycle reducer, tasks/attempts/receipts
packages/client           engine connection, subscriptions, client store
packages/provider-kit     adapter interface, normalized events, recorder, replay and contract suites
packages/provider-claude, provider-codex (Codex and OpenRouter), provider-cursor
packages/git              worktrees, snapshots, diffs, keep and land
packages/exec             Run sessions, terminals, checks runner
packages/plans            plan parser, item identity, tick-after-land
packages/project-config   instruction files, per-project agent settings and presets
packages/relay            Agent Relay detection, skills and instructions
packages/usage            pricing table, cost estimates, usage history, spending limits
services/usage            the usage counts' server and dashboard (its README; never part of the app)
packages/voice            dictation: the key in the OS keychain, transcription
scripts/                  repo tooling: check runner, size and quirk checks, clean, cargo env, release, staging
docs/                     guide, plan, specs, provider quirks, decisions, design (see docs/README.md)
legacy/                   read-only: 1.x brand assets and design history
```

Workspace packages are consumed from source (`exports` points at `src/index.ts`). The engine runs on Node's
built-in type stripping in development and is bundled with esbuild for release.

Each kind of build has its own identity and data folder, so they run side by side. The table is in
[apps/desktop](../apps/desktop/README.md#identities).
