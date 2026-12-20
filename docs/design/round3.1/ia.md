# Information architecture (round 3.1)

Round 3.1 is a focused revision of round 3 after Morgan's rules 17 to 21 (`../feedback.md`) and
decision 0006 (`../../decisions/0006-subagent-approvals-go-to-the-parent.md`). The sidebar, the colours,
the type, the composer, the Desk, the Receipt, the project page, Settings and Appearance and the motion
system stay as round 3 made them (`../round3/ia.md`, `../round3/system.md`). Three things changed:

1. **Nothing about a sub-agent asks you anything.** Its thread's agent answers it.
2. **Nothing sits between the toolbar and the conversation.** The strip is gone; what it carried lives
   where it happened, or one click away.
3. **No mystery panel.** Sub-agents open in the main window. Run and Terminal open in a drawer under the
   conversation, only when you ask. The right side belongs to one labelled panel, **Agents**.

Section 13 is the index of homes. If something isn't there, it doesn't exist.

## 0. The direction in six lines

- **The sidebar is the map** of threads: New thread, Desk, Add project, then machine › project › thread.
- **The conversation is the work.** Nothing sits above it; it keeps at least 520 px of width.
- **Sub-agents are threads.** One opens in the main window, pushed over its thread, with a **Back to
  <thread>** button always in view (Esc, Alt+←).
- **Agents** is the one panel: every sub-agent at work, grouped by the thread that started it. It is for
  watching and jumping, never for approving, and it stays open or hidden as you left it.
- **Run and Terminal** are a drawer under the conversation. They appear only when you ask, and they
  take height, never the conversation's width.
- **The Desk is what needs you**, and only a thread's own agent can need you.

## 1. What was removed or moved, and why

| # | Round 3 | Round 3.1 | Why (rule) |
| --- | --- | --- | --- |
| 1 | A sub-agent's request card in the parent thread, or in the panel while the agent was open there, with a locator line in the parent | **Gone.** The thread's agent (Opus) answers its agents' requests within its own access. The conversation keeps one quiet line: "Opus answered 5 requests from them: 4 allowed, 1 denied"; unfolding the record lists each one. Each agent's own thread shows what Opus allowed or denied for it, where it happened | 17, decision 0006 |
| 2 | Sub-agent requests on the Desk, in the Desk count, as sidebar dots and in the tray | **Gone.** "Needs you" holds only a thread agent's own requests and questions. The sample thread that counted child requests in the tray now counts only what needs you | 17 |
| 3 | The strip under the toolbar: Done when · Agents · Follow-up | **Removed.** Done when and the follow-up hang under your message, where you set them. Agents is a record where Opus started them, plus the Agents panel. The details and their actions (Re-run, Sign off, Add a criterion, Start the follow-up now, Edit, Cancel) are one click away: the thread's title opens **About this thread** | 18 |
| 4 | One right panel that showed Run output, a terminal or a sub-agent | **Split by purpose.** A sub-agent opens in the main window. Run and Terminal are a drawer under the conversation. The right side holds only the Agents panel | 19, 20, 21 |
| 5 | The open thread's sub-agents nested in the sidebar | The sidebar nests **only the sub-agent you are viewing**, under its thread, so the map shows where you are. Twelve agents would swamp the map; the Agents panel lists them | 14, 21 |
| 6 | Ctrl+\ toggled the panel | **Ctrl+Shift+A** shows or hides Agents. **Ctrl+J** shows or hides Run and Terminal, the key T3 Code and VS Code use for their bottom panel | 7, 21 |
| 7 | The thread menu had "Pin a Done-when…" and "Launch a follow-up…" | Both moved into About this thread, next to what they change | 2 |
| 8 | A finished sub-agent wore the green "passed" circle, a stopped one the red ⊗ | A quiet grey ✓ and a grey ■. An agent finishing is not a check passing, and ten green circles were noise | 1, 5 |
| 9 | A sub-agent's access chip offered every level | "Same as Opus" or "Read only": a sub-agent never gets more access than its thread | 0006 |
| 10 | The record said "1 needs you" when a sub-agent asked | Agent states are **working, waiting, queued, done, stopped**, the same words in the record, the panel, the palette and About this thread | 3, 17 |

