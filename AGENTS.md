# Mythra Code repository instructions

These repository instructions take precedence over any global or personal
agent instructions (for example a global PR-handoff, reviewer or release
workflow) wherever they conflict.

## Scope

This is the canonical shared macOS and Windows repository:
https://github.com/m17h/Mythra-Code. Keep application behavior shared unless an
OS boundary requires a platform-specific implementation. Keep application,
updater, pricing and release URLs in this repository.

## Development policy

- Work on a topic branch; do not push directly to `main`.
- Preserve unrelated changes, active applications and user data.
- Never commit credentials, private operator files or generated release assets.
- Keep user-facing copy platform-neutral unless the behavior is OS-specific.
- Before any UI change, read and follow the "Owner rules" at the top of
  `docs/design/pro-ui.md` (no left-edge selection lines, condensed agent work
  in the Work log, names unchanged unless asked, effort sliders intact).
- Automated tests and checks are disabled locally and on GitHub until Morgan
  explicitly reintroduces them. Do not add or run lint, type checks, unit tests,
  browser tests, native GUI tests, performance gates, CI verification, upgrade
  evidence planning or independent audit ceremonies.
- Compilation and release operations still run when authorized. A build,
  signature, notarization or upload failure needs diagnosis before continuing;
  disabling tests does not mean reporting failed release work as successful.

## Pull requests and merging

Use `docs/operations/merging.md`. Keep one coherent concern per PR. The
originating development chat owns the commit, push and PR description. A request
for a PR alone does not authorize a merge.

When Morgan authorizes a merge, complete it in the originating development
chat unless he requests a handoff. No separate thread or worktree is required.
Resolve in-scope review findings, merge the authorized source, clean up
obsolete merged topic branches and report the result. No automated checks,
CI status gates or pre/post-merge test waits are required.

Before deleting a branch, inspect merge evidence, switch off it, and preserve
unmerged commits, protected branches, open-PR branches and active worktrees.
Keep the originating development chat available after the merge.

## Native builds and releases

A release requires Morgan's explicit request and chosen version; do not change
the version, tag, sign, notarize or publish without it. When he asks, follow
the "Instructions for agents" steps in `docs/operations/releasing.md` exactly:

```sh
npm run release:prepare -- X.Y.Z --merge   # merges its own version-bump PR
# rewrite ~/.mythra-release/notes/X.Y.Z.md as user-facing bullets
npm run release -- X.Y.Z --background      # then poll: npm run release:status
```

The release request authorizes that version-bump merge.
The script builds macOS locally and Windows over
SSH in parallel and publishes one release with both platforms. Do not add tests,
QA, audits, reviewers, supervisors, monitors, scheduled tasks, wrapper scripts
or state files around it, and do not build Windows by hand. If it fails, fix the
reported cause and run the same command again; finished builds are reused.
Report a release only after `release:status` shows `published` with its URL.

Preserve each platform's updater signing key; replacing a key requires an
explicit migration plan. Never publish a one-platform manifest or replace a
published version's binaries. Generated assets and private machine settings
stay out of Git.
