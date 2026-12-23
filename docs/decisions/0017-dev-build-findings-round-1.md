# 0017 · Eighteen changes from Morgan's first look at the dev build

- **Status:** accepted
- **Date:** 2026-12-22
- **Decided by:** Morgan (the asks); the coordinator filled in the details below, and Morgan may overrule any of them
- **Changes:** M7.8 findings F1–F18 in [PLAN.md](../rebuild/PLAN.md); screens.md (New project, New thread, the
  model picker, the sidebar footer);
  Settings › Appearance (design/system)

## Context

Morgan ran the dev build on 2026-12-22, ahead of testing the release candidate. These five things got in the way.
Morgan added F6 and F7 later the same day, and F8 to F18 after looking at the dev build again.

## Decisions

1. **F1 · A new project is always a Git repository, and can also get a private GitHub repository.**
   - Making a new, empty folder always runs `git init`. The "Start a Git repository" switch is gone. Adding an
     existing folder doesn't change it: a plain folder stays plain.
   - In its place is a switch, **off by default**: "Make a private repository on GitHub". Under it is the
     repository's name. It follows the project's name as the user types (spaces become `-`, and characters
     GitHub refuses are dropped), until the user edits the repository name themselves.
   - Mythra makes the repository with the user's own GitHub CLI (`gh`), private, and sets it as `origin`. When
     Mythra isn't signed in to GitHub, signing in is offered in its place (decision 7).
   - If GitHub refuses (the name is taken, or there's no network), the project is still made on disk. Mythra says
     plainly that the repository wasn't made and why. It never reports a repository that doesn't exist.
   - Fixed later on 2026-12-22 (the coordinator's decision): the first message in a new project failed, because a
     worktree needs a commit and `git init` makes none. A new project now gets an empty first commit, "Start
     <name>", under the user's own Git identity (or the GitHub account's, decision 7), and it's pushed to the
     GitHub repository when there is one. With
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
   - **Mode** is Light or Dark, **Light** by default since 2026-12-23 (Morgan; it was Dark: 0019, G12). "System" is gone. The
     window's own parts follow the app's mode, and the window opens in it with no flash of the other one.
   - **Contrast:** Windows' contrast themes don't repaint Mythra. Its own High contrast theme is the only one.
   - **Fonts** are named. "System monospace" is gone from the code fonts; Cascadia Mono stays the default.
   - **Dates, times, numbers and sorting** use US English everywhere ("2:40 PM", "Dec 14", "1,250"), whatever the
     computer's region. The time zone stays the computer's own, because that's where the user is.
   - A saved "System" becomes the default, and the other saved choices stay.
   - Display scaling (DPI) still applies: it's about the screen, not a preference.
7. **F7 · Sign in to GitHub in Mythra Code.** Added by Morgan later on 2026-12-22: "Users should be able to sign
   into GitHub through Mythra Code", and "click Sign in and it just opens the browser allowing me to sign into
   GitHub for Mythra Code". Morgan looked at a code to type in and at going through the GitHub CLI first, and
   chose this.
   - **Sign in to GitHub**, in Settings › GitHub and on the new-project screen, opens GitHub's page in the browser.
     It says "Mythra Code", because Mythra has an OAuth App of its own. The browser then comes back to Mythra.
   - The app's ID and secret are built into Mythra and never committed. A desktop app can't keep a secret from its
     own user, so the sign-in is also protected by PKCE, a random `state` and a listener only this computer reaches.
     A build without them has the button off and says so.
   - Mythra asks for `repo`, the smallest permission that can make a private repository.
   - The sign-in is kept in the system's keychain, renewed when it runs out, and deleted by **Sign out** (which also
     asks GitHub to end it) and by an uninstall that deletes the keys.
   - New repositories are made with this sign-in only; `gh` isn't used for them any more. Pull requests still use `gh`.
   - A project Mythra makes gets the account's name and GitHub no-reply address, in that repository only, when Git
     has no identity. Mythra never uses the account's real email address for this.

8. **F8 · Settings › Providers is redesigned to be scanned, not read.** Added by Morgan later on 2026-12-22: it
   "has what we need but it feels like a wall of text". Each provider shows its state at a glance (ready, needs
   sign-in, not installed), with the few things people change in reach. The rest (accounts, keys, billing,
   details) is a click away, not all on one page. Nothing it can do today is lost.
   - As built: one row per provider with its logo, name, a state word and who pays ("Ready · Claude Max ·
     Personal"), and the one button that fixes it (Add key, Sign in, Check again); Check all rechecks every one.
     Sign-in | API key stays on the row. Key, accounts, version, path and setup help open under the row, each row
     on its own. Spending limits and the dictation key are rows of the same kind. "Not installed" is quiet, not red.
9. **F9 · Automatic thread titles are on by default when a provider can make them.** The default model is the
   newest GPT Luna model when Codex is available, otherwise the newest Claude Haiku when Claude Code is. If both
   are, Luna. If neither is, titles stay off. A choice the user made themselves is never changed.
   - As built: the model is worked out for each title from what's ready, never stored, so it follows providers as
     they're set up or lost. Settings shows "Automatic · <model>". Titles keep each provider's own billing and
     spending limits, so a Claude thread's title can come from Codex on an API key; Settings says so when it does.
     An old stored "on, no provider" (the previous default) becomes Automatic; titles turned off stay off.
10. **F10 · More fonts, built in, and a third font setting for the conversation.** Interface, Code and the new
    Chat font (the messages between the user and the agents) all offer the same list. Every font on it ships
    inside Mythra, so it looks the same on a computer that doesn't have the font installed. Only fonts whose
    licences allow that are offered.
    - As built: 14 fonts under SIL OFL 1.1 (Figtree, Inter, Geist, Open Sans, Atkinson Hyperlegible Next, IBM Plex
      Sans, Source Serif 4, Literata, Cascadia Mono, Cascadia Code, JetBrains Mono, Fira Code, Geist Mono, IBM Plex
      Mono), 1.64 MB added. Interface defaults to Figtree, the closest match to Segoe UI Variable; Chat defaults
      to "Same as interface"; Code stays Cascadia Mono. Segoe UI, Bahnschrift and Consolas are gone, and a saved
      choice of one becomes the default.
    - Visuals follow too: diagrams, charts and HTML visuals get the Chat font (the Code font for code) embedded as
      `data:` fonts in their sandbox, whose rules are unchanged; system fonts an agent's page names are swapped
      for the chosen ones, open visuals redraw when the font changes, and shared pages (F17) carry the same
      fonts. Scripts no bundled font covers (Chinese, Japanese, Arabic and others) and emoji still use the
      computer's fonts.
11. **F11 · Settings › Agent Relay explains Agent Relay when it isn't installed.** A "What is Agent Relay?" button
    opens a window that shows the app and says what it does, how it works with Mythra Code, and why it's useful
    on its own. It links to [mythra.work](https://mythra.work) to download it.
12. **F12 · The Inbox stops listing keyboard shortcuts.** The shortcuts button at the top right already shows them.
    The Inbox keeps at most one quiet hint.
    - As built (F11, F12): without Agent Relay, Settings › Agent Relay is a short panel with a "What is Agent
      Relay?" button; the dialog shows two pictures from mythra.work, says what it does with and without Mythra,
      and links to mythra.work's Agent Relay downloads. With it installed, an "About Agent Relay" link opens the same
      dialog. The Inbox has no shortcut list and no hint: the Shortcuts button is on the page.

13. **F13 · The top favorite is the default model, and the picker shows only providers that are set up.** Added by
    Morgan later on 2026-12-22.
    - Favorites can be reordered by dragging (and from the keyboard), only within Favorites. The model at the top is
      the default for every new thread, and the picker marks it "Default". With no favorites, the default is as
      before. A project that sets its own default model keeps it for that project's threads.
    - Providers that aren't set up (OpenRouter and Cursor until the user adds them, or any provider that isn't ready)
      don't appear in the model picker. A favorite whose provider isn't set up is skipped for the default.
    - Every provider shows its real logo, OpenRouter's and Cursor's included.
    - As built, a new thread's model is: what's picked on the screen, else the project's own Threads model, else
      the first favorite whose provider is ready, else the first ready provider's default. Threads that agents
      launch keep their launcher's model. Favorites reorder by drag or Alt+↑/↓; a favorite whose provider isn't set
      up is hidden and keeps its place. A "+" at the foot of the rail opens Settings › Providers.

14. **F14 · Picking a reasoning effort keeps the model picker open, and the user can set a default effort.** Added
    by Morgan later on 2026-12-22. Clicking an effort level applies it and leaves the picker open; clicking outside
    it (or Esc) closes it. Right-clicking a level makes it the default for new threads, and the picker marks it.
    The app's default is **Medium**. A model without the default level uses its nearest one.
    - As built: the effort is what's picked, else the project's, else the user's default; a model without that
      level gets the nearest (the lower of two equally near). Right-click, Shift+F10 or the menu key sets it.

15. **F15 · The composer glides when a notice appears under it or goes away.** Added by Morgan later on 2026-12-22,
    after the voice button's "needs an API key" notice moved the composer up instantly and back down when closed. Any
    notice that changes where the composer sits glides it there, with the same curve as the first send (F5), and
    plays the same whatever the motion setting says.
    - As built: one shared mechanism (`frame/composerGlide.ts`) on the first send's curve, over 360 ms since the
      distance is short. Voice notices, reconnecting, send errors, queued notes, image problems, draft and provider
      notes, the disk note and attached images all glide; the conversation keeps its last line in view unless the
      user has scrolled up. Notices fade in after a short wait and fade out quickly.
    - Request cards (approvals, permissions, questions, "Waiting for you") use the same glide: the conversation
      moves up as a card arrives and back as it's answered, the card fades in after the move and fades where it
      stood when it leaves, and nothing plays when a thread opens with a card already up. Buttons work from the
      first frame; the keyboard keeps its 500 ms guard against answering a card not yet seen.

16. **F16 · The right-click menu is Mythra's, not the browser's.** Added by Morgan later on 2026-12-22. Back,
    Refresh, Save as, Print, Inspect and Share are gone from it. What's useful stays: Cut, Copy, Paste, Select all,
    and spelling suggestions in text fields. Developer builds still open the inspector from the keyboard.
    - As built: WebView2's own menu, filtered to a list of what stays (PLATFORM-045), so anything a later WebView2
      adds stays out. A misspelled word gets suggestions, Add to dictionary, Cut, Copy and Paste; a text field
      Cut, Copy, Paste and Select all; selected text Copy; an outside link Copy link; an image Copy image; anything
      else no menu. Spell check is on in prose fields (composer, notes, answers, commit messages, briefings,
      instruction files, titles) and off in code-like ones (commands, paths, keys, search, terminal), always in
      US English whatever Windows' language is; Add to dictionary uses the Windows dictionary. Browser keys
      (reload, print, save page, view source, back and forward, devtools) are off in every build; F12 and
      Ctrl+Shift+I open the inspector in developer builds only. Find on page (Ctrl+F) stays. The Mac needs its own
      pass.
    - Changed by Morgan, 2026-12-23: Copy image is gone too, so images and canvases have no menu. An image from an
      agent has a Copy button.
17. **F17 · Share a thread as a web page.** Added by Morgan later on 2026-12-22. A Share button saves the thread as
    one self-contained HTML file that looks like the thread in the app (fonts, colours, code, images), so it can be
    sent to anyone and opened in any browser, with nothing to install and nothing uploaded.
    - As built: Share is on the thread toolbar, in the "…" menu and in the command palette. A dialog shows the
      title, message count and size, with Include work details and Hide your home folder (both on) and Light or
      Dark; Save opens the system Save dialog in Downloads, then offers Open and Show in folder. The page is drawn
      from the app's own timeline rows, styles and fonts, so it matches the app; folds still open without
      scripts, charts become pictures, HTML visuals become script-free snapshots. Controls, open requests and the
      live line are left out, command output keeps its last 32 KB, and anything that looks like a key, token or
      password becomes ‹removed› (the dialog says how many). Typical size 25–60 KB, about 350 KB with code.

18. **F18 · Feedback on a passage of an agent's answer, and copy and paste that always work.** Added by Morgan
    later on 2026-12-22; Feedback is a 1.x feature brought back with a new design. Selecting text in an agent's
    output shows a small Feedback button. It attaches that passage to the next message as a chip in the composer,
    and the agent receives it as quoted context. Several passages can be attached, removed or looked at before
    sending. Text anywhere in the conversation can be selected and copied, and pasting into the composer works.
    - As built: the Feedback button (Ctrl+Shift+F) sits just past the selection, never on it; it adds a quote card
      above the composer, which shows the full passage on hover, scrolls to it on click and is removed with ×.
      Cards are kept with the thread's draft, a passage added twice glows instead of doubling, and sent cards
      show above the user's message. A selection that strays out of an agent's reply is trimmed to it; one that
      spans two replies offers no button; passages need a message or image to send; up to 20 of 8,000
      characters. Passages travel as `TurnInput.feedback` and every provider gets them as Markdown quotes ahead
      of the user's text (`provider-kit` `messageText`). Copy and paste fixes: work-log rows and output links are
      selectable, pasting from Word or Excel gives text, code-block copies leave out the header, blank output
      lines copy clean, and a long selection survives scrolling.
      Shared pages (F17) show each passage whole as a fold that opens without scripts, redacted like the rest.
      A card names its reply's model even when that reply is far back: snapshots and `thread.items` carry the
      turns of the items they return, and a card can ask for its one item (`thread.items` `itemIds`), which
      also gives older turns back their time, ending note and Undo.

## What it rules out

- Committing the OAuth App's secret, using another app's ID, or writing a GitHub sign-in into Git's config.
- Reading an OS preference in the UI, or formatting by the computer's locale. A test fails if one comes back.

- Running `git init` in an existing folder without being asked.
- Making a public GitHub repository from this screen. The switch only ever makes a private one.