What did not change, on purpose: the Run control ("● Running 4:13 ■ ⌄") and its one home, Folio's
composer and request card (now only ever for the thread's own agent), the Desk's sections, the Receipt,
the project page, Settings, and the glyph language for threads and checks.

## 2. The simplification audit (the thread)

Round 3's audit stands for the sidebar, Desk, Receipt, project page, setup, Settings and Usage
(`../round3/ia.md` §2). The thread changed:

| Element | Verdict |
| --- | --- |
| Sidebar toggle | Kept (Ctrl+B) |
| Crumb "project / thread" | Kept. The title is now a button that opens **About this thread**. When the sidebar is open and the toolbar is laptop-sized (1100 px or less), the project name gives way: the sidebar shows it right above the thread, and the title and branch keep their words |
| Checkout chip | Kept |
| Run control | Kept in a thread's toolbar. A sub-agent's toolbar has none: Run is its thread's app |
| Terminal toggle | Kept; it opens the drawer on a terminal |
| ⋯ menu | Rename, Fork, Copy link, Export, Archive. A sub-agent's: Stop this agent, Copy link, Export |
| **Agents** button | New, last in the toolbar on every page, above the panel it opens, with the live count |
| Strip | **Removed** (§1, row 3) |
| Done when and Follow-up | A footnote under your message: labels in grey, one line per criterion with its glyph |
| "Worked for 2m 40s" | Kept |
| "Started 12 agents" | One record per turn that started agents, folded to two lines: the states, and who answered their requests. Unfolded: one row per agent (opens it) and the requests Opus answered |
| Request card | Kept for the thread's own agent only |
| Live line | Kept: "Waiting on 6 agents · 3m 12s" |
| Queue row, composer | Kept |

## 3. The window

```
┌ sidebar 256 ─────────┬ toolbar 44: ◧ Queue entries survive an engine restart ⌄  ⎇ queue-restart-A ⌄ [● Running 4:13 ■ ⌄] >_ ⋯ │ ⧉ Agents 10 ─ ▢ ✕ ┐
│ ◆ Mythra Code      ⌕ ├───────────────────────────────────────────────────────────────┬───────────────────────────────────┤
│ ✎ New thread         │                                   your message                │ Agents  7 working · 1 waiting · … │
│ ▤ Desk             2 │                Done when ✓ pnpm … test queue passes            │ ◆ Queue entries survive an engi…  │
│ ⊕ Add project        │                          ○ Held queue entries replay after …   │ ◌ Write restart recovery tests 3m │
│                      │                Follow-up ◷ Update the queue docs starts when … │   ⬡ gpt-6.3 · Running pnpm vit…   │
│ Studio  this PC      │  › Worked for 2m 40s · read 9 files, 2 edits, 2 commands       │ ◷ Crash during a store write  1m  │
│ ◆ mythra-code        │  the reply …                                                   │   ⬡ gpt-6.3 · Waiting for Opus    │
│ ◌ Queue entries…  4m │  › Started 12 agents · 3 working · 1 waiting · 2 queued · …    │ › 5 done · 1 stopped              │
│ ◷ Update the q…   6m │    ⛉ Opus answered 5 requests from them: 4 allowed, 1 denied   │                                   │
│ …                    │  ◌ Waiting on 6 agents · 3m 12s                                │ ◆ Hand-off briefing excerpts      │
│                      │  queue row · composer                                          │ ◌ Find the last three turns   4m  │
│                      ├────────────────────────────────────────────────────────────────┤ …                                 │
│ ◔ Usage $14.20 today │ drawer, when asked: ● Run pnpm dev │ >_ Terminal PowerShell │ + ⌄ │                                   │
│ ⚙ Settings           │ output …                                                       │                                   │
└──────────────────────┴────────────────────────────────────────────────────────────────┴───────────────────────────────────┘
```

- The **toolbar** spans the conversation and the Agents panel, so showing or hiding the panel never moves
  a toolbar button. The Agents button sits at its end, above the panel.
- The **Agents panel** is docked on the right, full height under the toolbar.
- The **drawer** belongs to the conversation: it spans the conversation's width (not the sidebar's, not
  the panel's), and the composer rides up with it.
- **Layers** (Settings, a project's page, Add project) cover the main area, the panel included.

### Layout at each size

| | 1024 × 700 | 1280 × 800 | 1440 × 900 | 1920 × 1080 |
| --- | --- | --- | --- | --- |
| Sidebar | steps aside while Agents is open | 256 | 256 | 256 |
| Agents panel (21% of the width, 280 to 336) | 280 | 280 | 302 | 336 |
| Main area with Agents open | 744 | 744 | 882 | 1328 |
| Main area with Agents hidden | 768 | 1024 | 1184 | 1664 |
| Conversation column (720 of text, centred) | 724 | 724 | 768 | 768 |
| Drawer, default height (32% of the height, 200 to 360) | 224 | 256 | 288 | 346 |

Rules that keep the conversation from becoming a strip (rule 4):

1. If sidebar + 520 + Agents is wider than the window, the sidebar steps aside. Its toggle brings it back
   as a peek over the content.
2. If 520 + Agents is wider than the window (below 800 px), the panel lies over the conversation with a
   shadow instead of pushing it, and clicking a row closes it so the agent's thread is in view.
3. The drawer never takes width. It takes height, from 160 px to 70% of the main area, by its top edge.

Every edge is draggable: the sidebar from 220 to 360 px, Agents from 260 to 420 px, the drawer from 160
px to 70% of the height. Nothing animates while you drag.

## 4. The sidebar

```
◆ Mythra Code                    ⌕
✎ New thread
▤ Desk                           2      the count is the only accent here
⊕ Add project

Studio  this PC
◆ mythra-code                 + ⚙
◌ Queue entries survive an e…  4m       the thread of the sub-agent you are viewing reads in ink
  ◌ Write restart recovery tests        the sub-agent you are viewing, the one filled row
◷ Update the queue docs        6m
● Prevent duplicate sends o…   7m
```

**Glyphs** for threads and checks are round 3's. Sub-agents use the same marks for working (◌) and for
waiting or queued (◷); done and stopped are grey (✓, ■), because an agent finishing is not a check
passing:

| Glyph | Meaning | Colour |
| --- | --- | --- |
| ● dot | needs you (a thread's own agent asks) | accent, the only accent in any list |
| ◌ turning arc | working, or waiting on its agents | secondary |
| ● dot | ready to review | ink |
| ⊗ | a check or a run failed | negative |
| ✓ in a circle | a check passed | positive |
| ◷ | queued, a follow-up waiting, or a sub-agent waiting for its thread's agent | tertiary |
| ○ | a statement nobody has proven yet | tertiary |
| ✓ | a sub-agent is done | tertiary |
| ■ | a sub-agent was stopped | tertiary |

## 5. The thread

**Toolbar.** Sidebar toggle · crumb (project / **title ⌄**) · checkout chip · Run control · terminal ·
⋯ · | · **Agents 10**.

**The Run control** is round 3's, with every state ([round 3, §5](../round3/ia.md#5-the-thread)). Its main part shows or hides the drawer's Run tab;
starting a run opens the drawer on Run if it is closed, and leaves an open drawer on the tab you chose.

**The timeline:**

1. Your message, and under it, like a footnote, what you set with it: **Done when** (one line per
   criterion with its glyph) and the **Follow-up** (its title, a link, and when it starts).
2. "Worked for 2m 40s · read 9 files, 2 edits, 2 commands" (the log opens under it), then the reply.
3. **The agents record**, where Opus started them, folded to two lines:
   `› Started 12 agents · 3 working · 1 waiting · 2 queued · 5 done · 1 stopped`
   `  ⛉ Opus answered 5 requests from them: 4 allowed, 1 denied`
   Unfolded: one row per agent (glyph, name, model, time or state; click opens it), then "Requests Opus
   answered", one line each with the command, the agent and the time.
4. The thread agent's own request card, when Opus itself needs you (Folio's lineage: why, the exact
   command and where it runs, Allow once, Allow for this thread, Deny, Details).
5. Records ("Allowed once: … 10:47"), checks, the landing card, and the live line ("Waiting on 6 agents ·
   3m 12s").

**About this thread** (click the title): Done when with each criterion, how it was proven, Re-run, Sign
off and Add a criterion; Agents ("12 started · up to 4 at once", their states, "They ask Opus, never
you", and Show agents or Find in conversation); Follow-up with Open, Start now, Edit and Cancel. A thread
with none of these says what each is in one line and offers to add it.

**The composer** and **New thread** are round 3's.

## 6. A sub-agent's thread (rule 20)

Click an agent's row (in the Agents panel, in the record, in the palette) and it opens **in the main
window**, pushed over its thread:

- **The toolbar** shows **← Queue entries survive an engine restart**, a bordered button named after
  where it goes, always visible, then the agent's title (which opens **About this agent**: started by,
  model and billing, where it works, its access). Esc and Alt+← go back too. If the thread needs you,
  the back button carries its dot.
- **The sidebar** nests the agent under its thread; **the Agents panel** selects its row.
- **The conversation**: "Opus started this agent for <thread> · 10:43"; the brief, as a bubble from
  Opus; its work log and what it says; what Opus allowed or denied for it, where it happened ("Opus
  denied `git push origin queue-restart-tests`: Pushing is for you to decide."); and the live line
  ("Running pnpm vitest run queue-restart · 3m 08s", or "Waiting for Opus").
- **The composer** steers it: "Queue a message for this agent", its model chip, and "Asks Opus" as its
  access. Stop (Ctrl+.) stops this agent only.
- **Its toolbar** has the checkout chip and a terminal (in the drawer, which has no Run tab here), but no
  Run control: Run is the thread's app.

**Back** returns to the thread at the same scroll position. The row you came from glows once, and
keyboard focus lands on what opened the agent (its row in the panel, or its place in the record). Back
always goes to the agent's own thread; Alt+← retraces where you have been.

## 7. The Agents panel (rule 21)

**One purpose, one label:** every sub-agent at work, by the thread that started it.

- **Header:** "Agents" and the totals: "7 working · 1 waiting · 2 queued".
- **Groups,** one per thread with agents, in sidebar order. The header is the project tile and the
  thread's title (and the machine, if it isn't this PC); it opens the thread. The group of the thread
  you are in reads in ink.
- **Rows,** two lines: the state glyph, the name and how long it has run ("3m", coarse, so ten rows
  don't tick every second); then the provider's icon, the model, and what it is doing now, in one line
  ("Editing store/migrate.ts", "Waiting for Opus", "Queued"). A row opens the agent's thread (§6).
- **Done and stopped agents** fold into one line per group, "5 done · 1 stopped"; unfolded, one line
  each with how long it took. A group whose agents have all finished stays, folded, until its thread
  lands, then leaves.
- **Never approvals.** No request, no button that answers anything, and never the accent colour. An
  agent that asked its thread's agent says "Waiting for Opus".
- **Empty:** "No agents are working. When a thread starts sub-agents, each one shows up here while it
  works. Click one to open its thread."

**Show and hide.** One button, **Agents**, at the end of the toolbar on every page, with a live count
of agents at work (working, waiting or queued); pressed while the panel is open. Ctrl+Shift+A does the
same, and the palette has "Show agents" and an Agents group. The panel stays open or hidden as you left
it, across threads and restarts. It starts hidden; the count tells you when agents are at work. (The
prototype starts it open, as if you had opened it before; `?agents=0` hides it.)

**Docked, not floating.** A floating window over the conversation would cover what you are reading and
need moving; a second OS window gets lost behind the app and across monitors. Docked, it never covers
the conversation or the composer, it is always in the same place, and it behaves like the sidebar:
slides in from its edge while the conversation re-centres. Only below 800 px wide does it lie over the
conversation.

**Calm at scale.** Twelve agents in one thread, ten at work across three threads: one line of totals,
grouped rows, finished agents folded away, coarse times, spinners turning in step, no colour except the
ones the glyphs already use. When agents finish they fold away one by one (`motion/04-agents-finish`).

## 8. Run and Terminal (rule 19)

A **drawer under the conversation**, with tabs that say what they are:

| Tab | Shows | Opened by |
| --- | --- | --- |
| **● Run** `pnpm dev` | the Run command's output; its glyph is the run's state | the Run control's main part, starting a run (F5), Ctrl+J |
| **>_ Terminal** PowerShell | a shell in this thread's checkout; "Terminal 2 · Git Bash" once there are two, each with × | the toolbar's terminal button, Ctrl+`, + (pick a shell) |

The header also has Clear (on Run) and Hide (⌄, Ctrl+J). Each thread remembers whether its drawer is open
and on which tab; the height is yours, everywhere. A sub-agent's drawer has its terminal only.

### Why a drawer, not a right panel

Both were prototyped with the same content and judged at both sizes
(`shots/x-run-terminal-drawer-vs-right-1280.png`):

| Measured in the prototype | Drawer (chosen) | Right panel (34% wide, 400 to 600) |
| --- | --- | --- |
| 1280 × 800, Agents open | conversation column **724** px; terminal 744 × 256 | conversation column **289** px, a strip; terminal 435 wide, prompts wrap |
| 1280 × 800, Agents hidden | column 768 (the full measure); terminal 1024 × 256 | column 569; terminal 435 |
| 1920 × 1080, Agents open | column 768; terminal 1328 × 346 | column 708; terminal 600 |

1. **It never takes the conversation's width** (rule 4). At 1280 with Agents open, the right panel
   leaves a 289 px strip; the drawer leaves the column at 724.
2. **Logs and shells need width more than height.** Output lines are long; the drawer gives them 744 to
   1328 px instead of 435 to 600.
3. **The right side keeps one owner.** Two panels side by side on the right is the mystery panel of rule
   19 again: which one is which, and why are there two?
4. **It is the pattern Morgan uses every day** (T3 Code's terminal drawer, rule 7), with the same key,
   Ctrl+J.

Its cost is height: at 800 px the default drawer leaves 500 px for the conversation and composer. It is
resizable from 160 px, and Ctrl+J hides it.

## 9. Desk, Receipt, Usage

As round 3 (`../round3/ia.md` §7), with one change: the Desk lists only what a thread's own agent asks.
Sub-agents never appear there, in its count, in the sidebar's dots or in the tray.

## 10. Projects

As round 3 (`../round3/ia.md` §8). The Sub-agents role now reads "Up to 4 at once · their requests go to
the thread's agent", with access "Same as the thread".

## 11. Settings and Appearance

As round 3 (`../round3/ia.md` §9). The Keyboard section lists the new keys (§12).

## 12. One step for power users

| Keys | Does |
| --- | --- |
| Ctrl+K | the palette: threads, agents at work, projects, actions, with their keys |
| Ctrl+N | new thread |
| Ctrl+1 | the Desk |
| Ctrl+B | the sidebar |
| **Ctrl+Shift+A** | show or hide Agents |
| **Ctrl+J** | show or hide Run and Terminal, on the tab you used last |
| Ctrl+` | the drawer on a terminal |
| Ctrl+, | Settings |
| F5 / Shift+F5 | Run (or restart) / stop the run |
| Ctrl+Enter / Ctrl+Backspace | allow / deny the request in front of you; a held key never answers a second one |
| Ctrl+. | stop the agent of the thread on screen (a sub-agent's, in its thread) |
| **Esc** | closes the top thing: a menu, a layer, the peeked sidebar; **in a sub-agent's thread, goes back** (a draft you are typing is kept: the first Esc leaves the field). It never stops anything |
| Alt+← / Alt+→ | back / forward through the places you have been |
| Enter / Shift+Enter | send (or queue) / new line |
| J, K, arrows, Enter | move and open on the Desk |

## 13. One home per element

| Element | Home | Other doors (they open the home) |
| --- | --- | --- |
| Projects and threads | Sidebar | Palette |
| Sub-agents at work | The Agents panel | The record where they were started; the palette's Agents group |
| A sub-agent's thread | The main window, over its thread | Its row in the panel or the record; the sidebar nests it while you view it |
| What needs you | Desk (a thread's own agent only) | Sidebar dots, Desk count |
| A request | Its thread and the Desk | — |
| Requests Opus answered for its agents | The record in the thread (unfolded), and each agent's thread | About this thread (the count) |
| Done when | Under your message | About this thread (Re-run, Sign off, Add) |
| Follow-up | Under your message | About this thread (Open, Start now, Edit, Cancel) |
| Run: start, stop, restart | The toolbar's Run control and its menu | F5, Shift+F5, palette |
| Run output | The drawer's Run tab | The Run control's main part, Ctrl+J |
| Terminal | The drawer's Terminal tabs | Toolbar button, Ctrl+` |
| Model and effort, access | The composer's chips | Project › Agents for defaults |
| Checkout and its actions | The checkout chip | — |
| A Receipt and its decisions | The Receipt | Landing card, Desk |
| Instructions, roles, skills | The project page | Add project uses the same sections |
| Appearance | Settings › Appearance | Palette (light or dark) |
| Usage | Usage | Sidebar footer |

## 14. Words

- A **thread** is a conversation with an agent. A **sub-agent** is an agent that a thread's agent
  started; it reports to that agent and asks it, never you. In the UI it is simply an **agent** where the
  context is clear ("Started 12 agents", the Agents panel).
- An agent is **working**, **waiting** (for its thread's agent to answer), **queued** (for a free slot),
  **done** or **stopped**. These five words are used everywhere.
- A **follow-up** is a thread that starts when another is done.
- **Back to <thread>** is the way out of a sub-agent's thread.
- **Run** starts the project's app; a **Terminal** is a shell; together they are the drawer.
- A **checkout** is where a thread's files are: a **worktree** of its own, or the **main checkout**.
- A request is **allowed** or **denied**; a Receipt's attempt is **kept** or **discarded**.
- Buttons say what they do ("Allow once", "Show agents"), never "OK".
