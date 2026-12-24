# 0019 · Sixteen changes from Morgan's second look at the dev build

- **Status:** accepted
- **Date:** 2026-12-22
- **Decided by:** Morgan (the asks); the coordinator filled in the details below, and Morgan may overrule any of them
- **Changes:** M7.8 findings G1–G16 in [PLAN.md](../rebuild/PLAN.md); screens.md (the model picker, the Agents
  panel, the sidebar project menu, Inbox, the sidebar footer, adding a project); Settings › Updates

## Context

Morgan ran the dev build again on 2026-12-22, after round 1 ([0017](0017-dev-build-findings-round-1.md)) was merged.
These came out of that look. G3, G5 and G9 started as questions; their answers and what was built from them are
recorded under each.

## Decisions

1. **G1 · The model picker's effort explanation goes.** In its place, one quiet line with a small up-pointing
   right-angle arrow says that right-clicking a level makes it the default across the app (F14).
   - As built: "Right-click a level to make it the default everywhere", with a drawn arrow, only where levels show.
   - Follow-up (2026-12-23, Morgan's change): the arrow is bold and comes after the text: its line runs on from the
     last word, turns up through a clean, rounded right angle and points at the levels. It's drawn on whole pixels
     like the app's icons, a little bolder (2 px); a first version, before the text and close to Morgan's rough
     sketch, looked hand-drawn. The "Effort" title is gone, and the "Default" tag moved from under its
     level to right over it, so nothing but the hint is below. A model without that level shows "Default: High"
     there instead. Screen readers still hear "Effort" and the default.
   - Follow-up (2026-12-23, Morgan's change): the arrow is gone, because it only pointed between two levels. The hint
     and the "Default" tag stay as they were.
2. **G2 · Every sub-agent goes through Mythra.** Morgan asked Haiku to start a sub-agent and nothing appeared: the
   provider's own sub-agent tool ran it inside the CLI, outside Mythra's orchestration. Any sub-agent an agent in
   Mythra starts is a Mythra sub-agent, shown in the app; a native one that slips through is still shown, never
   dropped. The Agents panel lists only sub-agents, and only those of the thread being viewed. A new one fades in
   and glides down a little from the top, pushing the others down a spot, the same whatever the motion setting
   says.
   - Cause: Mythra's own guidance told agents to use the provider's sub-agent tool for helpers on the same
     provider, Claude Code's `Agent` tool was left on, and the thread dropped what it started; the panel listed
     only Mythra's sub-agents, and every thread's rather than the open one's.
   - As built: Claude Code's and Codex's own sub-agent tools are off in every session, sub-agents' included
     (CLAUDE-081, CODEX-073), and `mythra_delegate` is described as the only way; a sub-agent at the maximum
     depth therefore can't start helpers. A native sub-agent that still starts (a Claude skill set to run in its
     own fork, CLAUDE-082) is shown in the thread and panel, marked "Run by Claude Code itself". The panel lists
     the open thread's sub-agents, newest first (a sub-agent's page shows its parent's); Ctrl+K still finds
     working agents everywhere. New rows fade in sliding down 8 px while the others glide down a spot. Two real
     Haiku runs asked to start a sub-agent both used `mythra_delegate`.
   - Cursor: its Task tool can't be turned off in the mode Mythra uses (CURSOR-025), so its sub-agents are shown,
     marked "Run by Cursor itself" (CURSOR-026), and Cursor sessions now get the same `mythra_delegate` guidance
     through Mythra's MCP server (CURSOR-018). Its follow-up requests no longer show as denied. Not yet tried on a
     live Cursor turn: the CLI on Morgan's PC is signed out.
3. **G3 · Agents can show better HTML and CSS in the chat.** Improve what agents can show (the app's look inside
   the visual, sizing, guidance, a clear fallback) without loosening the sandbox. Bigger ideas come back to Morgan.
   - Before: almost no guidance, so pages came out bare, unreadable in dark mode, too tall (`100vh`), cut off
     when wide; `localStorage` stopped a page's script; controls opened full size instead of working; a blank
     page said "Rendering…" forever.
   - As built: pages get Mythra's colours, radii and a small base stylesheet (the agent's own styles win), follow
     light and dark live, and a page readable in only one mode is shown in that mode. Height follows fonts,
     animations and resizing; wide pages scale to fit, tall ones scroll at full size. Controls work in place. A
     blank or failing page says so, with the error, View source and "Ask the agent to fix it". `mythra_show`'s
     description lists the colours, classes, limits and an example, and a page that needs a script or stylesheet
     from the web is refused with the reason. The sandbox and its content policy are unchanged.
   - Not built, for Morgan: Chart.js inside pages (~200 KB each), links that open in the browser after a prompt,
     buttons that send a reply (needs a confirm), the agent seeing a picture of its own page, updating a visual
     in place, project images inside pages.
