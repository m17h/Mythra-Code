# Critique log (round 3.1)

Three critique-and-revise loops against [`docs/design/feedback.md`](../feedback.md) rules 1–21, with
the weight on 17 to 21, the rules this revision answers. Every finding names the rule it breaks (R1 to
R21). Each one was fixed in its loop and checked in the next capture, or it is listed under
[Remaining weaknesses](#remaining-weaknesses).

How the work was looked at:

- **Stills.** `tools/capture.mjs` shoots 19 states in light and dark (38 files) at the two sizes Morgan
  judges at, 1280 × 800 and 1920 × 1080, plus the narrow window at 1024 × 700. Every file was opened at
  full size. Loop 3 also looked at 2× crops of the panel, the record, the toolbar and the drawer. A
  console or page error fails the shot; none did.
- **Motion.** `tools/motion.mjs` records four clips (README), each with contact sheets. Probes log the
  Agents panel, the column, the drawer and the composer on every frame, so "in sync" is measured, not
  eyeballed.
- **The drawer or a right panel.** Run and Terminal were also built as a labelled right panel, as a CSS
  variant of the same prototype, and both were measured and shot at both sizes (ia.md §8,
  `shots/x-run-terminal-drawer-vs-right-1280.png`).

## Loop 1: the restructure, still

The first capture after removing the strip, moving sub-agents into the main window and adding the
Agents panel and the drawer. The structure held. The details didn't.

| # | Screen | Finding | Rule | Fix |
| --- | --- | --- | --- | --- |
| 1 | Agents panel with no agents | A titled, empty column: the mystery panel again, just quieter | R19, R21, R5 | An empty state: no agents are working, what will appear here, and what a click does |
| 2 | The agents record | Two disclosure rows, one under the other ("Started 12 agents ›" and "Opus answered 5 requests ›"). Which one opens what? | R3, R14 | One two-line control: what was started and how they are doing, then who answered their requests. One click unfolds both lists |
| 3 | Record, panel, About this thread | Each place used its own words for the same states | R3 | Five words everywhere: working, waiting, queued, done, stopped |
| 4 | Pins under the message | "1 of 2 met" repeated what the two glyphs right above it already said | R2, R14 | Removed. The count stays in About this thread, next to Re-run and Sign off |
| 5 | Panel, record | Every agent had run "0m 48s" or "1m 04s": a leading "0m", and the same few times everywhere | R5 | Under a minute reads "48s". Each agent has its own time |
| 6 | Panel at 280 px | The second line cut the state words ("Waiting for O…") | R21, R5 | Short state words that always fit ("Waiting for Opus", "Queued"). Only an activity can be cut |
| 7 | Toolbar at 1280 | With the sidebar and Agents open, the title shrank to a few words, and a sub-agent's back label did too | R4, R20 | At 1100 px of toolbar or less, the project crumb gives way (the sidebar shows the project right above the thread). A sub-agent's toolbar drops the Run control, which belongs to its thread |
| 8 | Sample data | A sample thread about the tray counted sub-agent requests: the story rule 17 forbids, told in the sidebar | R17 | It became "Tray counts only what needs you", and its messages say sub-agent requests never reach the tray |
| 9 | The record's tally | "Opus answered 5 requests" was derived from the demo's text, so the other threads' records were wrong | R2, R5 | The requests Opus answered are data, scoped to the thread that owns them |
| 10 | Opening a sub-agent, going back | At +80 ms both views were drawn over each other: a double exposure | R15 | The leaving view clears on an ease-out curve in 120 ms; the arriving view starts 72 ms later |

## Loop 2: the full set, light and dark, and the clips

All 38 shots and the four clips. The rules held; three things were still wrong.

| # | Screen | Finding | Rule | Fix |
| --- | --- | --- | --- | --- |
| 1 | Finished agents (panel, record) | Done agents wore the green "passed" circle and a stopped one the red ⊗. Twelve finished agents read as twelve checks passing, and a stop read as a failure | R1, R5 | A grey ✓ and a grey ■. Green and red stay for checks |
| 2 | Toolbar at 1280 | Loop 1's first attempt at the cramped toolbar had made the checkout chip an icon. The branch became a mystery icon | R3 | Reverted. The branch keeps its words, and the project crumb gives way instead |
| 3 | Agents header | "None at work" in the header, right above the empty state saying the same thing | R14 | The totals appear only when something is at work |

Checked and kept:

- **Agents docked, not floating.** A floating window would cover what you're reading. A second OS
  window gets lost behind the app. Docked, it never covers the conversation or the composer (ia.md §7).
- **The drawer, not a right panel.** At 1280 with Agents open, a right panel leaves a 289 px strip of
  conversation. The drawer leaves the column at 724 px (ia.md §8).
- **Coarse ages in the panel** ("3m"). Ten rows ticking every second is noise. The open agent's live
  line has the seconds.
- **The record's second line** stays a quiet sentence, not a button. It says who answered the agents'
  requests, so nobody wonders why nothing asks them.

## Loop 3: 2× crops and the states around the edges

The panel, the record, the toolbar and the drawer at 2×. Also a few extra states: About this agent,
the palette's Agents group, and a sub-agent with its terminal.

| # | Screen | Finding | Rule | Fix |
| --- | --- | --- | --- | --- |
| 1 | Panel, finished agents | "5 done · 1 stopped" and the finished agents' names sat about 4 px left of the active names | R5 | The chevron takes the glyph column's 16 px, so every name in the panel starts on one edge |
| 2 | Drawer | The top output line was cut through its letters under the tab row, like a rendering glitch | R5 | The output fades out over 14 px under the tab row, so a cut line reads as scrolled |
| 3 | A waiting sub-agent | Its work log said "Read Waiting for Opus": a fallback printed its status as if it were a file it read | R1, R5 | The agent has a real log, and the fallback is gone |

A last pass, over the final clips and shots and while writing system.md against the code, found four
more gaps, all now fixed:

- **The toolbar drew things over each other during push and pop** (R5, R15). In `02-agent-and-back`
  at +40 ms, the checkout chip slid through the Run control as it left or arrived, the title travelling
  into the back button passed under its arrow, and the sub-agent's title appeared over the thread's
  fading controls. Fix: a view's own toolbar controls now clear and arrive with the view, as one group.
  The back arrow fades in after the title has passed. The sub-agent's title arrives with its view.
- **Back left keyboard focus on the page body,** because the back button leaves with the toolbar (R5,
  R20). Back now returns focus to what opened the agent: its row in the panel, or its place in the
  record.
- **The panel cut names and activities with no way to read them** (R21). Each now shows its full text
  on hover when it is cut off. Also, the work log's open state was shared between a thread and its
  agents, a prototype bug; now each view keeps its own.
- **The conversation's top line was cut through its letters under the toolbar** (R5). This happened
  whenever the conversation was scrolled, as it is with the drawer open (`d-run-1280`). Fix: its top
  16 px fade, like the composer's edge and the drawer's.

## Rules 1–21

| Rule | Where it stands |
| --- | --- |
| 1 No slop | Met. The Agents panel, its count and the record never use the accent. On the `a-` shots the accent marks only the Desk count and the two threads that need you |
| 2 One home | Partly. Every element has one home (ia.md §13), and Run has one control: the drawer's Run tab shows output and nothing that starts or stops. Done when still shows twice (weakness 1) |
| 3 Self-explanatory navigation | Met. "Agents" is titled and each group names its thread. The tabs say "Run pnpm dev" and "Terminal PowerShell", and the back button says where it goes |
| 4 The conversation first | Met at both sizes. The column keeps 724 px at 1280 with Agents and the drawer open. The drawer costs height instead (weakness 8) |
| 5 Craft | Met at 2× for alignment. Truncation remains at 1280 (weaknesses 2 and 3) |
| 6 Folio's composer and request | Kept. The request card now only ever comes from the thread's own agent |
| 7 T3 Code | The bottom drawer and Ctrl+J are T3 Code's. Opening a sub-agent in place with a named Back goes beyond it |
| 8 Fun | Partly. Agents fold away as they finish (`04-agents-finish`), and the row you came from glows when you return. Nothing new beyond that |
| 9 Appearance | Unchanged from round 3 |
| 10 Project setup | Unchanged. The sub-agents role reads "their requests go to the thread's agent" |
| 11 Round 1 function | All present. The managed-agents roster is now the Agents panel |
| 12 Opus as the base | Kept, except its thread strip, which rule 18 removed |
| 13 Astra's dark colours and sidebar | Unchanged |
| 14 Simple, with power one step away | Met. The strip and the panel's three jobs are gone. The record folds to two lines, finished agents fold away, and the details are one click away on the title |
| 15 Motion | Met: the panel, the drawer, push and pop, unfolding, agents finishing (clips 01 to 04) |
| 16 Fast | Met. Only transform and opacity move. Ages tick once a minute, and spinners share one phase |
| 17 No approvals for sub-agents | Met. No sub-agent request appears on a card, the Desk, a dot or the tray (`i-asking`, `j-desk`). The thread shows what Opus answered, and so does each agent's thread |
| 18 Nothing above the chat | Met. The toolbar is the only thing above the conversation (`a-`, `b-`) |
| 19 No mystery panel | Met. One panel, titled, with one purpose, shown only when asked; hidden, its count stays on the button (`b-`). Run and Terminal are a labelled drawer you open yourself |
| 20 Sub-agents in the main window | Met. The back button is always visible; Esc and Alt+← also go back; the scroll position is kept; the row you came from glows (`c-`, `02-agent-and-back`) |
| 21 The Agents window | Met. Each row has name, provider and model, what it is doing, how long, and its state. Open or hidden is kept across threads and restarts. One button plus Ctrl+Shift+A, with a count while hidden. A click opens the agent's thread. No approvals. Ten or more agents stay readable: grouped by thread, finished ones folded away (`a-`, `h-finished`) |

## Remaining weaknesses

1. **Done when shows twice.** The pins under your message show it to read; About this thread shows it
   again to act on (Re-run, Sign off, Add). It's one home with a door, but the same facts appear in two
   places. Making the pins themselves the place to act would remove the copy, at the price of buttons in
   the conversation.
2. **Titles still truncate at 1280.** This hits the sidebar ("Queue entries survive an e…") and the
   panel's group headers. In a sub-agent, a long thread title shortens the back button too. The 1920
   shots are clean.
3. **The panel's activity line is cut at 280 px** ("Running pnpm vitest run queue-re…"). Hover shows it
   now, but at a glance you only get the start. A wider default panel would cost the conversation; a
   shorter activity text would need the engine to supply one.
4. **Nested sub-agents aren't designed** (an agent that starts its own agents). Decision 0006 doesn't
   cover them. The panel would need a second level or a "for <agent>" line, and Back would need to go up
   one level at a time.
5. **Two kinds of back.** Back always goes to the agent's own thread; Alt+← retraces where you've been.
   Open an agent from the palette or from another thread's group, and the two go to different places. The
   button is named after its target, but it's a subtle trap.
6. **A sub-agent's terminal** opens with its thread's shell in the prototype, even for an agent with
   its own worktree. The real tab must say where it runs.
7. **The panel has no arrow keys.** Twelve rows means twelve Tab stops. Up and Down inside the panel,
   like J and K on the Desk, would fix it.
8. **The drawer's height at 800 px.** At its default it leaves 500 px for the conversation and the
   composer, which gets tight with a request card. It remembers the height you drag it to, so you fix
   this once, but the default could be lower on short windows.
9. **Below 800 px wide,** Agents lies over the conversation and a row click closes it. It's built but
   not shot or recorded.
10. **The real app starts with Agents hidden.** The prototype opens it so the shots show it. Whether
    people find the panel from the count on its button alone hasn't been tried.
11. **A denied request can matter to you.** Opus denied an agent's `git push` ("Pushing is for you to
    decide"), but the thread shows only "1 denied" until you unfold the record. A denial that hands a
    decision back to you might deserve a line of its own.
12. **Remote agents.** A group on another machine shows "MacBook Pro", but nothing says how fresh its
    state is when the link is slow.
