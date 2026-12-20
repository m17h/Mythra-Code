# Critique log

Three critique-and-revise loops against [`docs/design/feedback.md`](../feedback.md) rules 1–16,
judged from the real screenshots and clips at full size. Each finding names the rule it breaks (R1 to
R16). Every finding was fixed in its loop and checked in the next capture, or it appears under
[Remaining weaknesses](#remaining-weaknesses).

How the work was looked at:

- **Stills.** `tools/capture.mjs` shoots 21 states in light and dark (42 files) at 1440 × 900, the main
  thread also at 1280 × 800 and 1920 × 1080, and the narrow window at 1024 × 700. Every file was opened
  at full size. A console or page error fails the shot.
- **Motion.** `tools/motion.mjs` plays each moment with every animation slowed 8× through the DevTools
  protocol, saves a frame per screen update, and rebuilds real time at 50 fps. Each clip has a contact
  sheet that labels its frames in milliseconds after the input. The page stamps the input itself, so
  the recorder's own lag doesn't count.
- **Contrast.** The resolved colours were read back from Chrome, so `oklch()` and `color-mix()` are
  exact, and checked against WCAG 2: 4.5:1 for text, 3:1 for dots and rings.

## Loop 1: every screen, still

The first full capture: 42 shots, no errors. The direction held up. The problems were the kind that make
an app feel unfinished.

| # | Screen | Finding | Rule | Fix |
| --- | --- | --- | --- | --- |
| 1 | Sidebar | Long thread titles were clipped without an ellipsis and pushed the age out of the row. Grid items default to `min-width: auto`, so the title column grew with its text. | R5 | The column is `minmax(0, 1fr)`. Titles end in "…", the age stays put, and a truncated row shows its full title in a tooltip. |
| 2 | New thread, empty state, other projects' threads | The Run control said "Running 4:13" on every screen, including New thread, the empty state and other projects' threads. A run belongs to a checkout, so the control was wrong everywhere but on one thread. | R2, R3 | A run belongs to its checkout. The control appears only on threads, shows that thread's checkout, and is disabled while the engine is away. |
| 3 | Toolbar | The checkout chip said `queue-restart-A` on every thread. | R3 | Each thread shows its own branch. |
| 4 | Settings, project page, setup | Layers closed with a ✕ at the top right, 40 px from the window's own ✕: two look-alike buttons with very different results. | R2, R5 | A layer closes with a back arrow at the left of the toolbar, or with Esc. The window's ✕ stands alone. |
| 5 | Desk | Ages sat at two different x positions, because rows with hover actions reserved room for them. | R5 | Hover actions appear over the end of the row, so every age lines up on one edge. |
| 6 | Project › Instructions | The editor's gutter numbered wrapped lines instead of file lines, and the layer note wrapped "·" and "it" onto lines of their own. | R5 | The gutter counts file lines. The note was rewritten to fit. |
| 7 | Run panel, sub-agent panel | Restart and Open localhost were in the Run panel's header and also in the Run menu. The sub-agent's header had a Stop next to its composer's Stop. | R2, R14 | Removed. Restart and Open localhost live in the Run menu, and an agent stops from its composer (Ctrl+.). |
| 8 | Thread prose | Inline code was too heavy: a bordered chip that read like a button in the middle of a sentence. | R1, R5 | A quiet fill in the selection tone, no border, in the prose colour. (See remaining weakness 8.) |
| 9 | Loading state | The crumb said "Loading…", although the engine already knows which thread is opening. | R5 | The crumb shows the thread's title. Only the transcript shows that it is loading. |

Checked and kept:

- **Two Stop buttons.** The composer's Stop stops the agent. The Stop inside the Run control stops the
  dev server. They sit in different controls, and each tooltip says what it stops. Merging them would
  make one button do two unrelated things.
- **The accent.** On every screen it marks only what needs you: a waiting request, its dot and the Desk
  count. Primary buttons are ink.

The changed screens were shot again and viewed: the sub-agent panel, the Desk, the instructions editor,
the error state and Run.

## Loop 2: motion

Nine clips: the sidebar, the panel, Settings, an approval arriving, a run landing, a new thread, the
palette and menus, a Desk answer, and the project page. Each was checked frame by frame on its contact
sheet, with the first and last 100 ms measured.

| # | Clip | Finding | Rule | Fix |
| --- | --- | --- | --- | --- |
| 1 | 01 sidebar, 02 panel | The first curves were springs that started from rest. For about 30 ms after a click nothing visibly moved, and the last 15 px crept in over 200 ms, leaving a sliver at the edge: late to start, slow to finish. | R15, R16 | The sidebar and panel use a glide curve over 280 ms. It leaves at four times its average speed and is 80% of the way there a third of the way in. Measured: the sidebar moves 53 px by the first frame (16 ms) and 213 px by 100 ms, and stops at 233 ms. The springs now start with velocity, and only small things that should bounce use them: a tick, a badge, a dot. |
| 2 | All | The recorder's own lag made input look later than it was, so the first numbers made everything look slower. | R16 | The page stamps each input as it arrives, and the sheets count from that stamp. |
| 3 | 04 approval | As the request card arrived, the "Waiting on 1 agent" line slid down through it: for three frames the line's text was drawn over the card. | R5, R15 | An arrival in the middle of a list waits 90 ms (`--delay-room`) for the rows below to make room. By then the glide is 79% done. The request card also paints above its neighbours, and each scroller is isolated so the card can never paint over the composer. |
| 4 | 05 landing | The queued message flew from the composer into the transcript inside a wrapper that was also moving, so it travelled twice the distance and crossed the text above it. The landing card overlapped the checks while they were still moving. | R5, R15 | Nested FLIP: an element subtracts its moving parent's offset and inherits its wait. New rows ride with the row above them, starting where it starts, instead of appearing in their final place while everything else is still moving. The conversation now moves as one block. |
| 5 | 08 Desk | When a request was answered, its fading ghost and the next request, which opens into the gap, overlapped, and their text mixed for about 100 ms. | R5, R15 | Exits fade linearly: with ease-in, the ghost was still half visible at 84% of its time. Rows below a departure wait 90 ms before they close the gap. The open request has an opaque background and sits above its neighbours. |
| 6 | 03 Settings, 06 new thread, 07 palette and menus, 09 project page | No defects. Menus grow from 96% on the first frame and leave in 120 ms. Layers settle in 200 ms and leave in 170 ms. The next input interrupts every animation. | — | — |

Clips 04, 05 and 08 were recorded again after the fixes, and all three are clean.

## Loop 3: contrast, keys, and every screen again

Contrast was measured for all four themes and all seven accents in both modes, and the keyboard map
was checked against the code. All 42 shots were captured again and viewed at full size.

| # | Where | Finding | Rule | Fix |
| --- | --- | --- | --- | --- |
| 1 | Light mode | Muted text (`text-3`) on the sidebar measured 4.1:1, under the 4.5:1 that text needs. The orange "needs you" dot measured 2.6:1 on the sidebar, under the 3:1 a graphic needs. | R5 | Light `text-3` and `text-2` were darkened (L 0.565 → 0.54 and 0.5 → 0.47). The light orange went from L 0.697 to 0.655, and amber from 0.72 to 0.65. Every theme and accent now passes in both modes. The lowest values are 4.58:1 for muted text on the light sidebar and 3.01:1 for the amber dot ([system.md §2.4](system.md)). |
| 2 | Request card at 1280 with a panel open (seen in clip 02) | The command wrapped in the middle of a flag (`--reporter=` / `dot`), because the working directory sat beside it. | R5 | The card is a size container. Below 560 px the working directory moves under the command. |
| 3 | Strip at 1280 with a panel open | The segments ran into each other: "1 needs youFollow-up". | R4, R5 | Segments don't shrink. Only the Follow-up title truncates, and below 680 px its "when checks pass" note is dropped. |
| 4 | Terminal, Git Bash | The two-line Git Bash prompt was drawn as one wrapped line, so its second half sat under a hanging indent. | R5 | A prompt splits into its lines, and the command goes on the last one. |
| 5 | Receipt | Two sidebar rows were filled at once, the task and attempt A, both marked as the current page. | R2, R3 | Only the task is the current page. A bar marks the chosen attempt. |
| 6 | Empty state | The crumb said "New thread" and the New thread row was highlighted, though nothing can start before a project exists. | R3 | The crumb says "Welcome", and nothing in the sidebar is current. |
| 7 | Run menu | Restart's hint said Ctrl+Shift+F5, while the palette and the Keyboard list said F5. | R2 | One binding everywhere: F5 runs or restarts, Shift+F5 stops. |
| 8 | Keyboard | The Stop tooltip promised Ctrl+., but nothing handled it. Holding Ctrl+Enter on the Desk answered one request, then the next one by key repeat. And after jumping from the Desk to a thread, there was no way back. | R8, R14 | Ctrl+. stops the agent. A held key never answers a second request. Alt+← and Alt+→ go back and forward. |

These were viewed and needed no change:

- the thread at 1920, where the conversation keeps its 720 px measure and the strip centres over it,
  and at 1280
- the project page (instructions and agents), setup, Settings › Appearance and Usage
- the palette, the strip's Agents sheet and the landed run
- the error, loading and empty states, and the narrow window

The macOS window chrome (`?os=mac`) also renders correctly, with the traffic lights in the sidebar and
no caption buttons.

## Rules 1–16 at the end

| Rule | Where round 3 stands |
| --- | --- |
| R1 No AI slop | Neutral surfaces (Astra's dark), ink primary buttons, no pills, no all-caps labels. Cards only where something waits for you. The accent marks only "needs you". |
| R2 One home | One Run control. Restart and localhost live only in its menu, and the agent's Stop only in the composer. [ia.md §11](ia.md) lists the home of every element. |
| R3 Navigation says what it navigates | The strip's segments are labelled (Done when, Agents, Follow-up). The panel header names its content, and every layer has a title and a back arrow. The sidebar goes machine › project › thread. |
| R4 Conversation first | The panel opens beside the conversation and never squeezes it under 520 px. Below that the panel overlays, and the sidebar steps aside first. |
| R5 Craft | A type scale, a 4 px grid and measured contrast. Empty, loading, error, hover and focus states are designed. Loops 1 and 3 were mostly this rule. |
| R6 Folio's composer and approval | Both are kept and simplified. The queue is attached on top of the composer, and model and effort share one chip. The request card offers Allow once, Allow for this thread and Deny, with scope in Details. |
| R7 T3 Code as the reference | T3 Code habits work: the sidebar of threads, Ctrl+K, a composer at the bottom, Ctrl+B. Beyond it: the strip, managed sub-agents in the panel, the Desk, Receipts, and follow-ups that start when checks pass. |
| R8 Fun | The run landing (checks pop green, one sheen, the strip ticks over), the new-thread mark assembling, ticks that pop. |
| R9 Appearance | Four themes, seven accents, interface and code fonts, text size, density and motion, with a live preview in both modes. |
| R10 Project setup | The project page has instructions with layers and sync, agents per role, Checks & Run, and Skills. Setup has five prefilled steps and can create the project from step 1. |
| R11 What survives | The Desk, Receipts, the agents roster, Done when and the queue are all present. |
| R12 Opus as the base | The strip, the Run control, the panel and the project page carry over. Opus's 12 weaknesses are covered below. |
| R13 Astra's dark and sidebar | Astra's dark palette as it was, with light built from the same hues. Astra's sidebar order is kept with the noise removed: + and the gear appear only on hover. |
| R14 Simple, with power one step away | See the audit in [ia.md §2](ia.md). Duplicates were removed, the strip and the composer chips were merged, and details sit behind Details, sheets and hover. Everything has a key or a palette entry ([ia.md §10](ia.md)). |
| R15 Motion | Everything that appears or disappears moves. The tokens and the moment-by-moment table are in [system.md §8](system.md), and the clips are in `motion/`. |
| R16 Fast | Only transform and opacity animate. Layout changes use FLIP, and input is never held for an animation. The rules for the real app are in [system.md §9](system.md). |

## Opus's 12 weaknesses from round 2

| # | Round 2 weakness | Now |
| --- | --- | --- |
| 1 | A prototype on fixed data | **Still true.** More flows run than before: answering requests in the thread, the panel and the Desk; the landing; Run start, stop and restart; terminal tabs; Settings › Appearance; the project page; setup; and the palette. 48 buttons still do nothing. |
| 2 | Narrow windows untested below 1180 px | **Partly fixed.** The thread is designed and shot at 1024 × 700: the sidebar steps aside, and the panel overlays when less than 520 px of conversation would remain. The other screens were only seen at 1440. |
| 3 | The Appearance preview was narrow | **Fixed.** A full-width preview shows the same mini window in light and dark, side by side. |
| 4 | The Receipt covered two attempts | **Partly fixed.** It shows three: one stale, one still running. The label column is sticky and the matrix scrolls sideways when attempts don't fit. Four or more were never shot. |
| 5 | Long titles truncated, with no hover title | **Fixed.** A truncated row shows its full title in a tooltip, and the toolbar shows it too. |
| 6 | Done when items truncated with a panel open | **Fixed.** The strip shows a summary ("Done when ✓○ 1 of 2"), and the criteria live in its sheet. Only the Follow-up title truncates, at 1280 with a panel open. |
| 7 | The panel's compact composer was icon-only | **Fixed.** The panel uses the same composer with labelled chips, without the attach menu. |
| 8 | Only the Windows rendering was seen | **Still true.** The macOS window chrome exists and renders, but SF Pro and real macOS rendering were never seen. |
| 9 | No screen-reader pass | **Still true.** See remaining weakness 7. |
| 10 | Inline code spacing | **Better, not fixed.** The chip is quieter (no border, a light fill), but the fill still makes "( `store.ts` )" look padded. |
| 11 | The brand mark followed the accent | **Fixed.** The mark keeps the brand's own colours whatever the accent. |
| 12 | The terminal was a mock with only a "+" for more shells | **Designed, still a mock.** Shells are tabs in the panel header (PowerShell, Git Bash) with + and ✕, and each has its own prompt. No real shell runs behind them. |

## Remaining weaknesses

Most important first.

1. **Real volume is unproven.** The demo thread has a dozen items, the sidebar about as many rows,
   the Desk six. system.md §9 says to virtualize the transcript, the sidebar, logs and diffs. FLIP
   reads the box of every `[data-flip]` element in the DOM, which stays cheap only while
   virtualization keeps that set small. None of this was run against a 2,000-item transcript or a
   50,000-line log.
2. **Nothing was measured in WebView2.** Every timing comes from desktop Chrome on this PC. WebView2
   is Chromium too, but cold start, the IPC bridge and the real engine's event rate weren't measured.
   The budgets in system.md §9 are targets, not results.
3. **It is still a prototype on fixed data.** Every state is reachable by URL, but only the flows
   listed in row 1 of the table above actually run, and 48 buttons do nothing.
4. **Voice has no listening state.** The mic button and its tooltip ("Hold to talk", Ctrl+Space) exist,
   and Settings › General has a Voice group, but what the composer shows while listening, transcribing
   or failing was never designed.
5. **Only the thread was seen below 1440 px.** The Desk, the Receipt, the project page and Settings
   were never shot at 1280 or 1024. At 1280, the Receipt will need its sideways scroll for three
   attempts.
6. **Only the Windows and Chrome rendering was seen.** macOS fonts, the spacing around the traffic
   lights and the native window materials were never judged.
7. **No screen-reader pass.** Rows, menus and toggles have roles and labels (`aria-current`,
   `aria-expanded`, `aria-pressed`, named icon buttons), and a held key never answers a second
   request. But nothing was tried with Narrator or NVDA. Focus order in the palette and menus is
   basic, and the Receipt matrix has never been read aloud.
8. **Inline code still looks padded.** Dropping the fill would fix that but make code harder to spot
   in prose.
9. **The Receipt with four or more attempts.** It scrolls sideways with a sticky label column. A
   "compare two" picker may be the better design from four attempts up.
10. **Sub-agents nest one level deep.** A sub-agent that starts its own sub-agents isn't designed.
    The sidebar, the strip and the panel would need a rule for depth.
11. **The motion clips are at 1280 × 800 only.** At 1920 the sidebar and the panel cover more ground
    in the same 280 ms. That was reasoned about, not recorded.
12. **The palette cuts its last visible row in half.** That signals more below, but at first glance it
    can look like a bug.
13. **Two Stop buttons for two things.** The composer's stops the agent and the Run control's stops
    the dev server. Their place and tooltips tell them apart, but a first-time user may hesitate.
14. **Light mode had less judgement than dark.** The dark palette is Astra's, which Morgan liked.
    Light is built from the same hues and passes every contrast check, but no one has reacted to it
    yet.
