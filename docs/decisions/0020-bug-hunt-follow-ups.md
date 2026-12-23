# 0020 · Eight follow-ups from the bug hunts, and idle provider processes

- **Status:** accepted
- **Date:** 2026-12-23
- **Decided by:** Morgan approved the coordinator's eight recommendations; the details below are the coordinator's,
  and Morgan may overrule any of them
- **Changes:** screens.md (the thread transcript, the Receipt, Git errors, the sidebar, Settings, request cards);
  the engine's provider session lifecycle

## Context

On 2026-12-23 five agents looked for bugs in the UI, the engine and providers, Git, performance and the codebase's
health. They fixed what was clearly wrong. These eight asked for a decision, and Morgan said yes to all of them.

## Decisions

1. **A failed snapshot shows in the thread.** When the engine can't take the snapshot Undo needs, the thread shows one
   notice for that turn saying Undo can't restore it, and why.
2. **The Receipt names nested repositories.** When a turn changes files inside a folder with its own Git repository,
   which the snapshot can't capture, the Receipt says in one line that Undo can't restore changes there.
3. **A stale `index.lock` can be removed from the app.** A Git error caused by a leftover lock offers "Remove lock".
   The engine removes it only when no Git process is using that repository and the lock isn't fresh; otherwise it
   says why not.
4. **Idle provider processes close after 65 minutes.** A thread's provider process with no running turn, no
   waiting request and no running sub-agent closes after 65 minutes idle, and the next message resumes the session.
   - Morgan asked whether this would cost caching or make the next turn cost more. Prompt caches live on the
     provider's servers, are matched on the exact start of the prompt, and last at most about an hour whether or
     not the process stays open. So the limit is set past the longest cache life (65 minutes, not the first
     suggestion of 30), and a resumed session must send the same instructions, tool list and settings it had, which
     a test checks. Then closing never costs a cache that was still alive.
   - As built: tests compare the first launch with the resumed one for Claude, Codex and Cursor. Claude Code rebuilds
     its own part of the prompt on every resume (CLAUDE-089), which costs nothing after 65 minutes but can miss the
     cache when a session resumes sooner, such as after an engine restart. A Claude agent that scheduled a wake-up
     (CLAUDE-090) and Cursor with background work running (CURSOR-029) are never closed, because only their process
     can carry that work on. "Allow for this session" answers survive the close and an engine restart: the engine keeps them with the
     thread's session and hands them back on resume in the same permission mode (CLAUDE-093, CODEX-083, CURSOR-032).
     Archiving, a new session, or a change of provider, account or permission mode ends them.
5. **One sidebar row is highlighted:** the page you're on.
6. **Request cards don't repeat the command in their title.** The title says what kind of request it is, and the
   command block shows the command.
7. **The app sidebar collapses on Settings at narrow widths** (about 800 px), as it does on other pages.
8. **The sidebar fades at its top edge while scrolled.**

## Also fixed in this round, without a decision

Three small bugs the codebase-health pass found: usage was undercounted when a session's running total reset; a
project's choice cards ignored the arrow keys; and macOS path comparison differed between project settings and
Relay.
