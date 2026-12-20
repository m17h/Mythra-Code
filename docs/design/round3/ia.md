# Information architecture (round 3)

One direction. Its base is round 2's Opus: the thread strip, the Run control with its timer and Stop,
one right-hand panel, the project page, the Desk and the Receipt. It takes Astra's dark palette and
Astra's sidebar, and then cuts. Every element on every screen was audited against one question: does
a first-time user need it here, now? If not, it went, merged with something else, or moved one step
away: behind a hover, a sheet, a menu, or Ctrl+K. Power users lose nothing, because every command is
still one step from the keyboard (§10).

Section 11 is the index of homes. If something isn't there, it doesn't exist.

## 0. The direction in four lines

- **The sidebar is the map** (Astra's): New thread, Desk, Add project, then machine › project › thread.
  It never reorders because an agent is busy.
- **The conversation is the work.** It always keeps the full height and at least 520 px of width.
- **One panel beside it shows one thing**: Run output, a terminal or an open sub-agent. It slides in
  from the right; switching what it shows doesn't move it.
- **The Desk is the queue** of what needs you, across every project and machine, answerable in place.

## 1. What changed from round 2, and why

| # | Round 2 (Opus) | Round 3 | Why (rule) |
| --- | --- | --- | --- |
| 1 | Sidebar top: mark, a search field, a compose button; Desk alone below | Astra's order: **New thread, Desk, Add project**, then machine › project › thread. Search is an icon in the brand row (it opens Ctrl+K) | Morgan picked Astra's sidebar (13). Three verbs a first-time user needs, in words |
| 2 | Project row showed ✎ and ⌄ on hover; a `+` on every machine header | **+** (new thread here) and **gear** (project page) appear only on hover; the fold chevron only on hover or when folded; nothing on machine headers | Astra's noise, fixed as asked (13, 14) |
| 3 | Thread rows: glyph, title, a needs dot *and* an age | Glyph, title, age. The age gives way to **⋯** on hover. A truncated title shows in full in a tooltip | One status mark per row (2); weakness 5 |
| 4 | Opus's warm-grey dark palette | **Astra's dark palette**, with the light palette re-derived from the same hue and chroma so the two read as one theme | Morgan: Astra's dark mode was better (13) |
| 5 | The task strip could grow to three rows, and folded to one line at 1280 px | **One line, always**: Done when · Agents · Follow-up, each a short summary ("1 of 2", "1 needs you"). Click one for its sheet | Weakness 6 (truncation); the strip costs one line, never three (4, 14) |
| 6 | The side panel stacked panes (Run above terminal, plus a peek) | **One panel, one thing at a time**: Run output, a terminal (tabs once there are two), or a sub-agent. Opening another replaces it with a cross-fade | A stack split the height into slivers; one thing is easier to read (3, 4, 14) |
| 7 | Run control in every thread toolbar, and on the new-thread page | The Run control belongs to **a checkout**. It shows in a thread's toolbar, and only that checkout's run shows as running. Pages without a checkout (New thread, Desk, Usage, Receipt) have none | A Run on the welcome screen claimed something was running before any project existed (2, 3) |
| 8 | Run output pane had Restart and "Open localhost" in its header | The panel header has **Clear** and **Close** only. Restart and Open live in the Run menu, and the URL is clickable in the log | Exactly one Run control (2) |
| 9 | Composer: model chip, access chip, an icon-only effort chip | **Model and effort are one chip** ("Opus 5.5 High"); its menu lists models, then effort as one row of four. The panel's composer has the same labelled chips | Fewer controls, nothing icon-only (14); weakness 7 |
| 10 | A sub-agent's composer had its own Stop in the header and in the composer | Stop lives in the composer only | One home (2) |
| 11 | Settings and the project page were views with an ✕ at the top right | They are **layers** over the main area with a **back arrow at the left** and Esc. No ✕ sits 40 px from the window's own ✕ | A misclick there closed the app (5) |
| 12 | Appearance preview was a narrow column beside the form | **Light and dark previews side by side, full width**, above the controls | Weakness 3 |
| 13 | Receipt compared two attempts | **Base plus three attempts**, with the stale one ghosted and a running one filling in. The action bar keeps three verbs and a ⋯ | Weakness 4 |
| 14 | The brand mark followed the accent | The mark is always its own orange | Weakness 11 |
| 15 | "Several shells show as a + in the pane header" | Terminal **tabs named by shell** (PowerShell, Git Bash), a + menu to add one | Weakness 12 |
| 16 | Motion was a list of moments | A **motion system**: tokens, velocity-first curves, FLIP for everything that reflows, shared elements, exit ghosts, interruption rules and reduced motion (system.md §8) | Rules 15 and 16 |
| 17 | Inline code had a border | A quiet fill, no border, the prose colour | It read as a button; weakness 10 |

What did not change, on purpose: the strip's three ideas, the Run control's form ("● Running 4:13 ■ ⌄"),
Folio's composer and approval card (rule 6), the Desk's sections, the Receipt's matrix, the project
page's sections, and the glyph language.

## 2. The simplification audit

Each screen, each element, and the verdict. "One step" means one click, one hover or one key.

### The thread

| Element | Verdict |
| --- | --- |
| Sidebar toggle | Kept, first in the toolbar, where T3 Code has it (`Ctrl+B`) |
| Crumb "project / thread" | Kept. The project name opens the project page; the title is the thread |
| Checkout chip | Kept: where this thread's files are. Its menu holds Open in VS Code, Open folder, Copy path, Hand off, Create a pull request |
| Run control | Kept, scoped to the checkout (§5) |
| Terminal toggle | Kept: one icon, it opens the panel on a terminal |
| ⋯ thread menu | Kept: Rename, Pin a Done-when, Launch a follow-up, Fork, Copy link, Export, Archive |
| Strip | Merged to one line of three summaries; details in sheets |
| "Worked for 2m 40s" | Kept as one line; the work log opens under it |
| Sub-agent rows | Kept: name, model, live time or "Needs you"; click opens it in the panel |
| Request card | Kept (Folio's). Removed "sub-agent ·" from its header: the agent row above already says it. Details stay behind "Details ⌄" |
| Live line ("Waiting on 1 agent · 3m 12s") | Kept: the one present-tense line |
| Queue row above the composer | Kept: Send now, remove |
| Composer chips | Merged: model and effort are one chip; access stays; attach is a + |
| Mic, Stop, Send | Kept. Stop shows only while the agent runs |
| Effort chip, panel header Stop, panel Restart, panel "Open localhost" | **Removed** (merged or one home elsewhere) |

### The sidebar

| Element | Verdict |
| --- | --- |
| Brand row with search icon | Kept; search is the palette |
| New thread, Desk (count), Add project | Kept, in words (Astra) |
| Machine headers | Only when two or more machines exist; no buttons on them |
| Project rows | Tile and name. + and gear on hover; chevron on hover or when folded; a folded project shows a needs dot or a count |
| Thread rows | Glyph, title, age; ⋯ on hover |
| Sub-agents and attempts | Shown under the open thread only |
| Usage with today's cost, Settings | Kept in the footer |

### The Desk

| Element | Verdict |
| --- | --- |
| Summary line ("3 need you · 1 failed check · 2 ready to review") | Kept: the page in one sentence |
| Machine filter | Only with two or more machines |
| Sections: Needs you, Failed checks, Ready to review | Kept; empty sections disappear |
| The selected request | Expands in place with its actions. The others stay one line |
| Row actions on failed and review rows | Appear on hover, over the age, so ages line up |
| Running and Follow-ups | Collapsed toggles at the end: you rarely need them here |
| Key hints | One quiet line at the bottom |

### The Receipt

| Element | Verdict |
| --- | --- |
| Base column, attempt columns | Kept: evidence side by side |
| Row labels with their command | Kept; long commands truncate with a tooltip |
| Stale column | Ghosted, with the reason and Re-run |
| "A says", Changes with diff | Kept below the matrix |
| Action bar | Keep, Request changes, Try another approach, Discard; Hand off and the rest in ⋯ |

### The project page, setup, Settings, Usage

| Element | Verdict |
| --- | --- |
| Project page sections: Instructions, Agents, Checks & Run, Skills, General | Kept (rule 10). The section list says what it lists |
| Instruction layers | Three numbered layers with a state ("In sync", "Differ"); the editor beside them. The "Differ" layer offers its three fixes inline |
| Agent roles | One row per role with model, access and effort pickers; commands below; where the config lives, in one line |
| Setup | Five steps, prefilled from the folder; **Create project** is available from the first step |
| Settings | Six sections; Appearance first among the visual ones, with the dual preview |
| Usage | Total, limit, plans, a 7-day chart, a table by model. Nothing else |

## 3. The window

```
┌─ sidebar 256 ─────────┬─ toolbar 44: ◧  project / thread      ⎇ checkout ⌄  [● Running 4:13 ■ ⌄]  >_  ⋯   —  ▢  ✕ ┐
│ ◆ Mythra Code       ⌕ ├──────────────────────────────────────────────────────────┬───────────────────────────────────┤
│ ✎ New thread          │ strip 36: Done when ✓○ 1 of 2 │ Agents ◌● 1 needs you │… │ panel (optional): one thing       │
│ ▤ Desk              3 ├──────────────────────────────────────────────────────────┤  Run output · a terminal ·        │
│ ⊕ Add project         │                                                          │  a sub-agent                      │
│                       │   conversation, a 720 px measure, centered               │                                   │
│ Studio  this PC       │                                                          │                                   │
│ ◆ mythra-code         │                                                          │                                   │
│ ● Queue entries…   4m │                                                          │                                   │
│   ◌ Audit queue…      │                                                          │                                   │
│   ● Write restart…    │   queue row                                              │                                   │
│ ◷ Update the queue…6m │   composer                                               │                                   │
│ ◔ Usage  $14.20 today │                                                          │                                   │
│ ⚙ Settings            │                                                          │                                   │
└───────────────────────┴──────────────────────────────────────────────────────────┴───────────────────────────────────┘
```

- The toolbar spans the conversation and the panel, so opening the panel never moves a toolbar button.
- Windows caption buttons sit at the far right of the toolbar. On macOS the traffic lights sit in the
  sidebar's brand row (`?os=mac` in the prototype).
- **Layers** (Settings, a project's page, Add project) cover the main area only. The sidebar stays, so you
  can jump anywhere; the row of what the layer shows is the current one in the sidebar.

### Layout at each size

| | 1024 × 700 | 1280 × 800 | 1440 × 900 | 1920 × 1080 |
| --- | --- | --- | --- | --- |
| Sidebar | 256, hides when the panel opens | 256 | 256 | 256 |
| Panel default (34% of the width, 400 to 600) | 400 | 435 | 490 | 600 |
| Conversation with the panel open | 624 | 589 | 694 | 1064 (720 measure, centered) |
| Without the panel | 768 | 1024 | 1184 | 1664 |

Two rules keep the conversation from becoming a strip (rule 4):

1. If sidebar + 520 + panel is wider than the window, the sidebar slides away. The toggle brings it back
   as a peek over the content, which closes when you click outside it.
2. If 520 + panel is wider than the window, the panel overlays the conversation instead of pushing it.

Both edges are draggable: the sidebar from 220 to 360 px, the panel from 360 px to half the window.
Nothing animates while you drag.

## 4. The sidebar

```
◆ Mythra Code                    ⌕      brand row; ⌕ opens Ctrl+K
✎ New thread                            Ctrl+N shows on hover
▤ Desk                           3      the count is the only accent here
⊕ Add project

Studio  this PC                         machine header, only with 2+ machines
◆ mythra-code                 + ⚙       + and ⚙ on hover
● Queue entries survive an e…  4m       glyph · title · age (⋯ on hover)
  ◌ Audit queue persistence             sub-agents, under the open thread
  ● Write restart recovery tests        the one open in the panel: its guide line darkens
◷ Update the queue docs        6m
● Prevent duplicate sends o…   7m       ink dot: ready to review
  [A] Codex gpt-6.3                     attempts, under the open task

◔ Usage            $14.20 today
⚙ Settings
```

**Glyphs** are the same everywhere (sidebar, Desk, strip, sheets, palette):

| Glyph | Meaning | Colour |
| --- | --- | --- |
| ● dot | needs you | accent, the only accent in the list |
| ◌ turning arc | running or waiting on agents | secondary |
| ● dot | ready to review | ink |
| ⊗ | a check or a run failed | negative |
| ✓ in a circle | passed, finished | positive |
| ◷ | queued, or a follow-up waiting for its moment | tertiary |
| ○ | a statement nobody has proven yet | tertiary |
| (none) | idle | |

Threads keep their order: newest first inside a project. Urgency is the Desk's job.

## 5. The thread

**Toolbar.** Sidebar toggle · crumb · checkout chip · Run control · terminal · ⋯.

**The Run control** is one split button with every state:

| State | Shows | Main part | Second part | ⌄ menu |
| --- | --- | --- | --- | --- |
| Idle | ▶ Run | starts `pnpm dev` (F5) | | commands, Show output, Edit commands |
| Starting | ◌ Starting 0:02 | shows or hides the output | ■ Stop | |
| Running | ● Running 4:13 | shows or hides the output | ■ Stop (Shift+F5) | Restart (F5), Open localhost:5173, … |
| Exited | ● Exited code 1 | shows the output | ↻ Run again | |
| Engine away | ▶ Run, disabled | "Waiting for the engine" | | |

Starting a run opens the panel on its output if no panel is open. The timer counts from the engine's
start time; the UI never infers the state from a timer.

**The strip** is one line under the toolbar, only in threads that have something to show:

- **Done when** · glyphs per criterion · "1 of 2". Sheet: each criterion, how it was proven, Re-run, Sign
  off, Add.
- **Agents** · a glyph per sub-agent · "1 needs you", "2 running" or "2 finished". Sheet: each agent with
  its model, checkout and access, Open, and the project's default for new sub-agents.
- **Follow-up** · its title · "when checks pass" or "started". Sheet: what it is, Start now, Edit, Cancel.

**The timeline.** Your message (a bubble, right) · "Worked for 2m 40s · read 9 files, 2 edits, 2
commands" (the log opens under it) · the reply · "Started 2 agents" with one row each · the request card
· records ("Allowed once: … 10:47") · checks · the landing card · the live line.

**The request card** (Folio's lineage): the agent and what it wants, why, the exact command and where it
runs, then **Allow once** (ink, Ctrl+Enter), **Allow for this thread**, **Deny** (Ctrl+Backspace), and
**Details** (who asked, where it runs, what "for this thread" covers, and the link that adds it to the
project's allowed commands). When the sub-agent that asks is open in the panel, the card lives there,
and the parent shows a one-line locator instead. A request is never on screen twice.

**The composer** (Folio's lineage): the queue row attaches to its top edge; the field; then + (attach),
the model-and-effort chip, the access chip, the mic, Stop (while running) and Send. While the agent works,
Enter queues the message and the placeholder says so ("Queue a message for Opus").

**New thread.** The animated Mythra mark, "What should we build?", the composer, and under it the
project, where it works (a new worktree from main), and what the agent will read ("Reads AGENTS.md and 2
skills · Claude Max"). Sending moves the composer to the bottom and the thread appears in the sidebar.

## 6. The panel

One panel, on the right, showing one thing:

| It shows | Opened by | Header |
| --- | --- | --- |
| Run output | the Run control's main part, or starting a run | ● Run `pnpm dev` · Clear · Close |
| A terminal | the toolbar's terminal button, ``Ctrl+` `` | the shell's name, or tabs once there are two · + · Close |
| A sub-agent | its row in the timeline, the strip sheet, or the sidebar | its glyph and name · Open full size · Close |

`Ctrl+\` toggles the panel with whatever it last showed. The panel belongs to the thread: on the Desk,
Usage or a Receipt it steps away, and it comes back when you return to a thread.

## 7. Desk, Receipt, Usage

**Desk** (Ctrl+1): one list of what needs you across projects and machines. Sections appear only when
they have something: Needs you, Failed checks, Ready to review. The selected request expands in place
with its buttons, so most requests are answered without leaving the Desk (J/K to move, Ctrl+Enter to
allow, Ctrl+Backspace to deny, Enter to open the thread). Answered rows leave and the rest close the gap.
When nothing needs you: "Nothing needs you" and how many threads are running.

**Receipt** (a task with attempts): the Done-when and the base at the top; a matrix with one column per
attempt (Reproduce, Typecheck, Unit suite, Statement, Risks, Changes); a stale attempt is ghosted with
its reason and Re-run; a running one fills in. Click an attempt's header to choose it; below are what it
says and its diff. The action bar keeps **Keep A**, Request changes, Try another approach, Discard, and ⋯.

**Usage** (sidebar footer): spend on API keys against your limit, each plan's use and reset time, a
7-day chart with today in ink, and a table by model.

## 8. Projects

**The project page** (the gear on a project row, or the project name in the crumb) is a layer with five
sections:

- **Instructions:** the layers every agent reads, in order (your rules, synced by Agent Relay; this
  project's AGENTS.md, which CLAUDE.md imports; a folder's own rules), each with its state. Selecting a
  layer opens it in the editor beside. A layer whose AGENTS.md and CLAUDE.md differ says so and offers
  Use AGENTS.md, Use CLAUDE.md or Keep both. The switch at the foot keeps CLAUDE.md importing AGENTS.md.
- **Agents:** a row per role (Threads, Sub-agents, Follow-ups, Receipts) with model, access and effort;
  always-allowed and always-ask commands; where the configuration lives (`.mythra/project.json`) and any
  personal override on this PC.
- **Checks & Run:** the Run commands (the one marked F5 is the Run control's), the checks a thread must
  pass before it lands, and how new worktrees are prepared.
- **Skills:** Agent Relay's skills and the project's own, each with a switch.
- **General:** name, default branch, where worktrees go, the machine.

**Add project** is the same layer in setup form: Folder, Instructions, Agents, Checks & Run, Skills. Every
step is prefilled from the folder, and **Create project** works from the first step.

## 9. Settings and Appearance

Settings (Ctrl+,) is a layer: General, Appearance, Providers, Agent Relay, Machines, Keyboard.

Appearance shows the app in light and dark side by side, then: Mode (System, Light, Dark), Theme (Mythra,
Warm, Slate, High contrast), Accent (seven, none on a status hue), Interface font, Code font,
Conversation text size (13 to 17 px), Density (Compact, Default, Roomy) and Motion (System, Full,
Reduced). Everything applies as you change it.

## 10. One step for power users

| Keys | Does |
| --- | --- |
| Ctrl+K | the palette: threads, projects, actions, with their keys |
| Ctrl+N | new thread |
| Ctrl+1 | the Desk |
| Ctrl+B | the sidebar |
| Ctrl+\ | the panel, with what it showed last |
| Ctrl+` | a terminal |
| Ctrl+, | Settings |
| F5 / Shift+F5 | Run (or restart) / stop the Run |
| Ctrl+Enter / Ctrl+Backspace | allow / deny the request in front of you (thread or Desk); a held key never answers a second one |
| Ctrl+. | stop the agent working in this thread (the composer's Stop) |
| Alt+← / Alt+→ | back / forward through the places you've been |
| Enter / Shift+Enter | send (or queue) / new line |
| J, K, arrows, Enter | move and open on the Desk |
| Esc | closes the top thing: a menu, then a layer, then the peeked sidebar. It never stops anything |

Every toolbar control shows its key in its tooltip, and the palette shows the key beside each action.

## 11. One home per element

| Element | Home | Other doors (they open the home) |
| --- | --- | --- |
| Projects, threads, sub-agents, attempts | Sidebar | Palette |
| What needs you | Desk | Sidebar dots, Desk count, the strip's Agents |
| A request | Its thread (or the panel, while its agent is open there) and the Desk | Locator line in the parent |
| Done when, Agents, Follow-up | The strip, details in its sheets | — |
| Run: start, stop, restart, open | The toolbar's Run control and its menu | F5, Shift+F5, palette |
| Run output | The panel | The Run control |
| Run commands and checks | Project › Checks & Run | Run menu › Edit commands |
| Terminal | The panel | Toolbar button, Ctrl+` |
| Model and effort | The composer's model chip | Project › Agents for defaults |
| Access | The composer's access chip | Project › Agents for defaults |
| Checkout and its actions | The checkout chip | — |
| A Receipt and its decisions | The Receipt | Landing card, Desk |
| Instructions, roles, skills | The project page | Add project uses the same sections |
| Appearance | Settings › Appearance | Palette (light or dark) |
| Usage | Usage | Sidebar footer |
| New thread | New thread view | Sidebar, project +, Ctrl+N, palette |
| New project | Add project | Sidebar, palette, the empty state |

## 12. Words

- A **thread** is a conversation with an agent. A **sub-agent** works for a thread and reports back. A
  **follow-up** is a thread that starts when another is done.
- A **checkout** is where a thread's files are: a **worktree** of its own, or the **main checkout**.
- **Run** starts the project's app; **checks** prove work is done; **Done when** says what done means.
- A request is **allowed** or **denied**; a Receipt's attempt is **kept** (merged) or **discarded**.
- Buttons say what they do ("Allow once", "Create project"), never "OK".
