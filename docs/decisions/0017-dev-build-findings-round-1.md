# 0017 · Six changes from Morgan's first look at the dev build

- **Status:** accepted
- **Date:** 2026-12-22
- **Decided by:** Morgan (the asks); the coordinator filled in the details below, and Morgan may overrule any of them
- **Changes:** M7.8 findings F1–F6 in [PLAN.md](../rebuild/PLAN.md); screens.md (New project, New thread, the
  model picker, the sidebar footer);
  Settings › Appearance (design/system)

## Context

Morgan ran the dev build on 2026-12-22, ahead of testing the release candidate. These five things got in the way.
Morgan added a sixth later the same day.

## Decisions

1. **F1 · A new project is always a Git repository, and can also get a private GitHub repository.**
   - Making a new, empty folder always runs `git init`. The "Start a Git repository" switch is gone. Adding an
     existing folder doesn't change it: a plain folder stays plain.
   - In its place is a switch, **off by default**: "Make a private repository on GitHub". Under it is the
     repository's name. It follows the project's name as the user types (spaces become `-`, and characters
     GitHub refuses are dropped), until the user edits the repository name themselves.
   - Mythra makes the repository with the user's own GitHub CLI (`gh`), private, and sets it as `origin`. When `gh`
     is missing or not signed in, the switch is off and greyed, and it says why and what to do.
   - If GitHub refuses (the name is taken, or there's no network), the project is still made on disk. Mythra says
     plainly that the repository wasn't made and why. It never reports a repository that doesn't exist.
   - Fixed later on 2026-12-22 (the coordinator's decision): the first message in a new project failed, because a
     worktree needs a commit and `git init` makes none. A new project now gets an empty first commit, "Start
     <name>", under the user's own Git identity, and it's pushed to the GitHub repository when there is one. With
     no identity, or in any repository without commits, a new thread works in the project folder and says so.
   - Also fixed then: the new-thread screen says "Project folder, no commits yet" for such a repository instead of
     "New worktree", and changes by itself when the first commit lands. Everything else that needs a copy (plan
     items, a hand-off to a new worktree, another attempt, an agent's worktree) refuses up front and says why.
2. **F2 · The sidebar footer stops showing "$0.00 today".** Turns run on a Claude or ChatGPT plan cost nothing by
   the token, so that figure was always $0 for them, and it was the same for Codex. Instead:
   - The footer shows how much of the plan is left, for the tightest limit Mythra knows (for example
     "Claude · 62% left").
   - It shows dollars only when something was billed to an API key today.
   - When neither is known, it shows nothing. It never shows a $0 that means "not billed this way".
   - Added by Morgan later on 2026-12-22: hovering the figure (or focusing it) opens a card with each plan's 5-hour
     and weekly limits, and today's API spend if there is any. The user can pin one to the footer; the engine keeps
     the choice. By default the footer shows the tightest 5-hour limit, or the tightest weekly one when no plan has a
     5-hour limit; a 5-hour limit is never shown for a plan without one. Dollars show there when pinned, or when no
     plan limit is known.
3. **F3 · The model picker is two panes, as in T3 Code.** A sidebar lists the providers, and the models of the one
   picked show beside it.
   - The top of that sidebar is **Favorites** (a star). Any model can be starred or unstarred from its row.
   - Favorites are kept by the engine, so they survive restarts and every window sees the same ones.
   - Search still finds models across every provider.
   - Every model picker in the app uses the same component.
4. **F4 · The new-thread screen has no Project/Chat switch.** The choice is made at **New thread**: it offers
   "Chat", then the projects (and Add project).
   - A chat's new-thread screen shows only where it works ("Its own private folder").
   - A project's keeps its project chip, to change projects. The chip doesn't offer Chat.
5. **F5 · Sending the first message glides.** The composer moves smoothly down to where it sits in the thread
   (about 300 ms, easing out), while the logo and "What should we talk about?" fade away.
   - Changed by Morgan later on 2026-12-22: the glide runs the same with reduced motion on, whether that's set in
     Windows or in Mythra.

6. **F6 · OS settings never change the app.** Added by Morgan later on 2026-12-22: "OS configurations should never
   affect the app." Mythra looks and behaves the same on every computer, and only its own settings change it.
   - **Motion** is Full or Reduced, **Full** by default. "System" is gone. Windows' "Animation effects" switch does
     nothing in Mythra: the desktop window also tells WebView2 to ignore it, so scrolling stays smooth.
   - **Mode** is Light or Dark, **Dark** by default (the design direction names no default). "System" is gone. The
     window's own parts follow the app's mode, and the window opens in it with no flash of the other one.
   - **Contrast:** Windows' contrast themes don't repaint Mythra. Its own High contrast theme is the only one.
   - **Fonts** are named. "System monospace" is gone from the code fonts; Cascadia Mono stays the default.
   - **Dates, times, numbers and sorting** use US English everywhere ("2:40 PM", "Dec 14", "1,250"), whatever the
     computer's region. The time zone stays the computer's own, because that's where the user is.
   - A saved "System" becomes the default, and the other saved choices stay.
   - Display scaling (DPI) still applies: it's about the screen, not a preference.

## What it rules out

- Reading an OS preference in the UI, or formatting by the computer's locale. A test fails if one comes back.

- Running `git init` in an existing folder without being asked.
- Making a public GitHub repository from this screen. The switch only ever makes a private one.