4. **G4 · Files an agent mentions are links.** Clicking one shows it in File Explorer (Finder on a Mac) with the
   file selected. Only real files inside the thread's checkout or project are linked; a link reveals, never opens
   or runs.
   - As built: inline code paths (with or without `:line`), absolute paths and Markdown links to local paths, in
     replies and the Receipt. The engine checks each message's paths in one cached batch (`files.locate`); only a
     real file or folder inside the thread's checkout (or the project once the checkout is gone), after following
     junctions, becomes a link. Click or Enter selects it in File Explorer or Finder; folders open. Agents are told
     to name files by their path from the working folder.
5. **G5 · New Claude models show up.** Opus 5.6 and Sonnet 5.6 were missing from the picker; new models should
   appear without a code change where the provider allows it.
   - Cause: Mythra lists the models Claude Code reports, and each version lists only those it knows. Morgan's
     PC has 2.1.346; the 5.6 models arrived in 2.1.354 (CLAUDE-085). Nothing in Mythra filtered them.
   - As built: the engine notices within 30 s when a provider's program file is replaced and reads its models
     again, with no restart. The picker and Settings › Providers say which models need a newer version and point
     to Settings › Updates (from a small table of releases, so a future model still appears after an update but
     is named in the note only once the table has it). API-key users see "Opus 5.6", not "Opus". Prices for both
     5.6 models are added. Codex was not missing any.
   - Correction (2026-12-23): the cause above was wrong where it matters. 2.1.346 doesn't *list* the 5.6 models,
     but it passes on any model id it's given: T3 Code runs Opus 5.6 through the same program on Morgan's PC.
     So Mythra hid a model that worked. Now an older Claude Code's list gets the released models it lacks (Opus
     5.6 and Sonnet 5.6), each row saying it's newer than that list, and the "needs a newer version" notes in
     the picker and Settings › Providers are gone, since no model is known to need one. If Anthropic refuses
     such a model, the turn fails and says so, and no other model answers instead (CLAUDE-085, CLAUDE-087).
     Sonnet 5.6 on 2.1.346 hasn't been seen running; Anthropic's docs ask for 2.1.354 for both.
   - Follow-up (2026-12-23, Morgan: "It should always be whatever the latest Opus model is"): Claude Code's
     default in Mythra is the newest Opus in its list, one Mythra added included, not Claude Code's own
     default or the `model` in its settings. It applies until the user stars a model (Settings and onboarding
     star it) or a project sets one, and moves by itself when a newer Opus appears. A starred model stays;
     one starred as plain "Opus" follows Claude Code's alias, as before. The picker tags the default in every
     list, not only Favorites. Where an organization offers no Opus, Claude Code's own default stands. If
     Anthropic refuses the newest Opus for an account, the turn fails and asks for another model (CLAUDE-087).
