# 0021 · Scrolling, long threads, the Run button and first frames

- **Status:** accepted
- **Date:** 2026-12-23
- **Decided by:** Morgan asked for each change below on 2026-12-23. The details are the coordinator's and the
  agents', and Morgan may overrule any of them.
- **Changes:** screens.md (the thread transcript, the composer, Settings › Providers, the Run button);
  `docs/design/system/motion.md`; the store's schema (v17); the engine's model lists

## Decisions

1. **Only you move the conversation.** A thread opens at its end, and sending a message brings the end into view.
   After that, nothing the agent writes moves the view, even when you're at the bottom. "Jump to latest" appears
   when there's more below. It takes you to the end once and doesn't start following.
   - As built: `apps/web/src/timeline/useTranscriptScroll.ts`, with the rules in `stick.ts`.
   - Known downside: right after you send, only the first lines of the reply show above the composer. Placing the
     sent message at the top of the view would fix that if Morgan wants it.
2. **Reopening a thread starts at the bottom from the first frame.** A thread with sub-agents was drawn empty
   before its messages arrived, and the composer's animation then slid the whole conversation past. The thread
   now keeps its loading shape until the messages arrive.
3. **The scrollbar fades.** It shows while you scroll or when the pointer is over it, starts fading 2 s after
   scrolling stops, and is gone by about 2.4 s. With reduced motion it hides without the fade.
4. **Streaming stays at 50 ms, in whole words.** Table rows and a code fence's opening line also wait until
   they're complete.
   - Measured against 100 ms, 200 ms and whole lines in a production build: slower updates saved no main-thread
     time beyond noise.
   - Whole lines held text back a paragraph at a time.
   - Whole words stopped half-written words from jumping to the next line.
5. **Long threads take less space.**
   - Schema v17 packs older history, using a frozen compression dictionary in
     `packages/core/src/store/pack.ts`. Never edit that dictionary: already-packed history needs it to be read.
   - A history page is capped at 1 MiB.
   - In the test thread, the store went from 157 MB to 58 MB.
   - The client can let go of old pages (`trimItems`, `keepItems`). The transcript lets go of them half a
     second after the view settles at the end. It keeps at least 100 items, and enough to fill twice the view plus
     the zone where older pages load. It never lets go while you're scrolled up, while text is selected, while a
     visual is open full size, during a jump to a passage, or while sharing gathers the thread
     (`apps/web/src/timeline/useTranscriptWindow.ts`, `window.ts`). In a 10,000-item thread, back at the end, the
     JS heap went from about 23 MB to 15.3 MB, and nothing on screen moved. The timeline was already virtualized,
     so no further windowing was needed.
6. **Agents set up the Run button.** A project can have several named commands. Agents save, change or suggest
   them with the `mythra_run_commands` tool.
   - Saving or changing commands asks for your approval unless the agent has full access.
   - "Allow for this thread" covers only starting and stopping Run, not changing its commands.
   - Sub-agents without full access can't use Run.
   - An approval request waits 45 seconds.
   - "Set up Run" suggests commands from the project's own files, with no model turn.
   - "Open" opens the running app, and a failed run shows a card with "Ask the agent to fix it".
   - "Trust and run" trusts an untrusted project and runs it.
   - A run started by an agent is recorded as the agent's.
7. **The composer is right from its first frame.**
   - The model and access chips show the last values shown for that place (`apps/web/src/composer/lastShown.ts`),
     never a "Model" placeholder.
   - The engine keeps the model lists that provider detection reads at start-up and serves them for 60 s, so
     onboarding has them ready. Anyone asking during a detection shares it. One provider is never detected twice
     at once.
   - Onboarding asks for the lists while it's open, and loads the thread page's code once the welcome scene ends.
8. **Smaller fixes Morgan asked for:**
   - The effort setting's highlight glides to the new level.
   - The sidebar peek closes with its opening motion in reverse (`--ease-in`).
   - Ctrl+B works when the key event has no `code` (PLATFORM-075).
   - Narrowing the window leaves the sidebar closed, and a peek never changes whether it's docked.
   - Settings › Providers rows open from their arrows too.
