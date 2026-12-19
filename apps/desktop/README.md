# apps/desktop

The Tauri 2 shell (window, tray, updater, notifications, deep links, engine bootstrap) and the
`mythra-spawn` helper live here. See [PLAN.md section 2](../../docs/rebuild/PLAN.md#2-architecture).

**Nothing is scaffolded yet.** The shell lands in wave 2, after the M0.8 spike proves the Node 24
sidecar. Until then this folder holds no Rust and no Tauri config.

When it lands:

- Build scripts get `CARGO_TARGET_DIR` from [`scripts/cargo-env.mjs`](../../scripts/cargo-env.mjs),
  so every checkout and worktree shares one Cargo target directory.
- Staged sidecars go in `src-tauri/binaries/` (git-ignored, removed by `pnpm clean`).
- The continuity values in PLAN.md section 4 (`com.kiwi.harness`, product name, binary name,
  updater keys, `latest.json` endpoint, NSIS `currentUser`) must not change.