6. **G6 · Settings › Updates.** One place for updates: Mythra Code's own check for updates, and an Update button
   for the installed Claude Code and Codex, run the right way for how each was installed.
   - As built: rows for Mythra Code (check for updates moved here from General; the tray keeps its shortcut),
     Claude Code and Codex, each with its version, how it was installed and the newest version (read from the
     same channel). Supported: each program's own installer (`claude update`, `codex update`), npm global,
     Homebrew and WinGet; pnpm, Bun, Volta, the ChatGPT app, custom paths and anything needing administrator
     rights get the command to run by hand, and Mythra never asks for elevation. The update runs as the
     engine's own child with a 10-minute limit and its log shown, and counts as done only when a newer version
     answers `--version`. With agents running, an own-installer update installs beside the old version after a
     confirm (threads use it from their next message); npm, Homebrew and WinGet wait until agents finish. The
     engine then detects versions, abilities and models again (CLAUDE-083, CLAUDE-084, CODEX-074, CODEX-075,
     PLATFORM-046). No real update was run on Morgan's PC.
   - Follow-up (Morgan, 2026-12-23, after updating Claude Code and Codex there): "The button still showed Update and it
     was black like I had not clicked it but it showed the spinning circle". Between the press and the engine's
     answer the row put a spinner in the unpressed button. Now the button turns into a quiet, disabled "Updating…"
     at the press and stays so until the engine reports how the update went. The row's status shows the time
     so far, the versions and the last line the program printed. "Check for updates" reads "Checking…" the same way.
   - "They seem slow to update through the app right now": partly Mythra. From the dev build's own record, Claude Code
     took 71 s: `claude update` said it succeeded after 17 s, then stayed open, and Mythra waited for it to exit. The
     update is now done once that line arrived and the new version answers (CLAUDE-088). Codex took 63 s, all of
     it in its own installer: 20 s before it printed anything, about 25 s to download (209 MB) and unpack, 17 s
     for the first start of the new program (most likely the virus scanner); Mythra added under a second.
     The sizes were ordinary: Claude Code 133 MB compressed (125 MB for 2.1.346), Codex 209 MB (202 MB for
     0.177.1). Neither program prints anything while it downloads.
   - Fixed on the way: the new version's first start can take about 10 s, Mythra's limit for it, so a good update
     could have read as "no longer starts". It now gets 60 s (PLATFORM-049).
7. **G7 · The Inbox loses its subtitle.**
   - As built: the title sits where other pages' titles do; "Back to the default order" moved beside it and shows
     only once something has been moved.
