# Screens

What each screen holds, in order, and what to get right. The prototype shows each one live: open
`../round3.1/index.html` and use the route in brackets (README there lists the flags). Shots are in
[`../round3.1/shots/`](../round3.1/shots/) and, for screens 3.1 didn't change, `../round3/shots/`.

## First run

Everyone meets this once, before anything else, new here or upgrading (decisions/0019, G12; `apps/web/src/onboarding/`). It covers the window
in one plane: the mark and the steps along the top, one centred step, and a bar at the foot with **Back** at
its start and the way on at its end, always in the same place. Each step has one heading, a line or two
and one thing to do.

1. **Welcome.** The [welcome scene](#welcome-scene) over the whole window. It waits as still water that the cursor stirs, with
   "Click anywhere to start" in its middle: a click anywhere, Enter or Space hits the water at once with the sound of a recorded drop (silent under reduced motion). When it settles, the words appear in the clear
   strip under the mark: "Welcome to Mythra Code", what it does in one line, **Get started** (key) and **Look around
   first**. Once started and until then there is nothing to press and no key does anything: the scene can't be skipped (Esc, Enter and the ×
   of a setup opened again work once it has settled). It plays only while the window is in front. Coming back with **Back**, or
   with **Finish setting up** in the same window, opens on the settled scene. Someone who used Mythra before reads "Welcome to the
   new Mythra Code" and that it's been rebuilt; the scene is the same.
2. **Agents.** The provider rows of Settings › Providers. The heading says how things stand: "Claude Code and
   Codex are ready", or "Connect your first agent". With none ready, **How to set one up** opens the guide's page,
   coming back to the window checks again, and **Continue** waits. This is the only step without a skip; **Finish later** still leaves.
3. **GitHub.** What signing in gives (a folder, and its private repository) over the sign-in of Settings › GitHub.
   Not there when the build has no sign-in.
4. **Project.** Add project's folder form. Once there is a project, the step lists what was added. The rest of the
   project's setup waits in its settings. Someone with projects already reads "You already have 2 projects" and goes on
   with **Continue**; someone back without any is told that 1.x projects don't come along.
5. **Look.** Light (a new install starts in it) or dark, as pictures, the accent, and the default model (the first favorite).
   Under their box, as a note and not a setting, one sentence says what is sent once a day and what never is, ending in
   **What's shared**, which opens the box of Settings › Privacy under it (decisions/0023, 0024).
6. **Tour.** "How it works": six names, the current one with its two or three lines and its keys, beside a picture
   made of the app's own parts: start a thread, decide what it may do, sub-agents, Feedback, Keep and Land, the
   Inbox. The pictures show the user's own models. Under 980 px the words go over the picture, one stop at a time.

**Already done** shows as done: a ready agent, a GitHub sign-in and a project each tick their step along the top before
it comes up, and the step itself only asks to **Continue**.

