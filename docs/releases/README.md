# Release notes

One file per version, named after it. `pnpm release:publish` reads `docs/releases/<version>.md`, where
the version is the one in `apps/desktop/src-tauri/tauri.conf.json`, and refuses to publish without it
([releasing](../operations/releasing.md)).

| Version | Notes |
| --- | --- |
| 2.0.0 | [2.0.0.md](2.0.0.md) |

The text goes out exactly as written, on the GitHub release page and in 1.x's update notice. (2.0's own
update window doesn't show it.) So:

- put what someone has to know before updating at the top;
- use headings, lists and bold only: no tables, images or HTML comments;
- keep each paragraph and each list item on one line, however long. GitHub shows a line break in a release's
  text as one;
- use full web addresses for links. Relative ones don't work there.

## Before 2.0.0 is published

A few lines depend on things that aren't settled yet:

- **The version.** It's `2.0.0-alpha.1` today, so the tool looks for `2.0.0-alpha.1.md`. It finds
  `2.0.0.md` once the version is raised to `2.0.0`.
- **"Windows only for now."** The tool publishes the Windows and Mac builds together, so this is wrong
  once the Mac build is in the release. The same goes for the [README](../../README.md) and
  [Getting started](../guide/getting-started.md).
- **"It isn't signed with a Windows certificate."** Wrong if Morgan decides to buy signing (D6 in the
  [plan](../rebuild/PLAN.md#9-decisions-for-morgan)). Getting started says it too.
- **"A thread can get stuck when Mythra stops."** The app has no button that lets such a thread go on
  ([progress](../rebuild/PROGRESS.md), M7.7). Once it has one, take this out, and change the last line under "If
  Mythra or your computer stopped" in [Working in a thread](../guide/threads.md).
- **"OpenRouter and Cursor have had less testing."** Neither had been tried with a real account when this
  was written.