8. **G8 · Project instructions can be edited in the app.** "Open in editor" did nothing. It becomes Edit and Save
   right on the page, and a switch moves between `AGENTS.md` and `CLAUDE.md` when both exist.
   - Cause, most likely: it did open Cursor, but slowly and behind Mythra (the engine launches it), with no
     "opening" note and any error hidden.
   - As built: Edit, Save (Ctrl+S) and Cancel on the page, with saved, unsaved and failed states; unsaved edits
     are never dropped without asking; a file changed on disk is never overwritten silently. A tab per file says
     which agent reads it, and notes when `CLAUDE.md` only points to `AGENTS.md`. The same editor is in the
     project's settings. Fixed on the way: a folder with only `CLAUDE.md` counted as having no instructions,
     saving could write through a link outside the project, and a linked `CLAUDE.md` could be replaced by its
     import line. Project settings may still edit instruction files in subfolders (M3.17's folder rules).
9. **G9 · A project's access level can be changed later.** It sets the starting level for the project's new
   threads (decision 0018), and can be changed in the project's settings with the same rules.
   - It already could, under the project's ⋯ › Agents; General now shows the current preset with a Change button.
     It sets new threads' starting access and effort (and model, if the preset has one); existing threads keep
     theirs. Its sub-agent and follow-up limits apply to every thread in the project from the next launch.
   - Follow-up fix: limits saved as "Only me" were stored but never applied; the engine read only the project's
     file. Delegation, depth and follow-ups now use the same resolved settings the page shows
     (`project-config/src/limits.ts`): the user's own limit wins, a repository file can only tighten otherwise,
     and a looser one shows with Allow. Unreadable settings start no sub-agents. A project file already above
     the defaults drops back to them until the user allows it.
   - Also: windows Mythra opens for the user (editor, File Explorer, links, sign-ins) may take the foreground
     (PLATFORM-047), so they no longer open behind Mythra. Not yet confirmed with a slow editor in a desktop build.
10. **G10 · The project's ⋯ menu gets "Show in File Explorer" and "Remove from Mythra".** Removing takes the project
    out of the app only; its folder and files stay on the computer.
    - As built: removal can't start while any of the project's threads or sub-agents is working, waiting on the
      user, or running checks or a terminal; the dialog lists them to stop first. Then every thread leaves Mythra,
      the worktrees Mythra made are deleted (uncommitted changes in them are listed first; unmerged branches are
      kept), and trust, checks, Run commands and personal agent settings are forgotten. The folder, including
      `.mythra/project.json`, stays; adding it again makes a new, untrusted project.
    - Changed by Morgan on 2026-12-23: the Remove button must not be black in light mode and must look good in
      dark, and a removed project leaves the sidebar with an animation while the rest glides up.
    - As built (2026-12-23), the button: it was drawn as the key button (ink: near-black in light, near-white in
      dark) with red text on top. Destructive buttons are now red text and a red-tinted hairline on the raised
      surface in both modes, and `Button` no longer accepts key and negative together. The same mistake is fixed in
      Edit's Remove bar and its dialog, and in Discard attempt. A borderless red button keeps its red under the
      pointer.
    - As built (2026-12-23), the motion: when the engine reports the project gone, its rows slip left and fade, last
      one first, and what's below glides up, about 380 ms in all; removing several from Edit does the same. The
      thread rows stay until then instead of dropping out one by one. If the project was open, its page fades over
      New thread in the same moment (design/system/motion.md). It plays under Reduced motion too, like the other
      glides (decisions/0017).
11. **G11 · In a thread, the usage footer follows the thread's provider.** The user can still switch it by hand, as
    now.
    - As built: in a thread the footer shows the limit of the account that thread runs on (the 5-hour one, else
      weekly; a saved pin for that provider picks the kind). With no plan limit it says "No plan usage", or
      today's API spend if there is some; never $0.00. A limit picked in a thread lasts while the user stays on
      it (Settings, the Receipt or a sub-agent opened from it keep it), ends on going to another thread or page,
      and never changes the saved pin. A sub-agent shows its own provider. Switching threads crossfades.

12. **G12 · A welcoming first run.** Added by Morgan later on 2026-12-22. A new user is welcomed warmly and guided
    through what matters most: connecting a provider, optionally GitHub, a first project, then a short look at
    how to work in Mythra. Every step after providers can be skipped, the flow resumes after a restart, and can be
    run again later.
    - Changed by Morgan later the same day: everyone sees it once, the first time they open the new version,
      new users and people upgrading alike. Someone who used Mythra before is welcomed to "the new Mythra Code",
      and steps they've already done (providers, GitHub, projects) show as done and stay quick.
    - As built: Welcome (the G14 scene, then "Welcome to Mythra Code", or "Welcome to the new Mythra Code" and
      "Rebuilt from the ground up" for someone coming back), Agents (Settings' provider rows; the one step that
      can't be skipped, though Finish later leaves), GitHub (optional), Project (the existing form; "You already
      have 4 projects" and Continue), Look (theme, accent, default model) and a six-stop tour drawn from the app's
      own parts. Steps already done are ticked ahead of time. The engine starts it once per data folder; "coming
      back" means a folder from before onboarding or a PC with 1.x's database (only its existence is checked).
      Quitting midway resumes on the same step; Finish later leaves "Finish setting up" in the sidebar, New
      thread and Ctrl+K; finished never returns. Settings › General has Take the tour and Open setup.
    - Changed by Morgan, 2026-12-23, after going through it in the dev build. As built:
      - **Plans by their real names.** ChatGPT read "ChatGPT (prolite)": the Codex adapter showed Codex's raw plan id. It's
        now "ChatGPT Pro 100", the name Codex itself uses, everywhere the account shows, Usage included; a plan we don't know
        is just "ChatGPT" (CODEX-077). Claude Code names its plan itself, "Claude Ultra", and that is shown as is (CLAUDE-086).
      - **Light by default.** A new install starts in light from the window's first frame (`mode.rs`, `index.html`,
        `tokens.css`, `DEFAULT_APPEARANCE`). A saved mode stays; someone who never changed anything in Appearance gets light.
      - **Green instead of amber,** which was too close to orange: a leaf green (hue 142), 3.1:1 or better as a dot and 4.8:1 or
        better as text in every theme and mode. A saved amber becomes green.
      - **A way into the app.** The end of the setup, and leaving it, no longer cut to the app: the step recedes, the small
        mark travels into New thread's, the sidebar slides in and the composer rises, focused, in 820 ms (motion.md › The
        first run). The tour on its own still just fades back to where it was opened.
      - Found on the way: the production build writes 170 ms as .17 s, and the app read that as 0.17 ms, so in a packaged
        app every closing layer, dialog and menu, and every slide timed in code, was over at once. Fixed in `theme/tokens.ts`.