The last button is **Start your first thread** (**Start working** for someone who's back), which opens New thread on the project just added, ready to type in
([motion.md](motion.md#the-first-run) has the way there).

- **Who sees it.** Everyone, once: the engine starts it on the first start that has it, for a new data folder and for one
  from before it, and keeps the step (`settings.onboarding`). A restart opens on the same step until it's left or finished.
- **Nothing of the app shows before it.** Until the engine says whether there is a setup, a window that never saw one left or
  finished draws only the app's background, also when the first connection fails: the engine banner lies over it.
- **Who is back** (`returning`): a data folder from before the setup, or a new one on a computer with 1.x's database.
  The engine only looks whether that file exists.
- **Leaving.** Esc, **Finish later** or **Look around first**. **Finish setting up** then waits in the sidebar's foot,
  on the welcome of New thread and in Ctrl+K, and goes on from that step. The × on the sidebar row ends it.
- **Finished is for good**, in every window.
- **Again.** Settings › General › Help has **Take the tour** and **Open setup**; "Take the tour" is in Ctrl+K. Going
  through it again saves no progress and closes with ×.

## Welcome scene

[`#/dev/welcome-scene` in `pnpm dev:ui`, development builds only; `?bare` hides its controls]

`<WelcomeScene onSettled={…} />` from `apps/web/src/brand/welcome-scene` fills its container: onboarding's first
step gives it the whole window. Its one text and control is the prompt it waits with; the host puts its own over it later.

- **The prompt:** "Click anywhere to start", `--fs-display`, medium, `--text-2`, in the middle, light and dark alike. Nothing
  round it: no button shape, no icon, no hint about keys. The water draws it, so waves bend it; the page keeps the same words, unseen,
  on a button the size of the window. `onStart` is called when the user has started it.
- **Where to put words:** it ends with the mark 54% of the height, a little above the middle, so the bottom quarter is
  clear. Show them from `onSettled`, which is called once: at the end, or at once when the scene can't
  play. Once started the scene takes no clicks or keys, and nothing skips it.
- **Its edges are the window's own canvas** (`--bg-content`, whatever the theme), with a pool of warm light in the
  middle, so it has no frame. Light and dark can change while it plays.
- What happens when: [motion.md](motion.md#the-welcome-scene).

## New thread

[`#/new`; shot `k-new-thread-1920`; no projects: `m-empty-1280`]

Centred in the main area, nothing else on screen:

1. **The animated Mythra mark** (`--mark-new`: 88, 120 or 152 px by window size). It is the legacy
   mark, already ported to `apps/web/src/brand/AnimatedMythraLogo.tsx` (from `legacy/brand/`, the only
   1.x asset that carries over). It assembles once (1.3 s, the only long animation, never blocking
   typing), idles only while on screen and the window is visible, tilts toward the pointer, and comes
   apart on hover or click. Its gradients are the brand's own (`--mark-*`, wired to the component's
   `--mythra-mark-*` names in `tokens.css`) whatever the accent. **M2.7:** size it from `--mark-new`
   instead of its own 168/96 px, and make it still under `data-motion="reduced"` (today it only reads the
   OS setting).
2. **"What should we build?"** in `--fs-display` semibold, `--font-display`, tight tracking.
3. **The composer** (below) with an 88 px minimum field and the placeholder "Describe a task, or ask
   about the code".
4. **The context row** under it: the project chip, where it works ("New worktree"; "Project
   folder" for a plain folder, and with "no commits yet" in `--text-3` for a repository without a commit),
   for a worktree the **branch chip** (the branch icon and its name; its menu, headed "Start from", lists local branches,
   the latest first, and says which one is checked out),
   and on the right, in `--text-3` `--fs-meta`, what the agent will read ("Reads AGENTS.md and 2 skills
   · Claude Max", tooltip "Instructions and skills this thread starts with").
   Between the composer and that row go the notes, one quiet line each in `--text-3`, and none stops a send (H3):
   - **Uncommitted changes**, when the chosen branch is the one checked out: "The agent won't see your 3
     uncommitted changes. It starts from the last commit on main." (the files in a tooltip), with **Commit them first**
     and **Start anyway** (ghost). Commit turns the line into one field, already filled in, with "Commit to main" and
     Cancel; then the line says what was committed, and what wasn't. Start anyway sends what's typed, or, with
     nothing typed, drops the line and focuses the box.
   - **No Git yet**, for a project added before every project was a repository, or one without a commit: what Git
     gives, with **Set up Git** (or **Make the first commit**) and **Not now**, which is for good. The project's
     General settings keep the offer.
5. **A chat** (M3.27) has no chip and no row under the composer (decisions/0025). The heading is "What should
   we talk about?" and the placeholder "Ask a question, or think something through".

**Chat or project is chosen at New thread** (decisions/0017), never on this screen. Every New thread button
(the sidebar's row, the toolbar's while the sidebar is hidden, the Inbox's when it's calm) opens a menu:
**Chat** ("no project"), the projects in the sidebar's order, then **Add project…**. Ctrl+N and the palette's
New thread skip the menu and open the last choice; the palette also has New chat and every project. The
project chip changes projects and doesn't offer Chat. An engine without the `chats` capability has no menu:
the button opens the last project.

**What a new thread starts with** (decisions/0017, F13 and F14), here, in a chat and in a plan's send bar:

- **Model:** the project's own default (its Threads role), else the first favorite whose provider is set up and
  still lists it, else the first ready provider's default model. Claude Code's is the newest Opus it can run
  (decisions/0019, G5), so someone who never chose moves on with each new one. Whatever is chosen on the screen wins, and
  stays when the defaults change.
- **Effort:** the project's, else the user's default (Medium until they set one). A model without that level
  gets the nearest one it has, the lower of two as near; a model without levels uses its own default.
- **Access:** the project's own level (Permissions on its Agents page), else the user's default mode for the
  provider, else Ask first; a provider without that level gets the widest one below it. A level above Ask first
  that only the repository's file asks for doesn't count (decisions/0018): Permissions says "This repository's
  settings ask for Full access" with an **Allow Full access** button.
- A thread an agent launches keeps its launcher's model unless the agent names another, and starts on the
  user's default effort unless the agent asks for one.

In a chat, the toolbar's Run control and terminal button give way to a quiet **Chat** note (chat icon,
`--text-3`, tooltip "Chats have no project, so Run, the terminal, checks and worktrees aren't here. Add
a project to use them."); the palette's Run, terminal and drawer actions are disabled with a short
reason ("Chats have no Run or terminal"), and F5 and Ctrl+J do nothing.

Sending: once the engine has made the thread, the composer glides from the middle to the bottom while the
mark and the heading lift away ([motion.md](motion.md#moments-inside-a-thread)), and the thread appears at
the top of its project (or of Chats) in the sidebar. If the send fails, nothing moves. With no projects: the mark, "Welcome to Mythra
Code", one sentence, **Add project** (key, lg), Clone a repository and **Start a chat**. While the
[first-run setup](#first-run) was left for later, **Finish setting up** leads them as the key button.

## Add project: the folder

[`?setup=new`; M3.16, decisions/0017]

Three cards: **A folder you have** (a folder without Git is made a repository with a first commit; the
hint under the field says so) , **A new folder** (Create in, Folder name) and
**Clone a repository** (below). When setting up Git left files out, didn't work, or
the folder is inside a bigger repository, the next page is the Folder step, which says so at the top and names every file
left out; otherwise a toast says it. A new folder is always a Git repository, with an empty first commit, so nothing asks about it. Under its name:

- **Make a private repository on GitHub**, a switch, off by default. On, it shows **Repository name**, which
  follows the folder's name (spaces become `-`, accents come off, what GitHub refuses is dropped) until the
  user types in it. A name GitHub refuses says why under the field, and Add project waits.
- **When Mythra isn't signed in to GitHub**, **Sign in to GitHub** stands in the switch's place, and works as in
  Settings › GitHub. The switch comes when it's done, still off.
- **When Git has no name and email**, a quiet line under the row says so: signed out, that the project can't get
  its first commit and signing in to GitHub fixes that; signed in, that its commits use the GitHub name and
  no-reply address.
- **When the repository isn't made**, the project still is. The next page is its Folder step, with "Your
  project is ready, but the GitHub repository wasn't made" and the reason at the top. When GitHub never
  answered, it says the repository may or may not exist. When it was made but the first commit isn't on it, it
  says "Your project is ready, but its GitHub repository isn't set up yet" and what to run. When all of it
  worked, a toast says so and setup goes on.

**Clone a repository** has **Repository** (`owner/name` or an address), the signed-in account's repositories under it
as a list that narrows while you type, **Clone into** and **Folder name**, which follows the repository's. Signed out, a
row with **Sign in to GitHub** is in the list's place, and any address still works. While it runs, one panel with a
bar takes the fields' place: what Git is doing, how far, and **Cancel**. A clone that failed brings the fields back as
they were, with the reason above them.

## Running thread

[`#/thread/queue`; shots `a-`, `b-`, `i-asking-`, `l-landed-`]

Nothing above the conversation but the toolbar (rule 18). The timeline, top to bottom:

1. **Your message**: a bubble on the right (`--bg-bubble`, `--r-lg`, 8 × 16 px, `--fs-body`, at most
   86% or 600 px).
2. **What you set with it**, hung under the bubble like a footnote, right-aligned, `--fs-meta`: "Done
   when" then one line per criterion ([below](#done-when)); "Follow-up" then its title (a link) and
   when it starts. Labels in `--text-3`.
3. **The condensed run** (below), then the reply in `--fs-body` / `--lh-body`, `--text-prose`.
   Files it names are links in `--link`, code keeping its fill: hover or focus shows the full path, a
   click shows the file in File Explorer or Finder (protocol.md §5.5d).
   **Emphasis** is the agent's: bold and italics, `<u>` (a grey line in the text's own colour, so it never
   reads as a link) and `<mark>` (`--highlight` under `--text-1`). Other HTML shows as typed. While a reply
   streams, a mark is drawn as soon as it opens.
   **Web addresses** are links too, in a reply, in your own message and in the Receipt: written as a
   link, or bare (`https://…`, `localhost:3000`, `127.0.0.1:5173`; also as code on its own, but never
   inside a code block). Only `http` and `https`. A click opens your browser without asking; the app
   never goes there itself. Where the words differ from the address, hover or focus shows the
   address, and where they name another site, a small dialog shows the address and asks first.
4. **The agents' line**, where the agent started sub-agents: "3 agents working · 1 waiting" ([below](#agents-at-work)).
5. **The request card**, only ever for the thread's own agent (decision 0006): `--accent-soft`, hairline
   `--accent-line`, `--r-lg`, 16 px padding. Head: the dot, "**Opus** wants to run a command", "just
   now". Then why (`--fs-row`, `--text-2`), the exact command in a command well with its folder (and
   nowhere else on the card: the title a provider gives a command repeats it, so it isn't shown), and the
   answers: **Allow once** (key, lg, Ctrl+Enter), Allow for this thread, Deny (Ctrl+Backspace; "Deny and
   stop" when that's what it does), under the same names in the Inbox, in Ctrl+K and in the record, and
   Details ⌄ on the right (who asked, where it runs, what "for this thread" covers, the link that adds
   it to the project's allowed commands). It draws above the timeline so content slides under it.
   **A question** shows one at a time, with its short header and "1 of 3" above it. The options are rows
   (`--bg-raised`, hairline, `--r-sm`), each with the number that picks it, its label and a line about
   it; a picked one has the key colour's edge and a check. Under them "Something else…" takes any other
   answer, and typing there lets go of a single pick. Then **Next** or **Send answers** (key, lg), Back
   and **Skip** (ghost), which tells the agent to go on with its best guess. What's picked and typed
   stays while you look at another thread. The record keeps each question with what you said.
6. **The held card**, when a message waits for your word after a restart. It looks and stands like the
   request card, because the thread can't go on without an answer: the title says what happened, one line
   under it what that means, then the choices (lg). Nothing is sent before a press.
   - "Mythra restarted before the agent got this message", when it was never sent: **Send it now** (key),
     Don't send (ghost).
   - "Mythra can't tell whether the agent got this message": Send it again, It arrived, carry on (both
     default), Don't send (ghost). None of them is the key button and no shortcut presses one: sending a
     message that did arrive repeats the work.
7. **Records** of what happened ("Allowed once: `pnpm test` · 10:47"), one line each; **checks** with
   their glyphs; the **landing card** (`--bg-raised`, `--shadow-1`: "Ready to review", the facts, **Review
   changes** key and Show diff).
8. **The live line** while it works: spinner, what it's doing ("Waiting on 6 agents"), elapsed time from
   the engine's timestamp, `--text-3`. Needs you: `--accent-text`.

The column is `--measure` wide, starts 32 px under the toolbar, and its top 16 px fade. Then the composer.

**Toolbar here:** sidebar toggle · project / **title ⌄** (opens About this thread) · checkout chip · Run
control · terminal · **Share** (icon, tooltip) · ⋯ (Rename, Fork, Copy link, Share…, Archive) · | · Agents.
Share is also in the command palette ("Share this thread…"); a sub-agent's toolbar doesn't have it.

**The Run control** is one split button, the only Run control anywhere (rule 2):

| State | Main part | Second part | ⌄ menu |
| --- | --- | --- | --- |
| Idle | ▶ Run: starts the project's default command (F5) | | every command by name, Show output, Edit commands |
| Nothing saved | ▶ Run: opens Set up Run | | Show output, Set up Run |
| Starting | ◌ Starting 0:02: shows or hides the output | ■ Stop | |
| Running | ● Running 4:13 (`--live` dot): shows or hides the output | Open (once it serves a page), ■ Stop (Shift+F5) | Restart *name* (F5), the other commands (picking one switches to it), … |
| Exited | ● Exited code 1: shows the output | ↻ Run again | |
| Engine away | ▶ Run, disabled, "Waiting for the engine" | | |

**Set up Run / Run commands** is one 640 px dialog: the commands in rows (name, the command in mono, Edit, ⋯ with
Make default and Remove), then "Found in this project" with Add on each, then Add a command. With nothing
saved it also has "Ask the agent to set it up". Checks & Run in the project's settings holds the same list.

Starting a run opens the drawer on Run if it's closed. A sub-agent's toolbar has no Run control.

### Selecting and copying

All text in the conversation can be selected with the mouse and copied: messages, code, the work log's
rows and output, records. A row that unfolds on a press still does; the click that ends a drag over it
doesn't count. Rows between the two ends of a selection stay on the page while it's there, so scrolling
away loses none of it. No key handler takes Ctrl+C or Ctrl+V. Pasting puts text in as plain text; a
picture attaches, but when the clipboard has both (Word, Excel) the text is what's meant. A visual's
text can be selected in its full-size view's source.

### Feedback on a passage

[decisions/0017, 18]

- **The button.** Text selected inside an agent's reply brings a small **Feedback** button (quote glyph,
  `--bg-overlay`, `--shadow-2`) once the pointer is let go: 6 px under the selection's end, or over its
  start when it was dragged upward; the other side when there's no room, and the margin beside the text
  when it's taller than the view. It never covers the selection and it follows it as the thread scrolls. Tooltip:
  "Quote it in your next message", Ctrl+Shift+F.
- **What counts.** Only what an agent wrote as its reply. A selection that strays into your own message
  or the work log is cut to the reply; one over two replies offers nothing, since it isn't one passage.
- **Pressing it** puts a [passage card](primitives.md#passage-cards) in the composer over the field, lets the
  selection go and puts the cursor in the field. The same passage isn't added twice: the card that's
  there glows once. Up to 20 passages of 8,000 characters. They're part of the thread's draft. Passages
  alone can't be sent ("Say what you think of it first").
- **Pressing a card** scrolls to the passage and lights it once (`--selection`, motion.md › Back).
- **Sent**, the same cards stand over your message. The agent reads the passages as quotes ahead of your words
  (protocol.md §5.5c). Shown only when the engine reports `feedback`.

## The condensed run and its work log

[`#/thread/queue?log=1`]

Each agent turn condenses to one line above its reply: **› Worked for 2m 40s · read 9 files, 2 edits,
2 commands** (`--fs-ui`, `--text-3`, a 12 px chevron; while running, only the work so far, "Read 3
files, 1 edit", since the live line carries the state and the time). Hover:
`--fill-hover`. Click or Enter unfolds the **work log** under it: a 1 px `--line-2` guide on the left,
16 px indent, one 26 px row per step: 14 px icon (`--text-3`) · verb (`--text-3`: Read, Edited, Ran,
Searched) · the file or command (code at 12 px, `--text-1`, cut with tooltip) · meta on the right
(`+12 −3`, `exit 0`, `1.2 s`). The chevron turns (snap); rows fade in, what follows moves down (FLIP).
Each view remembers its own open logs. Command output opens inline under its row as a log block.

## Done when

[`../round3.2/`, `#/thread/queue?pins=1`; shot `u-done-when-1280`; M4.1, M4.2]

What must be true before the task is done. **The lines are the one place to act on it**, under the
message, the reply or the run whose Work log they were pinned from; the ones pinned from nowhere, or in
another attempt, hang under the thread's first message.

- **A line:** glyph · what it says (a command as code, then "passes") · how it was shown, in `--text-3`
  ("passed 10:44 · 4.1 s", "failed 10:44 · exit 1", "signed off 10:44", "not run yet") · its actions.
  The words wrap; the actions stand in one column on the right, there while the block is hovered or has
  focus (always on the Receipt and on touch).
- **Actions:** Re-run, Sign off (what no command proves), Accept… (a failure), Approve again (its script
  changed). Under ⋯: Edit…, History…, Take back your sign-off or Stop accepting this failure, Remove
  (the toast offers "Add it back"). A + on a block's last line adds one there. While the thread's agent
  works they wait, and their tooltip says so.
- **What no longer counts** goes back to the ring and says what it was and why: "passed 10:44, before the
  files changed", "signed off 10:44, before you edited this". Quieter, never a warning colour. While
  Mythra reads the files again, the last mark stays as a ghost (`--ghost`).
- **An accepted failure** keeps a grey ⊗ and its reason: "failed · accepted 10:50: it fails on main too".
  It never gets the tick, and "1 of 3 met" leaves it out.
- **Pinning:** the pin, **Add to Done when**, beside your message (left of the bubble, with Undo), beside
  the paragraph under the pointer (a reply; in the right gutter), or beside a command in the Work log.
  It takes what you selected there, else that paragraph or a short message, to the dialog: Statement,
  Command or Manual check, the text, and in one sentence what will prove it. A command offers the
  project's own checks. Nothing is pinned before Add.
- **History…** lists what it said, newest first, and under each what was found while it said that; what
  no longer counts is a ghost with its reason.

## A sub-agent's thread, with Back

[`#/agent/tests`; shot `c-subagent-`; clip `02-agent-and-back`]

Clicking an agent (a panel row, the palette) **pushes** its thread into the main window
over its parent:

- **Toolbar:** sidebar toggle · **← <thread title>**: a bordered pill named after where it goes (96–300
  px, truncates last; carries the accent dot if that thread needs you; tooltip shows Esc) · the agent's
  title ⌄ (opens **About this agent**: started by, model and billing, where it works, its access) ·
  checkout chip · terminal · ⋯ (Stop this agent, Copy link). No Run control, no Share.
- **Sidebar:** the agent nests under its thread (the one filled row). **Agents panel:** its row is
  selected.
- **Conversation:** "Opus started this agent for <thread> · 10:43"; the brief as a bubble labelled "✳
  Opus" (Opus is the one asking here, not you); its work log and what it says; what Opus allowed or
  denied for it, where it happened; the live line ("Running pnpm vitest run · 3m 08s" or "Waiting for
  Opus").
- **Composer:** "Queue a message for this agent", its model chip, access "Same as Opus" (or Read only,
  never more). Stop (Ctrl+.) stops this agent only.

**Back** (the pill, Esc, Alt+←) pops to the parent at the scroll position you left; the row you came from
glows once and takes focus. Esc with a draft in the field first leaves the field, keeping the draft.
The pill always goes to the agent's own thread; Alt+← retraces history (they differ only when you came
from elsewhere). Sub-agents are one level deep: an agent never shows its own agents.

## Agents at work

[decisions/0022, I7; `pnpm dev:ui --agents`; `apps/web/src/timeline/AgentsRecord.tsx`]

The sub-agents a turn started are one quiet line in the conversation, 28 px high like the other records
(`--fs-ui`, `--text-2`, no surface, never the accent). It stands where the agent started the first of them and stays
there; nothing lies over the conversation or the composer. The detail is the Agents panel's.

- **It counts them:** state glyph, "3 agents working · 1 waiting", then ›. While some still work the finished ones come
  after ("2 agents working · 5 finished"); then "4 agents finished", with "1 failed" or "1 stopped" if any did. One a
  limit holds back (decisions/0022, I6) counts as waiting, here and in the panel's header, as its row says it waits.
- **The glyph is the live sign:** the turning arc while any works, the clock while all wait, then a tick (⊗ if one
  failed, ■ if all were stopped). Reduced motion: the arc pulses instead.
- **A click, or Enter, opens the Agents panel on them:** it shows if it was hidden, focus goes to the first of them, and
  their rows glow once. Finished ones are unfolded, also from a turn long ago, until the panel is hidden or you go to
  another thread. Pressed with the panel open, it never closes it.
- **Who answered their requests** stands after it in `--text-3`, once there were any: "Opus 5.5 answered 5 requests,
  1 denied ›". It unfolds to one line per request (rule 17, decisions/0006).
- **What the agents send back** is one more record, `--text-3`, once per turn and where the first came: "Agent updates
  went to Opus 5.6 · 7 times", with the time of the latest. It counts the times, for one update can bring several
  results, or a request. An update that starts a turn has its line there, as the reason the agent goes on.
- **The live line** isn't drawn under these two when it would only say "Waiting on 6 agents".
- **In a shared page** there's no panel, so the line unfolds to the agents: glyph, name, model, time or state.
- Every state is the engine's.

## The Agents panel

[`#/thread/queue?agents=1`; shots `a-`, `b-agents-hidden-`, `h-finished-`, `m-empty-`; clips `01`, `04`]

One purpose, one label: **the sub-agents of the thread you're in**, and nothing else. For watching and
jumping; never for approving, and never the accent. In a sub-agent's thread it lists its parent thread's,
so you can go from one to the next. Agents at work in other threads show as those threads' spinners in the
sidebar, and Ctrl+K finds them by name.

- **Header:** "Agents" (`--fs-row` semibold) and, only when something is at work, the totals in
  `--text-3` ("7 working · 1 waiting · 2 queued").
- **Agent rows** (two lines, see [primitives.md › List rows](primitives.md#list-rows-row-arow)). Coarse
  ages ("3m") so ten rows don't tick every second. Short state words that always fit ("Waiting for
  Opus", "Queued"; "Waits for a slot in this thread", in place of the model); only an activity is cut, and its tooltip shows it all. The newest is on top: it comes in
  from above and pushes the others down one place ([motion.md](motion.md#moments-inside-a-thread)).
- **One the provider ran itself** (Mythra turns these off, but a few can't be) has a row too, "Run by Claude
  Code itself" in place of the model. It has no thread, so it isn't a button. In the conversation it's one
  line: "/list-routes, a sub-agent Claude Code ran itself, not through Mythra".
- **Finished agents** fold into one 28 px line, "› 5 done · 1 stopped", names aligned with the
  active names; unfolded, one line each with the time it took. When all have finished the line stays until
  the thread lands. [The conversation's line](#agents-at-work) brings back those of an earlier turn.
- **Empty:** "No agents are working. When this thread starts sub-agents, each one shows up here while it
  works. Click one to open its thread." in `--text-3`, top-aligned. With no thread open: "No thread is open.
  Open a thread to see its sub-agents at work."
- **Show and hide:** the **Agents** button at the end of the toolbar on every page (pressed while open;
  a neutral count pill of this thread's agents working, waiting or queued; its name says "Agents: 10 at work"),
  Ctrl+Shift+A, or the palette's "Show agents". Remembered across threads and restarts; hidden on first
  run.
- ↑/↓ (or J/K) move between rows once focus is in the panel; Enter opens; the panel is one Tab stop. A
  labelled `aside`.

## The Run and Terminal drawer

[`#/thread/queue?drawer=run`, `?drawer=term&terms=2`; shots `d-run-`, `e-terminal-`; clip `03`]

Under the conversation, only when asked, as wide as the conversation (layout.md). Tabs that say what
they are:

| Tab | Shows | Opened by |
| --- | --- | --- |
| **● Run** Dev server | the command's output, under a card when it failed (why, Ask the agent to fix it, Run again) or needs trust (Trust and run); the glyph is the run's state | the Run control's main part, F5, Ctrl+J |
| **>_ Terminal** PowerShell | a shell in this thread's checkout; with two: "Terminal 2 · Git Bash", each with × | the toolbar's terminal button, Ctrl+`, + |

Header: tabs · + (pick a shell) · Clear (on Run) · Hide ⌄ (Ctrl+J). The output is a virtualized mono
log with clickable links and ANSI colours. Each thread remembers whether its drawer is open and on which
tab; the height is global. A sub-agent's drawer has only its terminal, and says where it runs if the
agent has its own worktree. Idle Run tab: "Nothing is running in this checkout" with F5.

## Receipt

[`#/receipt`; round 3 shots]

The evidence for a task's attempts, side by side, at `--receipt-max`:

- Page head: "Receipt", and Open thread. **One attempt:** the outcome line (labels in `--text-3`), then Done when,
  Checks, Reproduction, Risks, Agent says, Findings and Changes. **Several (M4.5):** the matrix first, then the
  outcome of the chosen one with its letter, Agent says, Findings and Changes, and the evidence's own sections
  after them, since the matrix already says how they stand.
- **Done when:** "2 of 5 met", Add, and the [same lines](#done-when) as they stand on the files now, their
  actions always there.
- **Stale** (M4.2): under the head, "The files changed after this Receipt. Its risks and changes are from
  before that." A check's result from before is a ghost with its reason, and counts as "out of date".
  Re-run, on the Checks head, runs them on the files as they are now; the newer result takes the old
  one's place. A reproduction (M4.4) ran on the Receipt's own files, so it stops counting too: "Not proven
  now: it ran here before the files changed. The next Receipt runs it again." Keep still commits what the
  Receipt shows, once you press "Keep it anyway".
- **The matrix**, in one bordered well (`--r-lg`, hairline): sticky row labels (each done criterion, the
  reproduction checks, the other checks, Risks, Findings once there are any, Changes); a column for the starting
  files when something ran there; one column per attempt with its letter tile, provider and model, its state,
  what it took ("4m 21s in 3 runs · $0.14") and, if it was told more than the request they all got, "1 extra
  instruction" (M4.9); the chosen column tinted `--fill-selected`. Cells carry glyphs and
  short facts; a running cell shows a spinner; a stale attempt is ghosted (`--ghost`) with its reason and Re-run;
  a flag beside a pass marks a risk. Three attempts fit at 1280; with more, the columns scroll under the names.
- Click an attempt's header to choose it; below: what it says and its diff.
- **Extra instructions** (M4.9), a fold right under the outcome line: "› Got 1 extra instruction from you". Open, it
  has when you sent each and your words, as a quote. An attempt that got none has no such line.
- **Agent says** is the report it filed. With none, a small line says so, "It didn't file a report, so this is its
  last message, in its own words.", and the message follows as a quote (M4.9): its first ten lines, faded out at the
  end, then **Show all**.
- **Second opinion** (M4.7), between what the agent says and the findings. **Ask for one…** on its head (then
  **Ask again…**) opens "Get a second opinion", 640 px: Reviewer (model and account), Who pays (on a key, in
  bold: "An API key pays for this review"; on a plan, its meters, and no start at its limit), What it gets and
  what holds it to reading, then Cancel and **Start review** (key).
  - Each review is a well of its own, newest first. Its line is a check's line: glyph, logo and model, how it
    stands ("Reading the changes", "1 blocker, 2 to fix, 1 note", "Found nothing to fix", "Didn't finish",
    "Cancelled"), time and cost, and one action: Cancel, or Show and Hide. A finished one has the plain check,
    never a passed check's green ring: it's an agent that finished, not a check that passed.
  - Under that is what it says as a whole. What it found is in Findings, marked "Second opinion" there, and the
    counts on its line are the ones still open.
  - An answer that couldn't be read is there too, as it came, in a sunken well.
  - The newest that wasn't cancelled is open; the others fold to their line. One about files that changed since
    is a ghost that says "About earlier changes".
  - The button that starts a review goes while it runs, and so does Cancel once it's pressed: the review's
    row takes the focus.
- **Changes:** the files, each opening its diff under it; the first text file is open. **Compare with** `A` `C`, on
  the section's head, puts another attempt's diff beside each, in the matrix's order, under "Attempt A" and
  "Attempt B".
- **A finding on lines (M4.5).** The line numbers are the way in: a small key-coloured + shows over the one under
  the pointer, and pressing it, or dragging over several, opens the form under the last picked line: "On lines 6–8
  of src/tax.js", a field, **Blocker · Should fix · Note**, Cancel and **Add finding** (Ctrl+Enter). An open finding
  is a strip on `--bg-content` right under its last line, whose numbers carry a 2 px mark: its weight in words (only
  Blocker in `--negative`), the lines, Resolve, the text. A half-written one survives switching attempts and a run
  that ends meanwhile: "There's a newer Receipt. These are still the changes you're writing about."
- **Findings** lists them all, worst first: the file and lines, the text, **Show** (scrolls to it and glows) and
  Resolve. An outdated one says "Outdated: this was about src/total.js, line 3, before it changed", with those
  lines as a quote. A second opinion's can be on no line: it says "Not on a line of the changes", and its text
  starts with the place it's about. Resolved ones rest behind "2 resolved", each with Reopen.
- **Request changes** opens a dialog (640 px): who it goes to, the whole message in a field you can edit, and one
  line under it: "From 2 findings and 1 failing check. It's sent right away." While the agent works that says it
  waits for the run to end, and the button is "Queue for attempt B" instead of **Send to attempt B**. With nothing
  open and nothing failing it says how to write a finding.
- **The action bar:** **Keep A** (key), Request changes, Mark reviewed, Try another approach, Discard, and ⋯ (Hand
  off to the main checkout, Create a pull request, Open in VS Code, Copy branch name). Once kept, Request changes
  stays beside Land until it landed.
- **After a merge**, a line under Land's says how the branch compares with GitHub: "main has 2 commits that aren't on
  GitHub yet." with **Push to GitHub** (key, sm), then "GitHub has everything on main." It's not there without a remote.
- **With a pull request open**, **Merge pull request** (key) opens a dialog: its title and number, the ways the
  repository allows as cards with GitHub's default chosen, and the button in GitHub's own words ("Squash and merge").
  When it can't be merged, a notice says why, with **Look again**. Focus starts on Cancel.
- **Whenever signing in to GitHub is what's missing** (here, in Land's dialog and in project settings), **Sign in to
  GitHub** stands beside the reason, and what was asked goes on once it's done.
- **The plan item** (M5.4), for an attempt sent from a plan. Land's dialog has a checkbox, on by default:
  "Tick M5.1 in PLAN.md once it lands". When a merge won't tick it, or it lands by pull request, a line
  says so instead. Once it landed, a row says how that ended: "M5.1 isn't ticked in PLAN.md yet." with
  **Tick it…** (the Plan page's dialog), "Ticked M5.1 in PLAN.md as eb3c7c1." or "You left M5.1 open in
  PLAN.md."

## Inbox

[`#/desk`. What's in it and when it leaves: [product.md §2.8](../../spec/product.md) (M7.8, I5). The shot
`j-desk-1280` is from before that]

The threads that want the user, at `--page-max`: those that wait for an answer, then those that finished and
haven't been looked at. What works stays out of the way. **Only a thread's own agent can be here**: sub-agents never
appear in the Inbox, its count, the sidebar dots or the tray (rule 17). The one exception is a sub-agent on hold
after a restart: its parent agent can't answer for its message, only the user can. Its row opens it over its
thread, with Back.

- **Head:** one line, with no text under it (decisions/0019, G7): the title "Inbox" (`--fs-heading`), and on the
  right **Shortcuts** (ghost, keyboard icon, `?`), which opens the dialog with every Inbox key.
- **Sections:** **Needs you** (oldest first) and **Finished** (newest first) appear only when they have something,
  with heads in `--fs-ui` semibold and a `--text-3` count. Under them **Working**, folded behind a chevron until the
  user opens it. The app remembers that choice.
- **Rows** have two lines: glyph · **title** · project · age, and under it why it's here: "Question · Which chart
  library should the dashboard use?", "Approval · Run pnpm up --latest", "Finished · 3 files changed", "Checks failed ·
  1 of 2 checks failed", "Its sub-agents are working". The title is semibold until the thread was seen. On hover and
  on the selected row Open Receipt (when it has one), ✓ Mark as seen (a finished one) and **⋯** float over the age.
  The ⋯ menu has everything the row's keys do, each with its key.
- **A click** on a finished or working row opens its thread. A click on one that needs an answer selects it.
- **The selected request opens in place** as the request card, so most requests are answered without leaving
  (Ctrl+Enter, Ctrl+Backspace). Its ⋯ is at the top right. A card that opened because the one before it was
  answered takes no answer for half a second, so a second quick press or click never allows what nobody has read.
  A double click opens the row it began on. Its second half does nothing else, because the card that opened
  moved the rows, and "Allow once" may be under the pointer by then.
- **A held message opens in place too:** what it says (up to three lines), why it waits, and the held card's
  choices. Ctrl+Enter sends one that was never sent and Ctrl+Backspace drops it. One that may have arrived takes
  no key.
- **The selection** starts on the first row that needs the user, or else on the first finished one, and is where they
  left it when they come back. J/K or ↓/↑ move it at once, through Working's head too. When a row leaves, the
  selection goes to the next one that waits, with focus. It never goes from there to what works: once nothing
  waits, nothing is selected.
- **Items glide in and out** ([motion.md](motion.md)). A thread that was opened from here leaves when the user is
  back on the page, so they see it go.
- **At the end:** the [disk line](#disk-space), and nothing under it. The page lists no keys: they're under
  **Shortcuts** (decisions/0017, 12).
- **Calm:** with nothing waiting, "Nothing is waiting for you", how many threads are working, and New thread,
  centred. Working stays under it.
- The sidebar row is **Inbox** with the count of what waits and hasn't been seen, in `--accent-text`, the only
  accent in the sidebar. At zero there's no number.
- All its keys: [keyboard.md › Inbox](keyboard.md#inbox).

### The sidebar as your inbox

Settings › General › **Use the sidebar as your inbox**, off by default (decisions/0022, 10). Off, the sidebar is
as layout.md has it. On, its list starts with the Inbox's threads, by the Inbox's own rules. The Inbox page, its row
and its count stay as they are.

- **Waiting for you:** what needs the user (oldest first), then what finished unseen (newest first). Rows have two
  lines: glyph · title · age, and under it why it's here and its project ("Approval · acme-web"). The title is
  `--text-1` and medium until the thread was seen. The tooltip has the whole title and the question or command.
  A click opens the thread. **⋯** has Open Receipt, Mark as seen and Archive.
- **Working**, folded behind a chevron, with its count. The app remembers when the user opens it. Folded, its head is
  the current row while the thread on screen is inside it.
- **A thread has one row.** While it's up here it's away from its project (or Chats); seen or answered, it goes back
  there. Threads with nothing going on never move. With nothing waiting or working, only the projects are there.
- **Edit** shows every thread in its project, so all of them can be picked.
- Rows glide in and out like the Inbox's, and the projects make room.

## Search (Ctrl+K)

The palette, also behind the sidebar's search button. With nothing typed: recent threads, the usual actions,
projects. While you type, two sections stay apart, a hairline between them, each with its own heading:

- **Threads**: titles that match, one line each, the five best and how many more. The letters that match are semibold.
- **In conversations**: messages that match, always right under Threads. Each has a message icon (yours: a
  person), the thread's title, its project and the message's age, and under them up to two lines of what was
  said, from "You:" or "Agent:", with the words marked in `--selection`. At most three from one thread.

Actions, projects, Settings sections and agents at work that match better than the best title come over the two; the rest
come under them. So Enter always runs the best match by name.

- **From two letters on** (one, in Chinese or Japanese). Every word has to be in the message, as the start of a
  word at least; `"words in quotes"` have to be side by side.
- **Nothing blinks.** What was found stays until the next answer is there (90 ms after the last letter, then a few
  more). "Searching…" shows only when an answer takes over 400 ms.
- **Nothing found** says so per section: "No thread titles match.", "No messages match." Right after the update that
  brought search, "Older conversations are still being read, and can be found in a moment."
- **Enter on a message** opens its thread at that message, in the middle of the view, however far up it is, and lights
  what was found once, as a feedback card does.
- **Not searched:** archived threads, sub-agents' threads, reasoning, tool calls and their output.

## Disk space

[M4.6; designed from these rules, not in the prototype]

What Mythra's own folders take, and what can go. A dialog (640 px), opened from the Inbox's line, from Ctrl+K
and from every warning about the disk budget. It's the budget's one home: Settings doesn't repeat it.

- **The Inbox's line:** disk icon · "Mythra's worktrees and snapshots take 14.9 GB on disk." · **Disk space…**
  (ghost sm). With a budget it reads "take 11.8 GB of your 14 GB disk budget." and has a 96 px meter, which gets
  the accent near its end like every usage meter. Over it: "take 14.9 GB, over your 14 GB disk budget." and the
  button is **Free up space…** (default). "at least" stands before a size that isn't measured to its end. No line
  while there's nothing on disk and no budget.
- **What they take:** the total, large, with the budget and its meter; then plain lines for the worktrees and how
  many, Snapshots, Copies for checks and second opinions (only when there are some) and Free on this drive. Under them
  "Measured 3 min ago" and **Measure again**; while it measures, a spinner and how many are to go. The sizes from
  before stay until the new ones are in.
- **Disk budget:** one row, edited in place. "Off. Set one, and Mythra asks before it starts work that would go
  over it." · **Set budget**; then the amount, Turn off and Change. The field takes "20", "1.5 GB" or "2 TB".
- **The worktrees**, largest first, as rows that are checkboxes: title · project and what became of the work ·
  size. **Done with** is picked already. **Not finished** is only picked by you, under a line that says what it
  costs: "Without its worktree a thread can still be read, but not continued or landed. Its commits stay on its
  branch." **These stay** has no boxes: each says why, like "It has uncommitted changes (src/total.js).", and
  the line under the heading says how to let such changes go: remove the thread, with Edit in the sidebar.
- **The actions:** "Frees about 6.4 GB" · Close · **Remove 8 worktrees** (key). Focus starts on Close. The list was
  the question, so removing doesn't ask again: nothing uncommitted and no commit that's only there can go.
- **After it:** "Removed 8 worktrees and freed about 6.4 GB.", then what stayed and why, a line each.

## Plan

[M5.2; designed from these rules, not in the prototype]

A project's plan as a board, at `--board-max`: three columns of plain rows under plain heads, never cards.
It opens from the project's ⋯ menu (Plan, first) and from the palette. The toolbar says project / Plan.

- **Head:** the plan's own title, its file in mono (a menu with "72 of 105" each when the project has
  several) and "72 of 105 done". On the right **Edit the plan** (ghost sm) opens the file in the editor.
  When it can't be read again, the reason stands here and the plan stays as it was read last.
- **To do**, the widest: items under their heading (`--fs-meta` semibold, sticky) and that heading's first
  paragraph in `--text-3`. A row is a round mark · the ID in semibold, then the text (three lines, all of
  it once picked) · facts in `--fs-meta` `--text-3`: tags, "parallel", "part of M5.2", why it can't be
  sent. Sub-items are indented. **The mark is round** because a square one would look like the plan's own
  tick, which picking never sets. A sub-item of a picked item has a dot in it ("Goes with M5.2"). Ten at
  most at once; then the others ghost.
- **With agents:** first "Landed, not ticked", each with **Tick it…** under it, then "Not landed yet". A
  row is the thread's glyph · the item · provider logo, model, state word, age, and it opens the thread.
- **Done:** a line per heading with "4 of 6". They stay folded once more than eight items are done. An item
  sent from here has the provider's logo and opens the thread that did it.
- **The send bar**, under the board, centred at `--measure`. At rest it's one `--text-3` line: "Pick items
  to send them to agents. Each one gets a thread and a worktree of its own." With something picked it's
  the composer's own box: the names and Clear · a note for every agent · model, access and account chips ·
  **Send 3 items** (key, Ctrl+Enter). Above the chips stands what's left to run them on, and what has to be
  agreed to first ([Before an extra run](#before-an-extra-run)). Under the box, notes as in the composer: what
  isn't marked `[P]` and may depend on the others, and what wasn't sent and why.
- What's picked and the note outlive the page until the app closes, so looking at a thread loses nothing.
  An item whose text changes is no longer picked.
- **The tick dialog**, from here or the Receipt: "Tick M5.1?" · what to look at first, as a list · "Sent
  as" and "Now M5.1" with the words that differ marked · the exact change as a diff, captioned "PLAN.md
  on main". Actions: **Leave it open** at the left · Not now · **Tick M5.1** (key). When several items
  could be it, "Which item is M5.1 now?" lists them as radio rows, which stay while the picked one's
  change shows. When it can't be ticked: why, and Look again. The focus starts on Not now, and goes back
  there when it looks again or a tick is refused.
- **Narrower** (container query on the page): at 840 px With agents and Done share the second column; at
  560 px it's one column that scrolls as one.
- **Nothing to show:** no plan yet (what one is, and New thread), reading (bars where the columns will be),
  couldn't read it (why, Try again, Find the plan). Without Git it's only read: no marks, and the bar says
  why.

## Before an extra run

[M4.6; designed from these rules. In **Try another approach** and the Plan's send bar; product.md §2.11]

- **What's left** is always there: a line per plan window, or the key's credits and the spending limit closest to
  its end, each with its name, a meter, the figure and when it resets. The accent only near a limit.
- **Reasons to think twice** stand under it, a sentence each: "This run is billed to your API key: you pay for what
  it uses.", "8% of the 5-hour limit is left (resets in 2 hr), and these 4 runs may well use it up.", or the disk
  budget's, with **Free up space…** as a link. In the dialog they share a hairline box; in the send bar, which is
  a box already, they don't.
- **One checkbox** ends them and says what it does: "Start it anyway", "Send them anyway". Until it's ticked the
  key button is off, and Ctrl+Enter on the Plan page moves focus to the box instead of sending. Another model or
  account, more items or a new reason clears it.
- **Nothing to agree to:** no box. Old figures get one quiet line: "The figures are as of 3 hr ago, so less may be
  left now."
- **A new thread is never held up.** When its worktree would go over the disk budget, a note under the composer
  says so, with **Disk space…**.

## Composer and its pickers

[every thread; shot `a-`; Folio lineage, rule 6]

- `--bg-raised`, `--r-xl`, `--shadow-composer`, hairline; focus-within: `--line-3`. Width: the column.
- **The queue row** attaches to its top edge while messages wait: queue icon · "Queued" (`--text-3`) ·
  the message (cut) · Send now (ghost sm) · × (remove).
- **The field:** auto-growing, `--fs-body`. Placeholder says what Enter does: "Describe a task…", or
  while the agent works "Queue a message for Opus".
- **The row:** + (attach files or images) · **model chip** (provider logo, model, effort in `--text-3`) ·
  **access chip** (shield, level) · spacer · mic (hold to talk, Ctrl+Space) · Stop (while running,
  Ctrl+.) · Send (30 px round key; disabled while empty).
- Under it, optional notes in `--fs-meta` `--text-3` (the new-thread context row; "Nothing you type is
  lost" while the engine is away).
- Keys: Enter sends (or queues while running); Shift+Enter new line; **Ctrl+Enter with text steers now**
  (sends into the running turn); Ctrl+Enter with an empty field allows the request in front of you;
  Esc in a sub-agent with a draft leaves the field.
- Pickers: model and effort, access. Their contents are in [primitives.md › Pickers](primitives.md#pickers).
- **The model picker** (decisions/0017, F3) is two panes in one fixed size, the same component wherever a
  model is picked: the composer, a plan's send bar, Hand off, Try another, Second opinion, a project's Roles and
  Settings › Thread titles. What it holds and its keys are in
  [primitives.md › The model picker](primitives.md#the-model-picker).
- **Another provider's model in a thread that has a conversation** (product.md §2.12) changes nothing yet. A
  [dialog](primitives.md#dialogs) asks "Continue on Codex?" and says who the conversation is with and what
  each choice gives Codex: **Cancel** (focused) · **Start fresh on Codex** · **Hand off…** (the key; it
  closes this and opens Hand off on the model that was picked). In a sub-agent's thread there's no Hand off,
  and Start fresh is the key. After a fresh start, a note under the box says so until the next
  message goes out; then the thread shows it as a warning line where the new agent began.
- **Passages you give feedback on** are cards over the field, before attached images
  ([Feedback on a passage](#feedback-on-a-passage)).
- **@ file mentions** (M3.29, decisions/0010): `@` at the start of a word opens a menu of files over the
  box, anchored to its top-left corner: the folder the thread works in, or for a new thread its project's
  tracked files (none in a new chat). Each row has a file icon, the name, and the folder in `--text-3`
  `--fs-meta`. The menu shows 8 rows, then scrolls. Footnotes: "Looking for files…", "No files match
  “…”", the engine's reason, or "A large folder: only part of it is searched." Picking puts `@path` in
  the text (`@"path"` when it has a space) and draws it as a quiet chip (`--fill-press`, never the
  accent). Only files picked in this box are drawn as chips. The message is sent as typed, and the
  agent reads the file. Shown only when the engine reports `fileMentions`.

## About this thread

[`#/thread/queue?pop=details`; shot `g-details-1280`]

A 400 px sheet under the title button. Sections with 12 px semibold heads, glyph rows with actions on the
right:

- **Plan item** (M5.2, only when it was sent from a plan): the item, the plan's file, whether it's ticked,
  and Open the plan.
- **Done when:** how much is met ("1 of 2 met"), and **Show**, which scrolls to the lines and lets them
  glow once ([Done when](#done-when) is where you act). With nothing pinned: what it's for, and Add a
  criterion.
- **Agents:** "12 started · up to 4 at once", their states in the five words, "They ask Opus, never you",
  Show agents, Find in conversation.
- **Follow-up:** its title, Open, Start now, Edit, Cancel.

A thread without one of these says what it is in one line and offers to add it. In a sub-agent the same
button opens **About this agent**.

## Share a thread

[decisions/0017, F17; `apps/web/src/share/`]

A dialog (440 px) that saves the thread as **one web page** anyone can open. Top to bottom:

1. **Share this thread**, and one line: it's a web page for any browser, and nothing is uploaded.
2. **What will be saved**, in a `--bg-sunken` well: file icon · the title · "4 messages · 392 KB" on the
   right (a spinner and "Preparing" while the page is made, again after each change of an option).
3. **Include work details** (on): commands, tool calls and file changes, folded. Off leaves out the work
   logs, sub-agents, answered requests and started threads. **Hide your home folder** (on): paths start
   with `~`. **Look**: Light or Dark, the app's own mode at first.
4. A plain line: the file holds the whole conversation, so read it over first. When something that looks
   like a key or password was taken out, a line says how many, and that pictures aren't checked.
5. Cancel · **Save…** (key), which opens the system's Save dialog in Downloads with the title as the name.
   Then the path, and Show in folder · Open · **Done** (key). Changing an option goes back to Save….

**The page** is the timeline's own rows, drawn by the app and made static, so it can't drift from the
app: the `--measure` column under a small head (title; project or "Chat" · date · messages; the mark and
"Shared from Mythra Code"). Folds are `<details>`, and so is a passage you
gave feedback on: its card opens to the whole passage. Charts are pictures, diagrams stay sharp, an HTML visual
is its last state without its scripts. Controls, open requests and the live line stay out. It's one file
that loads nothing and runs nothing: styles, fonts and pictures are inside. On a phone the column takes the
width with 16 px sides; printed, it's light.

## Visuals in the chat

**Waiting on round 3.2** (rule 23, decision 0007, M3.21). Charts, diagrams, HTML pages and images as
timeline items: inline preview, one click to full size, view source, save. Until it lands, know the
constraints: agent HTML renders in a sandboxed frame with no access to the app or network; charts use
`--series-1` to `--series-4` in that order, never the accent.

**Look.** An agent's page starts out looking like the app (`apps/web/src/visuals/base.ts`). The frame carries
Mythra's tokens as CSS variables (surfaces, text, lines, status, `--series-1` to `--series-4`, radii) and a small
stylesheet for plain HTML: headings, tables, code, buttons, inputs, details, plus `m-grid`, `m-card`, `m-stat`,
`m-badge` and `m-muted`. It's one cascade layer, so anything the agent styles wins. `mythra_show`'s description
tells agents these names; a test keeps the two in step.

**Mode.** A page follows Light and Dark where it is, `prefers-color-scheme` included, and keeps what you did in
it. A page written for one mode only (light table heads under the app's light text) is shown in the mode it can be
read in. The theme or the accent changing redraws it.

**Size.** As tall as its content, whenever that changes; past 640 px, "Show all". `100vh` doesn't stretch it:
as a minimum height it's dropped, elsewhere it means 540 px. Content wider than the conversation is drawn at its
own width (up to 1,600 px) and scaled to fit. Text or a card that would touch the frame's edge gets 16 × 20 px of
padding; a picture or a coloured band stays flush. At full size a page keeps its layout and is scaled up; one too
tall to fit is laid out up to 1,120 px wide at its real size and scrolls.

**Use.** A page with controls, or whose script listens to the pointer or keys, is used where it is, and only the
button in its head opens full size. Any other visual opens with a click anywhere on it. Links in a page go nowhere
(`#id` scrolls), and its `localStorage` lasts as long as the frame. Mythra's motion setting leaves a page's own
animation alone.

**When it breaks.** A page that asks for a script from the web, or has nothing to see 1.5 s after it loads, says so in
place of the visual, with the error, View source and "Ask the agent to fix it". A page that works but hit an error,
or missed a picture, says so in a line under it.

**Fonts.** Text in a visual is in the Chat font and code in the Code font, and an open visual is redrawn when
either changes in Settings › Appearance. The fonts are embedded in the frame's document
(`apps/web/src/visuals/fonts.ts`), so the frame still loads nothing. Mermaid and Chart.js are set to them too,
and measure after they've loaded. Pages and SVGs usually name fonts of the computer's (Segoe UI, Arial, the
system font): those become the Chat font, or the Code font where a monospaced one was asked for. A font the
page embeds itself is kept. Two things still reach the computer's fonts: scripts no bundled font covers
(Chinese, Japanese, Arabic and others, and emoji), as everywhere in the app, and text a page's own script
draws on a canvas with a font it names. A shared page's visuals carry the same fonts, each only the ones it uses.

## Usage in the sidebar

One quiet figure at the end of the **Usage** row in the sidebar's foot (decisions/0017, F2; 0025), `--fs-meta` in
`--text-3`. A press on the row opens the Usage page.

- **A plan limit:** the provider's logo, then "5-hour · 62% left", "Weekly · 30% left", "Monthly · 75% left" or
  "5-hour · at limit". With several accounts of one provider signed in, the account's name leads ("Work · 5-hour ·
  62% left") and is cut in a narrow sidebar, never the figure.
- **Credits:** the provider's logo, then "$4.20 left", or "none left". When the last read failed, "Credits unavailable".
- **API spend:** "API · $1.20 today", only when more than $0 was billed to an API key today. It moves as runs are
  billed and starts over at midnight.
- **Switching automatically** (no pin, the default), the row follows the model the user is working with, on the account
  it runs on:
  - In a thread, the thread's. With a sub-agent open it's still the thread the user started, however deep the
    sub-agent is and also when its page was opened directly. Sub-agents at work never change it.
  - On New thread, the model chosen in the composer, as it's chosen.
  - Anywhere else (Inbox, Usage, a plan), what it followed last in this window. Settings changes nothing.
  - Before there was anything to follow, the tightest 5-hour limit of all; without any the tightest weekly one, then
    monthly, then credits, then API spend; else nothing.
- **What it shows for a provider:** its 5-hour limit, else weekly, else monthly, else its credits, else API spend when
  the thread is billed to a key, else "No plan usage" after the logo. Never "$0.00": work on a plan isn't billed by the
  token. Other windows, such as one model's week, are only on the Usage page.
- **Staying:** the line the user pinned, everywhere, in threads too. While it isn't reported (signed out, plan
  changed, nothing billed yet today) the row shows what it would automatically, and the pin stays.
- **The card** opens above the row on hover (after `--tip-delay`) or keyboard focus:
  - First **Switch automatically**, a switch. On clears the pin; off pins what the row shows (with "No plan usage",
    what it would show with nothing to follow).
  - Then a group per signed-in plan (logo, name, account, and "as of 3 min ago" once the figures are a minute old)
    with a line each for **5-hour**, **Weekly** and **Monthly**, only those it reports: a meter, what's left, when it
    resets. A provider that reports credits has a line for them (**Credits**, or **Key limit** when the key's own limit
    is the lower one), with a meter when what they're out of is known. Then "API keys · $1.20 billed today", when there
    is any.
  - Each line is a button that pins it, which turns the switch off; the pin shows, and a second press unpins it.
  - The last line says which it is: "Follows the model you're using. Pick one to keep it.", "Stays in the sidebar
    wherever you are." or "What you picked isn't reported now, so this follows your model."
  - Tab goes from the row to the switch, the lines, and on to Settings; Esc closes it. The pin is a setting the engine
    keeps, so every window shows the same.
- **Changing:** another figure fades in over `--dur-2` in the same place. While a thread loads, or a provider's credits
  are read the first time, the row keeps the figure it had.
- Limits and credits read as **left**, as everywhere, or as used when that's the choice on the Usage page or in
  Settings › General. The row takes no accent, even at a limit; in the card a limit near its end does, like every meter.

## Settings

**Waiting on round 3.2** (rule 25; M3.20, M3.22, M3.23, M3.24). Known shape from round 3: a layer
(Ctrl+,) with a section list (General, Appearance, Providers, GitHub, Sub-agents, Agent Relay, Keyboard, Privacy, Updates), rows of label and
hint on the left and the control on the right (`.srow`), each group one bordered list under a 13 px
semibold title, never a card in a card. Appearance's hooks are in [tokens.md](tokens.md#appearance-hooks-for-m320); none of
its settings has a "System" choice (decisions/0017).
New in 2.0: "When I close the window" (Quit, the default, or Keep running in the tray), generated
titles and their model ("Automatic · GPT-6 Luna" with that provider's logo until the user picks one;
"Automatic · Off", with the reason in the hint, when nothing can write them), and the sub-agent guidance
text box. General has **Sidebar** after Notifications, one switch: [Use the sidebar as your
inbox](#the-sidebar-as-your-inbox). It's kept on this computer, like the sidebar's width. General has **Help** near its end:
"User guide", **Open user guide**; "Tour", **Take the tour**; "First-time setup", **Open setup** ([First run](#first-run)). The guide opens in the browser, also while the engine is away, and "User
guide" is in Ctrl+K too (typing "help" finds it). General ends with **Updates** (decision 0015): the
version, "Check for updates", and "Update to 2.0.1…" as the row's key button once there is one.

**Providers** (decisions/0017, 8) is scanned, not read. Everything on it is an
[expandable row](primitives.md#expandable-rows), closed until asked for:

- **One row per provider** the engine reports: logo, name, then its state as a glyph, a word and who pays ("Ready ·
  Claude Max · Personal", "Ready · Billed to your OpenAI API key"). The name in it is the account new threads use, when
  there are several. **Sign-in | API key** (who pays) is at the row's end for a provider that offers the choice.
- **Not ready** says so in a word, with the one button that fixes it: "Needs a key" **Add key** · "Key rejected"
  **Replace key** · "Needs sign-in" **Sign in** (the key button; for the account new threads use) · "Not installed",
  "Update needed", "Check its sign-in", "Not working" **Check again**. A step nobody has taken yet (a key to add, a
  program to install) is a dashed ring in the quiet ink; a fault is red.
- **It opens onto**, in this order: what's wrong or what to do, with **Setup guide**; the key (**Replace**, **Remove**, or
  the field); **Accounts** with **Add account**, and on each a **Sign in again…** button (**Sign in** while it's signed
  out) and a ⋯, or one **Sign-in** line for a provider that has just one; version, program and **Check again**. Choosing
  API key with none saved opens the row on the key's field, and nothing changes until it's saved.
- **Signing in** (product.md 2.24) is a [dialog](primitives.md#dialogs), "Sign in to Claude Code (Work)", the same
  from everywhere. The click that opened it started the sign-in: "Finish signing in in your browser" with the working
  arc, what stays if you cancel, and **Cancel**. Then "Signed in as sam@example.com" with **Done**, or "The sign-in
  didn't go through", why, and what you're still signed in as, with **Try again**. "Browser didn't open?" folds out the
  login's terminal, or its link with **Open again** and **Copy link**. It opens by itself when the login needs you, and
  as "What it said" when it failed.
- **Check all**, at the top right, looks at every provider again.
- **A second group** has **Spending limits** (only while a provider is billed to a key, or a limit is still set; it's
  open already when a limit is near, reached or holding a run back) and the **Dictation key**.
- Longer help (accounts, a provider's own sign-in, a note on a key) is behind an info mark.

**GitHub** (decisions/0017, 7) is one Account row, and what the sign-in is for:

- **Signed out:** "Not signed in", **Sign in to GitHub**, and in red why the last try didn't work. In a build without
  Mythra's OAuth App the button is off and the line says "GitHub sign-in isn't set up in this build."
- **Waiting for your browser:** **Cancel** and **Open GitHub again**. The browser ends on a page that says "You're
  signed in to Mythra Code. You can close this tab.", and Mythra's window comes to the front.
- **Signed in:** the name, "Signed in as @login", and **Sign out**, which asks first.

**A project's GitHub group** (its settings, General) is one row: `owner/name`, how the branch compares, **Open on GitHub**
and **Push to GitHub** when there's something to push. A project that isn't there has **Publish to GitHub…**, a dialog
with the repository's name (the folder's at first) and **Private repository**, on by default.

**Privacy** (decisions/0023, 0024) has nothing to set, and nothing in it may read as if it could be turned off. Under the
title, a sentence says what Mythra sends and why. One box holds, side by side, "What we receive, once a day", which names
everything it sends, and "What we never receive"; its last line, ruled off, is "We never store your IP address."

**Agent Relay** has Relay's own icon (28 px, the same in light and dark) before its name. It shows what Relay set up here: the sync and **Sync now**, the library folder, the skills, what each
agent gets, and at the end **About Agent Relay** (small ghost), which opens the dialog below.

- **Not on this computer** (decisions/0017, 11): in place of the rows, one bordered panel, centred: Relay's icon
  (48 px), "Agent Relay isn't on this computer", that Mythra works without it, and **What is Agent Relay?** (key).
  Relay's settings that can't be read, or its helper skill without settings, aren't this: the rows stay and say
  what's wrong.
- **What is Agent Relay?** is a wide dialog: one sentence on what it is; a picture of the app at the full width,
  with its caption and a small segmented control under it (Skills, Computers) that cross-fades between the two;
  then **With Mythra Code** and **On its own** side by side, a few sentences each. **Close** has focus; **Get
  Agent Relay at mythra.work** (key) opens the site's Agent Relay section in the browser and leaves the dialog
  open. The pictures are part of the app, so they show offline.
