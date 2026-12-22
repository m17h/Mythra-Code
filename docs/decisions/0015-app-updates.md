# 0015 · App updates: a check one second after opening, and a button in Settings

- **Status:** accepted
- **Date:** 2026-12-21
- **Decided by:** Morgan, as a standing preference for every app (their `updating-apps` skill)
- **Changes:** Settings › General gets an **Updates** group, which design rule 25 needs sign-off for;
  PLAN.md M7.5

## Context

2.0's shell had no updater yet, and PLAN.md says how an update installs but not when the app looks for
one or where the user asks for it. Morgan's skill does: "My personal preference for how apps update is the
app checks for releases 1 second after app open either on the public repo (if the app is open source) or
the public repo we use only for releases (if app is closed source) and we have a check for updates button
available in settings as well."

## Decisions

1. **The app checks one second after it opens.** It also checks every six hours, as 1.x does, because it
   can stay open for days.
2. **Settings › Updates** (until 2026-12-22 a group in Settings › General; it has the updates of Claude Code and
   Codex too, protocol.md §5.10d) shows the version and "Check for updates". Once there's a newer version
   the button says "Update to 2.0.1…". The tray menu has the same entry.
3. **The feed is the public repo's `latest.json`**, the continuity value 1.x already uses. Builds without
   a feed (dev, beta) check nothing and show no Updates group.

## How it's built, not decided by Morgan

A check never downloads anything. The app asks before it downloads, and asks again before it stops working
agents (lifecycle.md §10.3).