9. **Replies can use underline and highlight, sparingly.** Morgan asked that agents can use bold, italics,
   underline and highlight "but to use those tools tastefully".
   - Underline is `<u>` and highlight is `<mark>`: only those two exact tags, without attributes. Any other HTML
     shows as typed, and code is never affected. `==` was ruled out because it turns up in ordinary text about code.
   - Highlight uses its own soft colour (`--highlight`), not the accent, which is kept for "needs you".
   - Every provider gets the same fixed "Formatting replies" note, identical in new and resumed sessions:
     - Claude: appended to the system prompt.
     - Codex: `developerInstructions`.
     - Cursor: the `/mcp` server's instructions (CURSOR-018).
   - Threads already open take one prompt-cache miss on their first resume after the update.
10. **A performance and footprint pass, and a clean-out.** Morgan asked to make things faster and smaller wherever
    there was room, and to remove code that does nothing.
    - The engine answers sooner after starting: 366 to 255 ms. It uses a compile cache, and nothing loads before
      it's needed.
    - The engine's bundle carries Zod's messages in English only: 1,559 to 1,302 kB.
    - The page loads less up front. Settings, a project's page, the Inbox and Usage load after the app opens. The
      first script went from 1,157 to 952 kB, and the first style sheet from 237 to 170 kB.
    - Database backups are kept gzipped: 22.7 to 10.7 MB each, up to three.
    - Setup compresses the Node runtime on disk with Windows' `compact`: 91 to 34 MB, for about 1.5 s of setup.
      If compressing fails, the file stays as it was. Run `pnpm staging:drill` before the next release, because
      setup changed.
    - Unused code went, and duplicates were folded into one, 683 lines in all: link detection (now in
      `packages/protocol/src/links.ts`), the icon sets and switches, providers' reading of environment variables,
      and test helpers. A disabled switch in project settings now ignores the pointer, as Settings' switches do.
    - Database backups: one is made only just before an update changes how the database is laid out. Morgan
      decided they are deleted after 30 days, except the newest, which always stays. The three-copy limit
      still applies. Age comes from the time in the file name, and a pass runs at each start and once a day.
11. **Release decisions, 2026-12-23.**
    - Windows code signing (D6) is put off: 2.0 ships unsigned on Windows, like 1.x.
    - 2.0 is published for macOS and Windows at the same time. Once the PC build is ready, the Mac pass makes it run
      as well there before anything is published.
    - Search covers thread titles and the text of conversations, in two clearly separate sections. Archived
      threads aren't searched (PLAN.md M7.8 H1).
12. **Git and GitHub before 2.0.** An audit found the gaps, and Morgan approved fixing them (PLAN.md M7.8 H2–H4).
    - Signing in to GitHub in Mythra must be enough to push, open and merge pull requests, publish an existing
      project and clone a repository. `gh` stays only as a fallback.
    - Every project is a Git repository: Mythra sets one up itself when a folder isn't one.
    - New threads start from the latest code on GitHub, say when there are uncommitted changes, and can start
      from a chosen branch.
    - Land notices the user's own edits before running checks.
    - Left for after 2.0: a pull request's GitHub checks and review comments, submodules, organisation and public
      repositories, moved project folders, signed commits, and GitLab or Bitbucket.
13. **A real GitHub run before release, 2026-12-23.** Morgan asked for a live test through the app: a private
    repository, a small calculator built over several turns, branches, Land by merge and by pull request, undo,
    fetch, clone and publish, then the test repositories deleted. Everything worked except four bugs, now fixed:
    Keep refuses while a merge is unfinished (GIT-054); undone files no longer show as changed because of Windows
    line endings (GIT-055); after an undo the remaining work can still be kept and landed, because the thread goes
    back to the Receipt of the last turn still standing; and Land works in an untrusted project that has no checks.
    Follow-ups from the same run: the window waits (up to 20 s) while WebView2 still holds its data folder after
    a quick restart or update instead of closing (PLATFORM-097); the lazily loaded pages no longer log a React
    error at startup; and undoing the turns that began a merge also calls that merge off, while Redo brings it
    back (GIT-056, schemas v19 and v20). The same goes for a rebase, cherry-pick or revert a turn began;
    only `git am` is left, since Git keeps nothing that tells one from the next.
