# 0003 · Repo toolchain and checks

- **Decided by:** the M0.1 agent, 2026-12-19, within PLAN.md section 2 ("Monorepo") and section 6.

## Decisions

- **pnpm 12.30.1**, installed per user with `npm install -g pnpm@12.30.1` (the npm prefix is in the
  user profile, so no admin rights). Corepack would need to write next to the system Node in
  `Program Files`. `packageManager` in `package.json` pins the version.
- **Node 22.18+ and 24.** System Node stays as it is; packaging bundles a pinned Node 24 later.
  `@types/node` is pinned to 22 so code doesn't reach for Node 24-only APIs.
- **TypeScript 7 (native `tsc`)** for type checking: about 0.6 s for all 13 projects.
  dependency-cruiser needs the classic compiler API, which TypeScript 7 doesn't ship, so
  `pnpm-workspace.yaml` gives dependency-cruiser its own TypeScript 5.9 through `packageExtensions`.
- **Source-first packages.** Each workspace package's `exports` points at `src/index.ts`. Relative
  imports use `.ts` extensions and only erasable syntax is allowed (`erasableSyntaxOnly`), so Node
  runs engine code directly with its built-in type stripping, Vite and Vitest read it as is, and
  esbuild bundles it for release. No per-package build step.
- **Biome 2** for lint and format, 2-space indent, 100 columns, LF. Markdown, `legacy/`, `docs/`
  and `assets/` are excluded.
- **`pnpm check`** (`scripts/check.mjs`) runs Biome, `tsc`, dependency-cruiser, the size check, the
  quirk check and Vitest in parallel, each with a 90 s hard timeout, and warns when the whole run
  passes 45 s. It took about 1.5 s when set up.
- **Quirk citations are enforced per registry.** The plan says an active quirk that no code cites
  fails the check. At M0 every registry is full of active quirks and no adapter exists, so the rule
  starts when a registry gains the line `Citations: enforced`, which the item that lands that
  provider's adapter adds. Citations of unknown or obsolete quirks fail from day one. Statuses
  follow the harvested registries: `active`, `unverified`, `obsolete` (qualified forms such as
  `obsolete-with-sdk` count as their base word).
- **`pnpm clean` deletes only what git ignores** and tracks nothing under, so a source folder that
  happens to be called `target` or `dist` is never removed by accident.
- **Line endings:** `.gitattributes` sets `* text=auto eol=lf` (this PC has `core.autocrlf=true`);
  `.cmd`, `.bat` and `.ps1` keep CRLF.
