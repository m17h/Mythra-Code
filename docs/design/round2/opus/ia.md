# Information architecture (round 2, Opus)

Phase 1: layout and navigation, before any visual styling. Every element below has one home and a
stated reason. Section 14 is the index of homes; if something isn't there, it doesn't exist.

## 0. The core idea

**Three layers, three jobs, no overlap.**

- The **sidebar** is the map: where everything is (machines, projects, threads). It is stable. Rows don't
  move because an agent printed something.
- The **Desk** is the queue: what needs you, in priority order, across machines. It is the only list that
  reorders by urgency.
- The **conversation** is where you work. It always keeps the full window height. Everything that runs
  *beside* a conversation (Run output, terminal, a peeked sub-agent) stacks in **one side panel on the
  right**, under one shared toolbar, so it costs width the conversation doesn't use and never costs height.

This is T3 Code's workflow (projects and threads on the left, one chat column, panels beside it), with an
attention layer on top and the evidence layer (criteria, checks, Receipts) built in.

## 1. What we keep from T3 Code, and where we go further

| T3 Code (Morgan's daily driver) | Mythra 2.0 |
| --- | --- |
| Sidebar of projects, threads inside, new thread per project, `Ctrl+B` hides it | Kept. Adds machine groups (only when 2+ machines), nested sub-agents and attempts, one glyph language for status |
| Thread status as text pills in the sidebar | A small glyph per row, plus **the Desk**: one queue of what needs you, answerable from the keyboard |
| One chat column; composer with model, effort and access pickers; local or worktree | Kept, starting from Folio's composer. Adds voice, queue, steer, "what this agent sees" |
| Diff panel on the right; terminal drawer at the bottom | Everything beside the chat goes **right**, as a stack: Run output, terminals, a peeked agent. The bottom never takes chat height |
| Project scripts launched from the header | **One Run control** with real states (preparing, running, exited), clickable output, agent control behind approval |
| Delegation, child threads, agent-launched threads | Kept, and made visible: a sticky **Agents** roster, a peek panel, and **follow-ups** as promises you can see |
| "Verified" means the agent said so | Pinned **Done when** criteria, checks Mythra runs itself, **Receipts** that go stale when files change |
| Themes from a canvas colour plus an accent | Same model: theme (canvas), accent, fonts, density, motion, all on tokens |
| Settings page in the main area, sidebar still visible | Kept. **Projects get their own page** (instructions, agents, checks, Run, skills), not a settings sub-tab |

What we deliberately don't do, from round 1: no icon rail of modes (Folio), no browser-style tabs (Alloy),
no bottom drawer (Alloy), no second Run button anywhere (Folio).

## 2. The window

One window, three columns, one toolbar row. Windows caption buttons sit at the far right of the toolbar
(on macOS the traffic lights sit in the sidebar's top row instead).

```
┌─ sidebar 248 ─────────┬─ toolbar, 44 px, spans conversation and side panel ──────────────────────┐
│ ◆ ⌕ Search  Ctrl K  ✎ │ ◧ Title  ⎇ checkout ⌄        [▶ Run ⌄]  [>_]  [⋯]    —  ▢  ✕             │
│                       ├─────────────────────────────────────────┬────────────────────────────────┤
│ ▤ Desk              3 │ task strip: sticky, only rows that      │ side panel (optional)          │
│                       │ exist (Done when, Agents, Follow-up)    │                                │
│                       ├─────────────────────────────────────────┤                                │
│ machines              │                                         │ ┌ pane: Run output ──────────┐ │
│   projects            │ conversation timeline                   │ │                            │ │
│     threads           │ prose column ≤ 680 px, centered         │ └────────────────────────────┘ │
│                       │                                         │ ┌ pane: Terminal ────────────┐ │
│                       │ queue                                   │ │                            │ │
│ ◔ Usage  $14.20 today │ composer                                │ └────────────────────────────┘ │
│ ⚙ Settings            │                                         │                                │
└───────────────────────┴─────────────────────────────────────────┴────────────────────────────────┘
```

Why the toolbar spans the side panel: the Run control sits directly above the Run output it controls, and
opening or closing the panel never moves a toolbar button.

The **sidebar toggle `◧`** is the first thing in the toolbar, where T3 Code puts it, so it stays in the same
place whether the sidebar is shown or hidden (`Ctrl+B`). The sidebar's own top row holds the Mythra mark
`◆`, Search and New thread.

## 3. Primary navigation

### 3.1 The sidebar (the map)

```
┌──────────────────────────────────────┐
│ ◆  [⌕ Search or jump to…  Ctrl K] [✎]│  mark · palette · new thread
│                                      │
│ ▤ Desk                           (3) │  home; the badge counts what needs you
│                                      │
│ Studio · this PC                   + │  machine group (only with 2+ machines)
│ [mc] mythra-code             ✎    ⌄  │  project row: opens the project page; ✎ ⌄ on hover
│ ◌    Queue entries survive an e…  ●  │  thread: status · title · needs-you dot
│      ◌ Audit queue persistence       │  sub-agent, indented under its parent
│      · Write restart recovery…    ●  │
│ ◌    Update the queue docs       6m  │  launched by an agent: an ordinary thread
│ ◇    Prevent duplicate sends on…     │  task with 2 attempts: click to compare
│      ● [A] Codex gpt-6.3             │  attempt: glyph · letter · model
│      ● [B] Claude Opus 5.5           │
│ ·    Tray count includes child…  2h  │
│ [ar] agent-relay               ●  ›  │  folded project: needs-you dot, chevron shown
│                                      │
│ MacBook Pro · connected            + │
│ [mw] mythra-web                      │
│ ·    Pricing page copy            ●  │
├──────────────────────────────────────┤
│ ◔ Usage                $14.20 today  │  opens Usage
│ ⚙ Settings                    Ctrl , │  opens Settings
└──────────────────────────────────────┘
```

- **Ordering is stable.** Threads sort by creation, newest first, inside their project. Nothing reorders
  because an agent is busy; urgency is the Desk's job. (Settings › General offers "recent activity" for
  people who want T3's order.)
- **Glyph language** (same everywhere: sidebar, Desk, roster, follow-ups, palette):

  | Glyph | Meaning | Colour |
  | --- | --- | --- |
  | ● small dot, accent | needs you (approval, question, paid launch, held queue, delivery unknown) | accent, the only accent in the list |
  | ◌ turning arc | running, starting, checking, waiting on children | secondary text |
  | ● small dot, ink | ready to review (an unread Receipt) | primary text |
  | ✕ | failed check or failed run | negative |
  | ◷ | queued or follow-up scheduled | tertiary |
  | ◇ | a task with several attempts (its attempts carry their own glyphs) | tertiary |
  | · | idle, reviewed or kept | tertiary |

- **Edges:** the project monogram sits on the left edge and every thread glyph lines up under it, so
  titles start 34 px in and lose as little as possible to truncation. The fold chevron is on the right
  edge, shown on hover and whenever the project is folded.
- **Nesting:** sub-agents indent under their parent; attempts indent under their task with a letter tile.
  The two never look alike. A parent whose sub-agents are folded away shows `↳ 2` where its age would be.
- **Machines** appear as group headers only when a second machine is paired. Offline shows as
  "MacBook Pro · offline 3m"; its threads stay listed with their last known state.
- The **project row** opens the project page (section 11). Its `+` (on hover) starts a thread there.

### 3.2 Main views

Everything except the side panel opens in the main area. The sidebar stays.

| View | What it's for | How you get there |
| --- | --- | --- |
| New thread | Pick project and checkout, write the first message | `✎`, `Ctrl+N`, project `+` |
| Thread | The conversation | Sidebar row, Desk, palette |
| Desk | What needs you | Sidebar top row, `Ctrl+1` |
| Receipt | Judge an attempt, compare attempts, act | The run's landing row, Desk, a task row |
| Project | Configure a project (instructions, agents, checks, Run, skills) | Project row |
| New project | Guided setup | Machine group `+`, `Ctrl+Shift+N`, palette |
| Usage | Estimated cost, subscription limits, spending limits | Sidebar footer |
| Settings | App-wide settings, Providers, Agent Relay, Appearance | Sidebar footer, `Ctrl+,` |

**History.** Every view change is a history entry. `Alt+←` / `Alt+→` (macOS `⌘[` / `⌘]`) and the mouse
back button move through it. A composer draft survives leaving and coming back.

**Breadcrumbs** say where a nested view sits and are the visible way back:
`Queue entries survive an engine restart › Audit queue persistence` (a sub-agent opened full size),
`mythra-code › Prevent duplicate sends › Receipt`.

### 3.3 Keyboard model

Windows first; macOS swaps `Ctrl` for `⌘` unless noted. Every shortcut is listed in Settings › Keyboard
and shown in tooltips and in the palette.

| Keys | Action | Scope |
| --- | --- | --- |
| `Ctrl+K` | Command palette: go to anything, run any command | global |
| `Ctrl+N` / `Ctrl+Shift+N` | New thread (current project) / New project | global |
| `Ctrl+1` | Desk, with the first thing that needs you selected | global |
| `Alt+↑` / `Alt+↓` | Previous / next thread in the sidebar | global |
| `Alt+Shift+↑` / `Alt+Shift+↓` | Previous / next thread that needs you | global |
| `Alt+←` / `Alt+→` | Back / forward | global |
| `Ctrl+B` / `Ctrl+\` | Hide or show sidebar / side panel | global |
| `Ctrl+,` | Settings | global |
| `Enter` / `Shift+Enter` | Send, or queue while a run is active / new line | composer |
| `Ctrl+Enter` | Steer the running agent (when the provider can) | composer |
| `Ctrl+.` | Stop the agent's run, and its sub-agents | thread |
| `F5` / `Shift+F5` (macOS `⌘R` / `⇧⌘R`) | Run or restart / stop Run | thread |
| ``Ctrl+` `` | Show or hide the terminal | thread |
| `Ctrl+Shift+Space` | Dictate: hold to talk, tap to toggle | composer |
| `Ctrl+O` | Open this checkout in your editor | thread |
| `Ctrl+Enter` / `Ctrl+Backspace` | Primary answer (Allow once, Send answer) / Deny | focused request card |
| `j` `k` `Enter` `Space` | Move / open / expand in place | Desk, Agents roster |
| `←` `→`, `Ctrl+Enter`, `Ctrl+Backspace` | Pick attempt, Keep it, Discard it (confirms) | Receipt |
| `Esc` | Close the topmost transient (palette, menu, popover, peek). **Never stops anything.** | everywhere |

### 3.4 Command palette

`Ctrl+K`, or the search field at the top of the sidebar (that field is only the palette's visible door).

```
┌────────────────────────────────────────────────────────────────┐
│ ⌕ Jump to a thread, project or command…                        │
├────────────────────────────────────────────────────────────────┤
│ Needs you                                                      │
│   ● Write restart recovery tests · approve a command        ↵  │
│ Threads                                                        │
│   ◌ Queue entries survive an engine restart       mythra-code  │
│   ◇ Prevent duplicate sends on reconnect          mythra-code  │
│ Commands                                                       │
│   ▶ Run pnpm dev                                          F5   │
│   >_ Show terminal                                    Ctrl `   │
│   ✎ New thread in mythra-code                         Ctrl N   │
│ Settings                                                       │
│   Appearance · Providers · Agent Relay · Spending limits       │
└────────────────────────────────────────────────────────────────┘
```

Empty query shows Needs you, then recent threads. Typing filters all groups at once.

## 4. The thread

### 4.1 Layout

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Queue entries survive an engine restart   ⎇ queue-restart-A ⌄    [▶ Run ⌄]  [>_]  [⋯]  │  toolbar
├────────────────────────────────────────────────────────────────────────────────────────┤
│ Done when   ○ Held entries replay after a restart   ○ pnpm --filter core test queue    │  task strip
│ Agents      ◌ Audit queue persistence · Sonnet 5.5 · 3m    ● Write restart recovery…   │  (sticky)
│ Follow-up   ◷ Update the queue docs · when its checks pass                             │
├────────────────────────────────────────────────────────────────────────────────────────┤
│                               ┌────────────────────────────────────────────────────┐   │
│                               │ Make queue entries survive an engine restart. Have…│   │  you
│                               └────────────────────────────────────────────────────┘   │
│   ✳ Opus 5.5                                                                           │  agent prose
│   The queue lived only in the thread actor's memory, so a restart dropped held …       │
│   ▸ Worked 1m 42s · read 9 files · edited 2 · ran 3 commands                           │  condensed run
│   ↳ Delegated Audit queue persistence to Claude Sonnet 5.5 · read-only                 │  delegation
│   ↳ Delegated Write restart recovery tests to Codex gpt-6.3 · own worktree             │
│   ⤳ Launched Update the queue docs · follow up when its checks pass                    │  follow-up
│   ┌ ⛨ Write restart recovery tests wants to run a command ──────────────────────────┐  │  request card
│   │ pnpm --filter @mythra/core test restart-recovery                                │  │  (Folio, refined)
│   │ [Allow once]  [Allow for this thread]  [Deny]                        Details ›  │  │
│   └─────────────────────────────────────────────────────────────────────────────────┘  │
│   ◌ Working · 4m 12s                                                                   │  live status
├────────────────────────────────────────────────────────────────────────────────────────┤
│   Queued  1  Then check that the tray count updates after the restart.      ✎  ✕       │  queue
│   ┌─────────────────────────────────────────────────────────────────────────────────┐  │
│   │ Steer Opus or queue a follow-up…                                                │  │  composer
│   │ [+] [✳ Opus 5.5 ⌄] [⛨ Ask first ⌄] [▮▮▮ High ⌄]           [🎙] [■ Stop + 2] [↑]  │  │  (Folio, refined)
│   └─────────────────────────────────────────────────────────────────────────────────┘  │
│   ◎ Sees AGENTS.md, CLAUDE.md · 14 skills                      Claude Max subscription │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### 4.2 Toolbar

Left: the thread title (double-click renames), then the **checkout chip** `⎇ queue-restart-A ⌄`. The chip is
the home of everything about where the thread runs: path, branch, base, worktree or project folder, and
the commands **Open in editor** (`Ctrl+O`), Open in terminal app, Reveal in Explorer, Copy path.

Right, in this order: the **Run control**, the **terminal toggle**, and **⋯** (thread menu: rename, pin a
criterion, hand off, try another approach, open Receipt, archive). Nothing else lives in the toolbar.

### 4.3 Task strip

A sticky property list under the toolbar. Each row has a label, so nobody asks what the row is. Rows exist
only when they have content:

- **Done when**: pinned criteria with their status for this attempt (○ unverified, ✓ passed, ✕ failed,
  ghosted when stale). Click one for its evidence and versions. Pin from any message with its hover action.
- **Agents**: the sub-agent roster (section 6).
- **Follow-up**: threads this one launched and will check on (section 7).

Below 860 px of window height the strip folds into one line ("Done when 1 of 2 passed · Agents 2, 1 needs
you · Follow-up 1 waiting") that expands on click. The conversation keeps the height. When the
conversation is 900 px or wider, the row labels hang in the margin left of the prose column, so the items
line up with the prose and get its full width.

### 4.4 Timeline items

| Item | Shows | Expands to |
| --- | --- | --- |
| Your message | Right-aligned bubble | — |
| Agent prose | Provider glyph and model once per run, then text | — |
| Condensed run | `Worked 1m 42s · read 9 files · edited 2 · ran 3 commands` | The Work log: commands with output, edits with diffs, reads, searches |
| Delegation | `↳ Delegated <title> to <provider model> · <access>` | The brief |
| Launch | `⤳ Launched <title> · follow up <when>` | The brief and the follow-up rule |
| Request card | Approval, question, paid launch, Run control | Details (scope, cost source) |
| Wake | `2 agents finished` / `Follow-up: docs checks passed` | The inlined results |
| Landing | When a run ends: files, checks, flags, `Review` | Opens the Receipt |
| Live status | `◌ Working · 4m 12s`, `Waiting on 2 agents` (engine-reported) | — |

### 4.5 Composer (Folio's, refined)

Kept from Folio: the calm rounded field, `+` attach, model with provider glyph, permission, effort, mic,
round send button, and the line under it ("what this agent sees" left, billing source right).

Changed: provider glyphs are monochrome (the accent is reserved), every control is the same height and
icon size, the running state replaces nothing but adds **`■ Stop + 2`** (the spec's "Stop (and 2
children)") beside send, and the send button's tooltip and the placeholder say whether `Enter` sends or
queues. Voice shows its states in the field itself: recording (red dot, elapsed time, live level),
transcribing, error. It never auto-sends.

### 4.6 Queue

Queued sends sit directly above the composer, in order, each with edit, remove and drag to reorder. A
**held** entry shows what changed since it was queued (for example "model changed to Sonnet 5.5") with
Release, Edit, Remove. The queue's only home is here; the Desk shows a held queue as a "needs you" entry
that opens this spot.

## 5. The side panel: Run output, terminal, peeks

### 5.1 One panel, a stack of panes

The side panel is a vertical stack. Each pane has a header that names its content, so the panel never needs
tabs. Panes stack in a fixed order: **peek** (a sub-agent or launched thread) on top, then **Run output**,
then **Terminal(s)**. When a peek opens, the other panes fold to their 36 px headers at the bottom; click a
folded header to expand it again.

```
 Run only                     Run + terminal               Peek (agent) + folded panes
┌──────────────────────┐     ┌──────────────────────┐     ┌──────────────────────┐
│ Run output · pnpm dev│     │ Run output · pnpm dev│     │ ↳ Audit queue persis…│
│ ● Running 4:12   ⧉  ⌄│     │ ● Running 4:12   ⧉  ⌄│     │ Sonnet 5.5 · read-on…│
│                      │     │ [engine] listening … │     │ ⤢ open full size   ✕ │
│ [engine] listening … │     │ ➜ http://localhost:  │     │                      │
│ [web] VITE ready     │     │   5173 ← clickable   │     │  child timeline      │
│ ➜ http://localhost:  │     ├══════ drag ══════════┤     │                      │
│   5173 ← clickable   │     │ Terminal · PowerShell│     │                      │
│ [web] hmr update …   │     │ +  ✕                 │     │  its own composer    │
│                      │     │ PS …\queue-restart-A>│     ├──────────────────────┤
│                      │     │ git status -sb       │     │ ▸ Run output  ● 4:12 │
│                      │     │                      │     │ ▸ Terminal           │
│                      │     │                      │     │                      │
└──────────────────────┘     └──────────────────────┘     └──────────────────────┘
```

### 5.2 Exactly one Run control

It lives in the toolbar, right side, first. It is the only place that starts, stops or restarts Run.

| State | The control reads | Click | Menu `⌄` |
| --- | --- | --- | --- |
| Not set up | `▶ Run` | Opens setup: command, Before each run, Find run command | — |
| Idle | `▶ Run` | Starts Run, opens the Run output pane | Edit commands, Find run command |
| Preparing | `◌ Preparing` `■` | Shows output | Stop |
| Running | `● Running` `■` `⌄` | Shows or hides output | Restart, Stop, Open localhost:5173, Edit commands |
| Exited | `▶ Run` plus "exited 1" in the pane | Starts again | — |
| Agent asked to start it | `▶ Run` (unchanged) | — | The request is a card in the timeline |

The Run output pane header has only **Copy**, **Clear** and **Hide** (Run keeps going). It has no Stop,
Restart or Run button, on purpose. Links in output are clickable: URLs open in the browser, `file:line:col`
opens your editor.

### 5.3 Terminal

`>_` in the toolbar or ``Ctrl+` `` shows or hides the terminal pane. It runs your shell in the thread's
checkout. `+` in its header adds another terminal (they stack); `✕` closes that shell. Same clickable links
as Run output. Agents' own commands never show here; they're in the Work log.

### 5.4 The conversation is protected

- The side panel opens at `clamp(400px, 34vw, 560px)` and is resizable between 360 px and half the window.
- **The conversation area never gets narrower than 520 px.** If a panel would push it below that, the
  sidebar slides away first (it comes back on hover at the left edge, or with `Ctrl+B`), and it returns when
  the panel closes.
- The prose column is capped at 680 px, so on wide screens the panel costs the conversation nothing.
- Panel width is remembered per pane type (terminals tend to be wider than a peek).

## 6. Managed sub-agents

- **Roster** (task strip, row "Agents"): one item per sub-agent: status glyph, title, model, elapsed or
  "needs you". Isolation, access and billing are in its hover card and its header, not printed on every
  chip. More than three items fold to "6 agents · 3 running · 1 needs you ⌄". `j`/`k` move across it.
- **Open**: click an item to **peek** at it in the side panel (parent stays visible). `Ctrl+click`, or
  `⤢` in the peek header, opens it full size in the main view.
- **In the child**: breadcrumb `Parent › Child`, a banner "Delegated by *Queue entries survive an engine
  restart* · depth 1 of 2 · read-only · shared checkout · Show brief", the full timeline, and its own
  composer (steer, queue, stop).
- **Return**: `Esc` closes a peek; from full size, the parent crumb or `Alt+←`.
- **Stop**: the parent's composer Stop reads `■ Stop + 2` and stops the subtree. A child's own Stop stops
  only that child and its children.
- **Paid launch**: a request card in the parent with cost source, price hint, budget headroom, isolation and
  "Approve all from this run". Also on the Desk.
- **A child's approval** shows in three places, as the spec requires, each with a reason: the parent's
  timeline (labelled with the child's name), the child's timeline, and the Desk. Answering one answers all.
  The screen never shows it twice: while the child is peeked beside its parent, the parent's copy folds to
  one line, "● Write restart recovery tests wants to run a command. Answer it in the panel. →".

## 7. Follow-ups (agent-launched threads)

An agent can start a new top-level thread in the same project and promise to check on it. Mythra holds the
promise and wakes the launching thread at the right moment.

- **Launching thread:** a `⤳ Launched` row in the timeline at the moment it happened, and a **Follow-up**
  row in the task strip while the promise is open: `◷ Update the queue docs · when its checks pass ·
  waiting (running 6m)`. When it fires, a wake row records the wake turn: "Follow-up: *Update the queue
  docs* landed with its checks passing. Opus read its Receipt."
- **Launched thread:** an ordinary thread in the sidebar, with a two-line banner: "Launched by *Queue
  entries survive an engine restart*" over "Opus 5.5 follows up when this thread's checks pass", and
  Cancel follow-up on the right. Once it fires, the second line moves to the past tense: "Opus 5.5
  followed up at 10:49, when this thread's checks passed."
- **Words:** a follow-up *waits*, *fires* and *wakes* a thread. It is never "kept": Keep means merge, on
  the Receipt, and one word carries one meaning.
- **When it fires** (the moment rule 8 asks for): the launched thread's live line becomes a landing card
  (Run finished · `pnpm check` passed · files · Review), its tick draws and one green sheen crosses it; a
  row records "Mythra woke Opus 5.5 … with this Receipt". In the same instant the parent's
  Follow-up row turns into a green tick ("checks passed · Opus woke at 10:49"), its timeline gains the
  wake row, the sidebar glyph changes from the running arc to the ink review dot, and the Desk moves the
  thread out of Running. One engine event, shown everywhere that thread appears and nowhere else.
- **Desk:** a **Follow-ups** section after Running lists every open promise (who, on what, when, state). A
  follow-up that can't wake (spending limit, parent busy and not steerable) moves to **Needs you**.
- **Policy** lives in Project › Agents: allow launches, default wake ("when it finishes", "in 30 min",
  "when its checks pass"), and how many open follow-ups a thread may hold.

## 8. Approvals and questions while you're in another thread

1. **The sidebar row** of that thread (and its parent, if it's a sub-agent) gets the accent dot.
2. **The Desk badge** goes up by one, with a single soft pulse. No looping animation, no toast.
3. **If the window isn't focused**: an OS notification and the tray count.
4. **To answer**: `Ctrl+1` opens the Desk with that request expanded and focused. `Ctrl+Enter` allows once,
   `Ctrl+Backspace` denies, or click. The Desk moves to the next item.
5. **To go back**: `Alt+←` returns you to the thread you were in, draft intact.

The request itself never appears anywhere new: only in its thread (and parent) and on the Desk.

## 9. The Desk

```
┌────────────────────────────────────────────────────────────────────────────────┐
│ Desk                                                          All machines ⌄   │
│ 3 need you · 1 failed check · 2 to review · 5 running · 1 follow-up            │
│                                                                                │
│ Needs you                                                                      │
│ ┌────────────────────────────────────────────────────────────────────────────┐ │  selected row
│ │ ● Write restart recovery tests · approve a command        mythra-code   2m │ │  expands in place:
│ │   pnpm --filter @mythra/core test restart-recovery                         │ │  answer it here
│ │   [Allow once ⌃↵]  [Allow for this thread]  [Deny ⌃⌫]      Open thread →   │ │
│ └────────────────────────────────────────────────────────────────────────────┘ │
│   ● Pricing page copy · question: highlight Pro or Team?      mythra-web    6m │
│   ● Benchmark tokenizer · paid launch, GPT-6.3 API key        agent-relay   1m │
│ Failed checks                                                                  │
│   ✕ Skill digest mismatch on Windows paths · 2 of 214 failed  agent-relay  14m │
│ Ready to review                                                                │
│   ● Prevent duplicate sends · A passed · B removed a test     mythra-code   9m │
│   ● Tray count includes children · checks passed              mythra-code   1h │
│ Running                                                                        │
│   ◌ Queue entries survive an engine restart · 2 agents        mythra-code   4m │
│      ↳ Audit queue persistence · Sonnet 5.5                                 3m │
│   ◌ Hand-off briefing excerpts · gpt-6.3                      mythra-code   9m │
│ Follow-ups                                                                     │
│   ◷ Queue entries… → Update the queue docs · when its checks pass · waiting    │
│                                                                                │
│ j k move · Enter open · Space expand · Ctrl+Enter answer                       │
└────────────────────────────────────────────────────────────────────────────────┘
```

Buckets in the spec's order, oldest first inside each. A section with nothing in it disappears. With
nothing at all that needs you, the Desk says so plainly and shows what's running.

## 10. Receipts

- **Home:** the Receipt is a main view that belongs to a task. One task, one Receipt view, with a column per
  attempt.
- **Ways in:** the landing row at the end of a run ("Review"), a Desk row in Failed checks or Ready to
  review, or the task row of a multi-attempt task in the sidebar.
- **Compare:** evidence is a matrix. Columns are Base, then each attempt. Rows are what Mythra observed
  (each criterion, each check, risk flags, files changed). A separate band at the bottom, labelled "Agent
  says", holds each attempt's own report. Stale results are drawn ghosted, with the reason and a Re-run.
- **Act:** a sticky action bar names the attempt it acts on: `Keep A`, Request changes, Try another
  approach, Hand off, and `Discard A` set apart on the right. Selecting column B relabels the bar.
- **Freshness:** each attempt's header has one state line, "Fresh · ran on the current files" or
  "Stale · send.ts changed 2m ago" with **Re-run checks** under it. Re-running streams the cells back in;
  each tick draws as its check passes and a green sheen crosses the column once.
- **After Keep:** the bar becomes a record ("✓ Kept A · merged into main 4f2a91c"), an **Undo** that
  reverts the merge commit until main moves on, and what happened to the other attempt ("B is archived
  with its worktree for 7 days"). Nothing on the bar can act on an attempt that's already merged.
- **Diff:** under the matrix, the selected attempt's files, one diff open at a time.

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Prevent duplicate sends on reconnect                             base main · 82d10ea   │
│ Done when  One provider call after reconnect · pnpm test -- dedupe                     │
│                                                                                        │
│               Base           A · Codex gpt-6.3          B · Claude Opus 5.5            │
│ Reproduce     ✕ 2 sends      ✓ 1 send                   ✓ 1 send · test removed        │
│ Typecheck     —              ✓ exit 0                   ✓ exit 0                       │
│ Unit suite    —              ✓ 214 passed               ░ 213 passed (stale)           │
│ Statement     —              ○ unverified  Sign off     ○ unverified                   │
│ Risk          —              none                       ⚑ test removed                 │
│ Files         —              2 files  +41 −8            3 files  +22 −31               │
│ ┄ Agent says ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄ │
│               —              "Added an in-flight…"      "Removed the flaky…"           │
│                                                                                        │
│ Files in A   packages/client/src/send.ts +28 −6 · send.test.ts +13 −2                  │
│ ┌ diff ──────────────────────────────────────────────────────────────────────────────┐ │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ Attempt A  [Keep A ⌃↵] [Request changes] [Try another approach] [Hand off]  Discard A  │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

## 11. Projects are first-class

### 11.1 The project page

Click a project row. The page has a section list on its left edge, titled with the project, so it's clear
what the sections configure. The same sections are the steps of the setup flow, so there's one model to
learn.

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ mythra-code                                                           Run setup again  │
│ C:\dev\mythra-code · Studio · Git · trusted                                            │
│ ┌────────────────┐ ┌──────────────────────────────────────────────────────────────────┐│
│ │ Instructions   │ │ Instructions                                                     ││
│ │ Agents         │ │ Layers, lowest first. The global layer comes from Agent Relay.   ││
│ │ Checks and Run │ │   Global   ~\.claude\CLAUDE.md · AGENTS.md      read-only, Relay ││
│ │ Skills         │ │   Project  AGENTS.md ← CLAUDE.md imports it    [✓] Keep in sync  ││
│ │ Worktrees      │ │   Local    CLAUDE.local.md (not committed)                       ││
│ │ General        │ │ ┌ AGENTS.md · Edit · Open ─────────────────────────────────┐     ││
│ └────────────────┘ │ │ # Rules for agents working on Mythra Code 2.0 …          │     ││
│                    │ └──────────────────────────────────────────────────────────┘     ││
│                    │ Loaded by: Claude Code ✓ native   Codex ✓ native                 ││
│                    │                                                                  ││
│                    └──────────────────────────────────────────────────────────────────┘│
└────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Instructions:** the layers (global from Relay, read-only; project AGENTS.md and CLAUDE.md; local), which
  provider loads each one and how (native or injected), an editor for the selected file, and **Keep
  CLAUDE.md and AGENTS.md in sync** (CLAUDE.md becomes a one-line import of AGENTS.md).
- **Agents:** a role table (Main, Reviewer, Tests, plus your own): provider, model, effort, access. Then
  default permission mode, sub-agent policy (paid launches ask or notify, depth, fan-out), follow-up policy,
  and **presets** to share all of it between projects.
- **Checks and Run:** approved checks (name, command, kind, timeout, state), suggested ones to accept, the
  Run command, "Before each run", and "Before each worktree". **The Run control's setup popover edits the
  same fields; this page is their home.**
- **Skills:** which skills this project enables, per provider, with origin; duplicates are errors.
- **Worktrees:** managed worktrees with branch, owner thread, disk use; clean up.
- **General:** name, path, machine, trust, remove.

### 11.2 New project (guided setup)

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ New project on Studio                                                                  │
│ ┌──────────────────┐ ┌───────────────────────────────────────────────────────────────┐ │
│ │ ✓ Folder         │ │ Checks and Run                                                │ │
│ │ ✓ Instructions   │ │ Mythra found these in package.json. It runs approved checks   │ │
│ │ ✓ Agents         │ │ itself after every run.                                       │ │
│ │ ● Checks and Run │ │  [✓] pnpm check        all checks        90 s                 │ │
│ │ ○ Skills         │ │  [✓] pnpm typecheck    types             60 s                 │ │
│ │                  │ │  [ ] pnpm test:live    paid, opt-in      —                    │ │
│ │                  │ │ Run          [pnpm dev                    ]  Find run command │ │
│ │                  │ │ Before each  [pnpm install --frozen-lockfile]                 │ │
│ │                  │ │                                                               │ │
│ │                  │ │                                                               │ │
│ └──────────────────┘ └───────────────────────────────────────────────────────────────┘ │
│                                       Skip this step       [Back]  [Continue]          │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

Steps: **Folder** (open existing, clone a Git URL, or create empty; machine; trust) → **Instructions**
(found files, or draft an AGENTS.md with a cheap model, read-only; sync with CLAUDE.md) → **Agents** (roles
and permission, or a preset) → **Checks and Run** (detected, accept or edit) → **Skills** (from Relay,
per provider). Every step is pre-filled from what Mythra detected, can be skipped, and is reachable from the
step list. The last step ends on "Start the first thread". The project page has the same sections, so
re-running setup is just editing.

## 12. Settings, Usage, Agent Relay, "What this agent sees"

- **Settings** (main view, section list on its left): General · Appearance · Providers · Agent Relay ·
  Machines · Voice · Keyboard.
  - **Appearance:** mode (System, Light, Dark), theme (Mythra, Stone, Slate, Contrast), accent colour
    (seven presets, none on a status hue, so "needs you" never looks like "passed" or "failed"), UI font,
    code font, conversation text size, density, motion. A live preview of a real thread sits beside the
    controls, and every change applies to the whole window as you make it.
  - **Providers:** each provider's install, version, auth source and billing label, models, defaults, and
    errors such as ambiguous billing.
  - **Agent Relay:** Relay status as four separate facts (configured, helper present, skills deployed, last
    known sync), **Sync now**, the per-provider **Isolated** switch, and **What this agent sees**: pick a
    project and provider, see every instruction file and skill that provider will load, with origin,
    and duplicates as errors.
- **"What this agent sees" in the composer:** the line under the composer is a one-line summary for this
  thread ("Sees AGENTS.md, CLAUDE.md · 14 skills", or "1 duplicate skill" in red). Clicking it opens a
  popover with the list and "Open in Settings". The full view has one home: Settings › Agent Relay.
- **Usage** (main view from the sidebar footer): period (Today, 7 days, 30 days, This month), estimated
  API cost, a daily chart, subscription limits from the providers, a table grouped by provider, model,
  project or thread, and **Spending limits** (their only home; held runs show on the Desk).
- **Machines:** group headers in the sidebar (status), Settings › Machines (pairing, engine, disk budget).

## 13. Layout at the three sizes

| | 1280 × 800 | 1440 × 900 | 1920 × 1080 |
| --- | --- | --- | --- |
| Sidebar | 248 | 248 | 248 |
| Side panel default | 435 | 490 | 560 (cap) |
| Conversation area with panel | 597 | 702 | 1112 |
| Prose column | 557 | 662 | 680 (cap, centered) |
| Task strip | folded to one line | full rows | full rows |
| New-thread mark | 96 px | 128 px | 160 px |
| Desk, Usage, Settings content | full width of main area | max 920, centered | max 920, centered |
| Receipt | matrix + diff stacked | same | matrix + diff, wider columns |

```
 1280 × 800, Run open        1440 × 900, Run + terminal      1920 × 1080, peek + Run
┌────┬─────────┬──────┐     ┌────┬───────────┬──────┐       ┌────┬───────────────┬───────┐
│side│conv.    │Run   │     │side│conv.      │Run   │       │side│conv.          │peek   │
│bar │557      │435   │     │bar │662        │──────│       │bar │680 col,       │───────│
│248 │         │      │     │248 │           │Term  │       │248 │centered       │▸ Run  │
│    │         │      │     │    │           │      │       │    │               │       │
└────┴─────────┴──────┘     └────┴───────────┴──────┘       └────┴───────────────┴───────┘
```

Widen the panel past the 520 px rule at 1280 and the sidebar slides away; the conversation never becomes a
strip.

## 14. One home per element

| Element | Home | Why there | Other doors (they only open the home) |
| --- | --- | --- | --- |
| Projects, threads, sub-agents, attempts | Sidebar | The stable map | Palette |
| What needs you | Desk | One ordered queue across machines | Sidebar dots, Desk badge, OS notification |
| A request (approval, question, launch) | Its thread's timeline (and the parent's, for a child) + Desk | Context where it happened, queue to triage | — |
| Done when criteria | Task strip, row "Done when" | Always visible while you work | Pin from any message |
| Sub-agent roster | Task strip, row "Agents" | Always visible while the parent runs | — |
| Follow-ups | Task strip, row "Follow-up" + launched thread's banner + Desk section | Both threads and the queue, as Morgan asked | Wake row in the parent's timeline when it fires |
| Queue | Above the composer | Where you type the next message | Desk entry for a held queue |
| Run (start, stop, restart) | Toolbar Run control (Stop is its segment; the caret menu never repeats it) | One control, above its output | `F5`, palette |
| Run output | Side panel pane | Beside the chat, never below it | Run control |
| Run commands and checks | Project › Checks and Run | Project configuration | Run control's setup popover |
| Terminal | Side panel pane | Same | Toolbar `>_`, ``Ctrl+` `` |
| Checkout details, open in editor | Toolbar checkout chip | It's about where the thread runs | `Ctrl+O` |
| Receipt and its actions | Receipt view | Every action starts from evidence | Landing row, Desk, task row |
| Instructions, agent roles, skills | Project page | First-class, per project | Setup flow uses the same sections |
| What this agent sees | Settings › Agent Relay | Combines Relay, global and project inputs | Composer summary line (popover) |
| Relay status, Isolated switch | Settings › Agent Relay | App-wide | — |
| Providers | Settings › Providers | App-wide | Model picker "Manage providers" |
| Appearance | Settings › Appearance | App-wide | Palette |
| Usage and spending limits | Usage view | Cost next to its limits | Sidebar footer, Desk (held runs) |
| Machines | Sidebar group headers (status) + Settings › Machines (setup) | Status where you navigate, setup once | — |
| New thread | Main view | Full width for a first message | `✎`, `Ctrl+N`, project `+` |
| New project | Setup flow | Guided, then the project page | Machine `+`, `Ctrl+Shift+N` |
