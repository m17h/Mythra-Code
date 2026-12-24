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
- **The Mac.** The notes, the [README](../../README.md) and the [guide](../guide/README.md) were
  written on 2026-12-24 for a release on macOS and Windows at once, while the Mac pass (M3.8, M7.4) was
  still under way. Check these against the Mac build before publishing:
  - It's signed and notarized, so it opens from the DMG without a warning. The README and Getting
    started say so.
  - Notifications: "for Windows only for now" in Known limits, and in the [Inbox](../guide/inbox.md)
    page. `notify.rs` had no Mac version then.
  - The tray icon is in the menu bar, and opens the window again ([threads](../guide/threads.md),
    [updates](../guide/updates.md)).
  - The microphone asks for permission ([voice](../guide/voice.md)). Ctrl+Space becomes ⌘Space,
    which macOS keeps for Spotlight, so the voice page tells Mac users to use the microphone button.
  - Uninstalling by dragging the app to the Trash, and the folders [Delete your data](../guide/privacy.md#delete-your-data)
    names.
- **"It isn't signed with a Windows certificate."** Morgan put Windows signing off (D6 in the
  [plan](../rebuild/PLAN.md#9-decisions-for-morgan)), so 2.0 ships unsigned. Wrong if that changes.
  Getting started and the README say it too.
- **"OpenRouter and Cursor have had less testing."** Neither had been tried with a real account when this
  was written.
