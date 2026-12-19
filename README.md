<img src="legacy/brand/mythra-code-logo.svg" width="72" height="72" alt="">

# Mythra Code 2.0

A desktop app for running coding agents (Claude Code and Codex) where the unit of work is a task with
a definition of done, judged on evidence Mythra collects itself. This is a ground-up rebuild; the
plan is [docs/rebuild/PLAN.md](docs/rebuild/PLAN.md). Agents: read [AGENTS.md](AGENTS.md) first.

## Setup

You need **Node 22.18+ or 24** and **pnpm 12**. Don't upgrade the system Node for this repo;
packaging bundles its own pinned Node 24 later.

```sh
npm install -g pnpm@12.30.1   # installs into your user profile; no admin needed
pnpm install
pnpm check
```

## Commands

| Command | What it does |
| --- | --- |
| `pnpm check` | Everything to run before handing back: Biome, type check, boundaries, file sizes, quirk citations, tests. Under 90 s. |
| `pnpm format` | Biome lint fixes and formatting, written to disk. |
| `pnpm test` / `pnpm test:watch` | Vitest. |
| `pnpm typecheck` | `tsc` (TypeScript 7) over every project, in parallel. |
| `pnpm boundaries` | dependency-cruiser package boundaries. |
| `pnpm dev:web` | The placeholder UI in Vite. |
| `pnpm --filter @mythra/engine start` | The placeholder engine, run directly from source. |
| `pnpm clean` | Removes `dist/`, caches, `*.tsbuildinfo`, staged sidecars and Tauri bundles. Add `--dry-run` to preview. |
| `pnpm clean:deep` | Also prunes the pnpm store and deletes the shared Cargo target. |
| `node scripts/cargo-env.mjs` | Prints the shared `CARGO_TARGET_DIR` that cargo and Tauri scripts use. |

## Layout

```
apps/desktop          Tauri shell + mythra-spawn (placeholder until wave 2)
apps/engine           mythra-engine: wires packages, HTTP/WS server, lifecycle
apps/web              React UI (desktop webview + phone)
packages/protocol     Zod schemas, PROTOCOL_VERSION, wire fixtures
packages/core         store, migrations, actors, lifecycle reducer, tasks/attempts/receipts
packages/provider-kit adapter interface, normalized events, recorder, replay + contract suites
packages/provider-claude, provider-codex
packages/git          worktrees, snapshots, diffs, keep/land, checks runner
packages/relay        Agent Relay + skills/instructions resolution
packages/plans        plan parser, item identity, tick-after-land
packages/import-v1    read-only importer for 1.x data
packages/client       connection, subscriptions, client store
scripts/              repo tooling (check runner, size and quirk checks, clean, cargo env)
docs/                 plan, specs, provider quirks, decisions, design (see docs/README.md)
legacy/               read-only: 1.x brand assets and design history
```

Workspace packages are consumed from source (`exports` points at `src/index.ts`). The engine runs
on Node's built-in type stripping in development and is bundled with esbuild for release.