13. **G13 · The animated logo.** Added by Morgan later on 2026-12-22. The `>` blinks in light mode as it does in
    dark. Every so often the logo's pieces drift gently apart and settle back together, as the original logo
    animation on the Mythra website did; the hover animation stays as it is.
    - Cause: the `>` is a hole in the mark, filled cream when "on"; on a near-white background on and off looked
      the same. In light mode it now fills with the theme's ink (`--text-1`).
    - The original (website `88a28dc`, `@keyframes breathe`): a 5.6 s ease-in-out cycle, pieces 0.35 s apart, each
      drifting a few logo units. The app already had it, but at 120 px it moved about 2 px and was off under
      Reduced motion. It now drifts 2.5 times as far (`--mythra-logo-breath`), ignores the motion setting, eases
      back to rest when hover starts and resumes 1.3 s after the pointer leaves, and stops while hidden.

14. **G14 · An animated welcome scene.** Added by Morgan later on 2026-12-22. Onboarding opens on a crafted,
    original animation: a bunch of flowers, the camera tilting up to look down on them, the flowers forming the
    Mythra Code logo, which turns to leaves, grass, circuit boards and drafting tools, then settles. Skippable at
    any moment.
    - As built: 12 s in WebGL2 with no dependency (20 KB gzipped, loaded on demand): a mound of flowers opens in
      the wind, lifts as the camera rises to look straight down, and lands as the logo with daisies for the `>`;
      leaves unfurl through it, grass grows from the `>`, a circuit board draws its traces, a blueprint brings a
      compass and maths glyphs, then the logo's orange spreads from the `>` and it settles, breathing. All shapes
      are procedural and original. It lowers its detail when frames run slow, and shows the animated logo when
      WebGL2 is missing or frames stay too slow. A click or key skips to the end. Measured only on a desktop GPU
      in Chrome so far. Onboarding (G12) hosts it.
    - Follow-up, 2026-12-23: Morgan opened the dev build and saw only the last frame. The 12 s had most likely
      played with nobody watching: the window had been open for hours, and WebView2 calls a minimized or covered
      window visible, keeps drawing it at full speed, and gives one that opened behind another program the focus
      (PLATFORM-048). Now the shell tells the page whether its window is in front (`ShellWindowState.inFront`), and
      the scene's clock runs only while it is, so whoever comes to it later sees it from where it stopped, or
      from the start.
    - Also: the click that brings the window forward no longer skips; only Enter, Space and Esc do, not any key,
      and not one still held; and slow frames end the scene only after more than 6 s of them at the lowest detail
      (it was about 3 s from the start, which an app still starting could reach).
    - Changed by Morgan, 2026-12-23, after watching a video of it ("that's what I want people to see when they first
      open it up"). First, nothing skips it: no click, no key, no Skip button. Second, it opens blank, a flower is drawn
      with a sketch pencil and coloured in with colour pencils, and that becomes the bunch; the rest stays as it was.
    - As built: 6 s before the old first frame, so 18 s in all. A graphite pencil draws a poppy with its stem and two
      leaves on the app's own canvas colour (silver lines in dark mode, as on black paper); coral, green and wine
      pencils colour it in. It's the big poppy already at the top of the bunch, so it turns real where it was drawn,
      from its heart outwards, while the camera backs away and the others come up round it. From there everything
      plays as before; the only difference is that poppy, now cut finer because it's seen close to.
    - The setup shows no controls and hears no keys until the scene has settled; the Skip button is gone for good.
      Back to Welcome, and Finish setting up in the same window, show it settled; a restart, or Open setup in Settings,
      plays it again. What can still end it early: a computer too slow for it (as above), or without WebGL2.
    - Changed by Morgan, 2026-12-23: once drawn, the flower should move like an old-school animated film, at a lower
      frame rate, for a second or two before it turns into the 3D flower and joins the others.
    - As built: 2 s more, so 20 s in all. The coloured drawing dances on its stem for 1.7 s: it winds up to the left,
      swings right and back, its petals fold and open and its leaves lift in turn. It's 17 separate drawings, each held for
      two or three 24ths of a second (about 10 a second), every one lined and hatched afresh so it shimmers. The
      real flower takes over in the middle of a swing with the drawing still on it, and the same dance runs out,
      now in every frame, while the bunch comes up round it. From the bunch on nothing changed.
    - Also Morgan's: no "Copy image" on a right-click. It was F16's own menu, which kept that item for images, and
      WebView2 counts any canvas as one. The item is gone from the whole app, and nothing on the welcome can be
      selected, so the welcome has no menu at all.
    - Changed by Morgan, 2026-12-23: the leaves left parts of the logo bare. They should cover all of it, with a few
      spilling over the edge, be autumn leaves instead of green ones, and blow away to the right, off the screen,
      with the grass showing underneath as they go.
    - As built: 1.4 s more, all of it in this stage, so 21.4 s in all; everything after it plays as before, 1.4 s later.
      About 950 maple, oak and beech leaves, gold and orange on the sides, red in the middle, burgundy and brown on
      the fold, each with its own veins, curl and turning. They drop in from 5.1 s, one laid wherever ground still showed
      (99.6% of the mark, the rest slivers), then looser ones on top and a few over the edge in uneven groups. The
      daisies of the `>` lie on them. The grass grows underneath, held down; from 7.1 s a gust crosses from left to
      right, each leaf tumbles off the right of the screen, and the grass springs up where it lay. Nothing fades.
    - Morgan chose **Paper Waltz** on 2026-12-24 after watching three scored versions of the scene. The
      bundled audio is the stereo mix from that preview, including the pencil, leaves, circuits and compass.
      The piano, bass, brushes and effects were generated with Sound. Only the welcome scene plays it.
      The last note rings under the words. The controls still appear at 21.4 s.
15. **G15 · More for agents' pages.** Added by Morgan later on 2026-12-22, from G3's list: interactive charts
    inside pages, links that open in the browser after a prompt, a picture of its own page for the agent,
    updating a page in place, and images from the project inside pages. Not built: buttons on a page that send a
    reply as the user (questions, G16, are the way to ask).
    - First, Morgan's later ask: a page appears as part of the reply, not as a separate box. No border, header or
      background at rest; the reply's column, type and rhythm; controls and a faint outline only on hover or focus,
      so it is still clear what the agent drew.
    - As built: no box at rest, the reply's column, type and spacing, at the place `mythra_show` was called; the
      toolbar and outline appear on hover or focus, and a background the agent chose is kept. A page with an
      Allow, Approve or Deny style button or a password field always shows its outline and "Made by the agent,
      not a Mythra question". Charts: `<script src="mythra:chart.js">` loads the app's pinned Chart.js, themed.
      Links: a real click asks, with the full address and the site in bold; web links open in the browser and
      the thread's own files show in their folder; three refusals in a row silence a page for a minute. The
      agent's view: `check: current|light|dark` returns a picture of the page with its size, script errors and
      blocked requests (needs the app open). Updates: `replaces` makes a new version and keeps the older ones
      readable. Pictures: PNG, JPEG, GIF, WebP and SVG from the project, up to 2 MiB each and 20 or 5 MiB per
      page, embedded by the engine under G4's path rules. The sandbox stays sealed otherwise.
16. **G16 · Links and questions in the chat.** Added by Morgan later on 2026-12-22. Web and `localhost` links an
    agent writes open in the user's browser. Agents on every provider can ask the user questions (choices,
    several at once, free text) and get the answers, at every access level.
    - Links as built: Markdown links, bare `http(s)://` and `localhost`/`127.0.0.1:port` (also alone in inline code,
      not in code blocks), in replies, the user's messages and the Receipt; only `http` and `https`. A click,
      Enter or middle-click opens the default browser with no prompt; hover shows the real address, and a link
      whose text names another site asks first.
    - Questions before: Codex could never ask outside its plan mode (CODEX-076), Claude dropped typed text when an
      option was also picked, and Cursor's own tool takes options only. Now Codex asks at every level, Claude gets
      both, and Cursor also gets `mythra_ask` (CURSOR-027: it returns after 45 s and the agent asks again, since
      Cursor gives up on a tool call at 60 s). The card shows one question at a time ("1 of 3"), numbered
      options, "Something else…", Back, Next or Send, and Skip (go on with your best judgement); 1–9, Enter and
      Ctrl+Backspace work; unsent answers survive switching threads; the thread keeps each question and answer.

## What it rules out

- A sub-agent the user can't see.
- A file link that opens or runs a file, or reveals a path outside the thread's checkout or project.
- Deleting a project's folder from "Remove from Mythra".
- Updating Claude Code or Codex by changing their config or sign-in files.
