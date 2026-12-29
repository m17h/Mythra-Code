# Release notes

One file per version, named after it. `pnpm release:publish` reads `docs/releases/<version>.md`, where
the version is the one in `apps/desktop/src-tauri/tauri.conf.json`, and refuses to publish without it
([releasing](../operations/releasing.md)).

| Version | Notes |
| --- | --- |
| 2.0.0 | [2.0.0.md](2.0.0.md) |
| 2.0.1 | [2.0.1.md](2.0.1.md) |
| 2.1.0 | [2.1.0.md](2.1.0.md), a draft until it's released |

The text goes out exactly as written, on the GitHub release page and in 1.x's update notice. (2.0's own
update window doesn't show it.) So:

- put what someone has to know before updating at the top;
- use headings, lists and bold only: no tables, images or HTML comments;
- keep each paragraph and each list item on one line, however long. GitHub shows a line break in a release's
  text as one;
- use full web addresses for links. Relative ones don't work there.

## Before 2.0.0 is published

Settled in the final docs pass of 2026-12-26, and now in the notes, the [README](../../README.md) and the
[guide](../guide/README.md):

- **The Mac.** Notifications work on a Mac, and macOS asks first. Holding a key to talk is ⌃Space there. 2.0
  needs **macOS 14.5 or later**. The first time it opens, macOS asks its usual question about an app from the
  Internet. The menu bar icon, the microphone's permission, uninstalling through the Trash and the folders in
  [Delete your data](../guide/privacy.md#delete-your-data) were already right.
- **1.x on a Mac below macOS 14.5.** Morgan accepted on 2026-12-24
  ([0022](../decisions/0022-agents-across-threads-and-the-inbox.md), item 1) that 1.x installs a 2.0 there that
  won't open until macOS is updated. The notes say so at the top, and so do the README and
  [updates](../guide/updates.md#coming-from-1x).
- **Usage counts** ([0023](../decisions/0023-anonymous-usage-counts.md)). Every "no tracking" claim is replaced by
  what is sent once a day, what is never received, and how to turn it off, in the app's own words. 2.0.1 took
  the switch away ([0024](../decisions/0024-always-on-counts-and-sign-in-again.md)), and the README and the guide
  now say the counts are always on. 2.0.0's notes still describe the switch, as history.

Still true when this was written, and wrong if they change:

- **"It isn't signed with a Windows certificate."** Morgan put Windows signing off (D6 in the
  [plan](../rebuild/PLAN.md#9-decisions-for-morgan)), so 2.0 ships unsigned. Getting started and the README say
  it too.
- **"OpenRouter and Cursor have had less testing."** Neither had been tried with a real account when this
  was written.
