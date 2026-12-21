# 0010 · What 2.0 keeps from 1.x, and how: providers, chats, Land, undo, import and cleanup

- **Status:** accepted; its automatic import is superseded by [0011](0011-no-1x-import-api-key-billing.md)
- **Date:** 2026-12-20
- **Decided by:** Morgan, after the coordinator's review of what 1.x had that 2.0 didn't yet
- **Changes:** PLAN.md sections 1 and 4; M3.25 to M3.31 added; M4.8 and M7.1 reworded; supersedes the
  "Claude and Codex only" part of [0008](0008-ui-approved-scope-trims.md)

## Context

After Alpha 1, Morgan asked what 1.x had that 2.0 still lacks, and whether each piece should come back
as it was, come back better, or stay out. The coordinator compared the 1.x README (1.22.2 on the PC)
with 2.0 and recommended a direction for each.

## Decisions

1. **OpenRouter and Cursor come back as providers; LM Studio stays out.** Morgan: "Since I know we can do
   other models through the Codex harness, I'm content with adding back in OpenRouter and Cursor. We'll
   leave out LM Studio though since I already have another app for that."
   - **OpenRouter runs through Codex** (as in 1.x): Mythra passes the model provider in each thread's
     config override and never writes the user's `config.toml`. It reuses the OpenRouter key the user
     already gives Mythra for voice (one keychain entry, never shown or logged). It is billed to an API
     key, so spending limits and estimated costs apply.
   - **Cursor runs through Cursor's own agent CLI** (`cursor-agent`, its ACP interface as in 1.x). That is
     an existing harness, so it stays within 0008's rule of no harness of our own. It gets its own
     provider package, quirk registry and fixtures like Claude and Codex.
2. **One Land button replaces 1.x's five Git buttons.** From the Receipt: "Merge into my branch" or "Push
   and open a pull request". Checks re-run first; a conflict stops it with nothing changed; the worktree
   is cleaned up afterwards; once a pull request merges, the local base branch updates by itself. No
   automatic publishing setting.
3. **Undo this turn** replaces 1.x's Checkpoints tab: an action on each turn in the chat, built on the
   snapshots the engine already takes at the start and end of every turn.
4. **Normal chats without a project.** Morgan: "I would like to just have the normal chats bc most people
   would expect that." A chat has no project folder of the user's; it gets a private working folder, and
   project tools (Run, checks, Land) don't apply.
5. **Old threads are imported automatically**, not opt-in: on first run, Mythra imports 1.x projects,
   chats and threads (read-only, as before: the old data is copied with the backup API, never changed).
6. **Bulk cleanup.** Morgan: "give users new tools to clean up their interface by easily opening an edit
   thing to select all threads and projects they want to remove and then removing all the selected ones
   with a single click and we have a select all button in case someone wants to start from scratch at any
   time." Removing takes items out of Mythra only. It never deletes the user's project folders or files;
   a thread with unkept changes or running work says so before it goes.
7. **No Files tab.** Agents read files themselves and "Open in editor" opens the user's own editor. To
   point an agent at a file, the message box gets **@ file mentions**.
8. **No saved workflows** (Morgan deferred to the coordinator). Plans, skills, sub-agent guidance and
   follow-ups cover what 1.x's workflows did; schedules still come right after 2.0.
