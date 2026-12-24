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

- **The Mac.** The notes, the [README](../../README.md) and the [guide](../guide/README.md) were
  written on 2026-12-24 while the Mac pass was still under way. Checked against the Mac build later that day:
  - Wrong: "Notifications are for Windows only for now" (Known limits), and "On a Mac, Mythra doesn't show
    notifications yet" in the [Inbox](../guide/inbox.md) page. The Mac has them, and macOS asks first.
  - Wrong: holding a key to talk is "for Windows" ([voice](../guide/voice.md)). On a Mac it's ⌃Space.
  - Missing: 2.0 needs **macOS 14.5 or later** (README, Getting started, Known limits, [updates](../guide/updates.md)).
  - "Opens without a warning" is right, but the first time macOS asks its usual question about an app from the Internet.
  - Right: the menu bar icon, the microphone's permission, uninstalling through the Trash, the folders in
    [Delete your data](../guide/privacy.md#delete-your-data).
- **1.x on a Mac below macOS 14.5.** 1.x runs there and its updater doesn't look at the version of macOS, so
  it would install a 2.0 that can't open. It has to be decided before promoting whether that's accepted.
- **"It isn't signed with a Windows certificate."** Morgan put Windows signing off (D6 in the
  [plan](../rebuild/PLAN.md#9-decisions-for-morgan)), so 2.0 ships unsigned. Wrong if that changes.
  Getting started and the README say it too.
- **"OpenRouter and Cursor have had less testing."** Neither had been tried with a real account when this
  was written.
