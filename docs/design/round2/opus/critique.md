# Critique log

Each round screenshots every screen in light and dark at 1440 × 900, plus the running thread at
1280 × 800 and 1920 × 1080. The shots are judged against every rule in
[`docs/design/feedback.md`](../../feedback.md), and the findings below are tagged with the rule
they break (R1 to R11). Every finding is either fixed in the next round or listed under "Remaining
weaknesses" at the end, with the reason.

## Round 1

17 routes shot in light mode at 1440 × 900. No console errors. The window grid, the brand mark and
the routing all worked, so this round was about the details a design lead would see first.

| # | Screen | Finding | Rule | Fix |
|---|---|---|---|---|
| 1 | Thread, all | The window was 1007 px tall inside a 900 px viewport: the grid's implicit row grew with the content and pushed the composer off the bottom. | R4, R5 | The grid's one row is `minmax(0, 1fr)` and `.main` has `min-height: 0`. The composer now sits on the bottom edge at every size. |
| 2 | Peek (b) | The peeked agent's pane overflowed by its composer: the grid column had no minimum, and the composer carried full labels ("Read only", "High", "Stop") in 380 px. The panel's inner width also ignored its 1 px border. | R4, R5 | The peek grid column is `minmax(0, 1fr)`. The composer has a compact form: access, effort and Stop become icon buttons with tooltips. `.panel-in` subtracts the hairline. |
| 3 | Terminal (d) | With Run output and the terminal both open, Run took 1.6× the height, so the terminal showed two lines and cut its own prompt. | R4 | Stacked panes share the height equally. The split stays draggable in the real app. |
| 4 | Receipt (g) | Attempt B's stale notice wrapped into four lines, with the clock icon alone on the first, which made the whole header row tall and uneven. | R5 | Each attempt header has one state line, "Fresh · ran on the current files" or "Stale · send.ts changed 2m ago", with the full reason in its tooltip. "Re-run checks" wraps beneath it as a unit. |
| 5 | Receipt (g) | "2 attempts" in the toolbar was a chip with `pointer-events: none`: it looked clickable and wasn't. | R2, R5 | It is a quiet text note now. Attempts are picked in the matrix header, their one home. |
| 6 | Appearance (l) | Theme tiles were 60 px wide because the page kept the 720 px form width; the font controls overflowed; the swatches wrapped onto two lines. | R5, R9 | Appearance uses the wider page measure, a 9.5 em label column, and a container query that moves the preview above the form when it narrows. Tiles show only the theme name (the description is in the tooltip). Each font option is set in its own face. |
| 7 | Child (e), Launched (m) | The "Delegated by" and "Launched by" banners were one long sentence that wrapped wherever it ran out of room. | R5 | Both banners are an intentional two-line form: the relationship and a link on the first line, the terms (depth, access, checkout, billing, follow-up condition) on the second, the one action on the right. |
| 8 | Thread (b) | The Done when items truncated ("Tray count matches pending requests incl…") while 84 px of label sat in the column beside them. | R4, R5 | When the conversation is 900 px or wider the strip labels hang in the left margin, outside the 680 px measure, so the items get the full width. Narrower, they sit inline as before. |
| 9 | Sidebar | Titles were cut after 20 characters: the chevron, the monogram, the glyph and two indents all sat in front of the text. | R3, R5 | The monogram sits at the left edge and thread glyphs line up under it, so titles start 34 px in. The chevron moved to the right edge and shows on hover or when the project is folded. A folded parent shows its sub-agents as a compact delegate icon with a count. |
| 10 | Thread, Setup | Inline code had a border and padding heavy enough to read as a button, and it pushed punctuation away: "( queue/store.ts )", "on main , clean". | R5 | Inline code has no border, a 2 px vertical and 4 px horizontal inset, and a selected-fill background. |
| 11 | Desk (f) | The machine was drawn as a laptop icon after the project name, which nobody would read as "MacBook Pro". | R3 | The machine is named in words. |
| 12 | Usage (i) | Meter fills used text-2, as dark as the numbers beside them, so the bars competed with the figures they illustrate. | R1, R5 | Meter fill is text-3. The chart was already right: one neutral series, a dashed limit line, today labelled directly, hover with a crosshair tooltip and a table view. |
| 13 | States appendix | The "Exited 1" line and the stale sample wrapped badly; answered-request times wrapped under their text. | R5 | Fixed with the new state line, and `.req-done .meta` never wraps. |
| 14 | Everywhere | 52 inline `style=` attributes with raw pixel values (menu spacers, margins, font sizes) broke "every screen uses only these tokens". | R5, R9 | All replaced by token-based classes. The only inline styles left carry data: meter percentages and the index that staggers streamed lines (`--i`), multiplied by the `--stagger-line` token. |

## Round 2

21 routes in light and dark (42 shots), plus the running thread at 1280 × 800 and 1920 × 1080. No
console errors. Round 1's fixes held: the composer sits on the bottom edge at every size, the peek fits,
the panes split evenly, the strip labels hang in the margin from 900 px, and every inline pixel value is
gone. New findings:

| # | Screen | Finding | Rule | Fix |
|---|---|---|---|---|
| 1 | Appearance (l) | The theme names ran into the accent swatches. The thumbnails used `aspect-ratio` inside an intrinsically sized grid, so the row was measured 30 px shorter than it drew. | R5 | Thumbnails take their height from the spacing scale (`--sp-48 + --sp-12`). The preview column is a little wider. |
| 2 | Receipt (g) | With the header cells bottom-aligned, B's extra line (its Re-run button) pushed "Claude Opus 5.5" 22 px above "Codex gpt-6.3". Two names that are compared side by side must share a baseline. | R5 | Header cells align to the top; the state lines line up, and B's button hangs below its own. "Done when · your statement" became "From Done when", which fits the name column. |
| 3 | Setup › Folder (j) | "on  main , clean": each list item was a flex row, so the text, the code and the comma became separate flex items with 8 px gaps. | R5 | The text is one inline run inside the item; the icon is the only flex sibling. |
| 4 | Thread at 1280 × 800 (b) | When the conversation scrolls under the folded strip, the first visible line is cut flat against the hairline. | R5 | The timeline fades its top 16 px. At rest the column's own top padding is larger, so nothing is faded unless it is scrolling away. |
| 5 | Setup › Instructions (j) | The hint said "No AGENTS.md? Mythra can draft one" right under "Mythra found an AGENTS.md". | R2, R10 | It offers what fits this state: Haiku 5.5 reads the AGENTS.md it found and suggests what's missing, read only, with a "Suggest changes…" button. |
| 6 | Project page (k) | The project path, machine and trust state wrapped as one string, splitting the path. | R5 | The path is its own line in code style; "Studio · trusted" sits under it. |
| 7 | States | The "Exited 1" sample still put its icon alone on a line. | R5 | The row never wraps its icon; only the text wraps. |
| 8 | Launched thread (m) | Rule 8 names "a run landing" as a moment of delight, and no screen showed one live. The launched thread just sat at "Mythra is running checks". | R8, brief (m) | Four seconds after you open it, its checks finish. The live line becomes a **landing card** (the tick draws, one green sheen crosses the card), the criterion `pnpm check` turns green, the banner says the follow-up was kept, and an event line records that Opus was woken with the Receipt. The parent's Follow-up row turns into a green tick with "Opus woke at 10:49", its timeline gains the follow-up event, the sidebar glyph changes from the running arc to the ink review dot, and the Desk moves the item out of Running. One change in the engine shows up in every place that shows that thread, and nowhere else. |

Considered and kept: the ⋯ menu's "Hand off" and "Try another approach" reach the same commands as the
Receipt's action bar. They live on different screens (a running thread has no Receipt yet), so no screen
shows a command twice, and rule 2's "exactly one Run control" is untouched.

## Round 3

This round looked at what the static shots can't show: menus, the palette, tooltips, hover, a Run
starting, the voice state, an answered request, a peeked sub-agent that needs you, the Receipt after
Keep, and the appearance options applied to whole screens (Slate with a blue accent at compact density;
Contrast in dark with each accent). No console errors.

| # | Screen | Finding | Rule | Fix |
|---|---|---|---|---|
| 1 | Peek (b) | Peeking "Write restart recovery tests" put its request card on screen twice: once in the parent's timeline and once in the peek. Two Allow buttons for one request is the "two Run buttons" mistake again. | R2 | While the child is peeked, the parent's card collapses to one line: "● Write restart recovery tests wants to run a command. Answer it in the panel. →". Clicking it focuses the card in the panel with a small nudge. Close the peek and the full card returns to the parent. |
| 2 | Run menu (c) | While running, the caret menu listed "Stop", which is the segment right beside it. | R2 | The menu holds only what the control doesn't show: Restart, Open localhost:5173, Edit Run commands. |
| 3 | Agents roster | The roster tooltip set its mouse hint as a key cap, which squeezed the description into a 70 px column, five lines tall. | R5 | Tooltips can carry a quiet second line for a hint; key caps are only for keys. The roster tooltip no longer repeats the title you're pointing at. |
| 4 | Follow-up popover (m) | `pnpm check` broke across two lines. | R5 | Short command names in popovers never break; long paths still wrap. |
| 5 | Appearance on whole screens (l) | The green accent shared hue 150 with "passed", and rose sat 22° from "failed". With green on, a "needs you" dot and a "passed" tick were the same colour, so the accent no longer marked the one thing that matters. | R1, R9 | No accent preset sits on a status hue. Green and rose are gone; magenta (hue 335) joined, so there are seven: orange, amber, teal, blue, violet, magenta, graphite. Slate + blue + compact and Contrast + dark both hold up on the thread and the Desk. |
| 6 | Receipt after Keep (g) | After "Kept A · merged", the bar still offered Request changes, Try another approach, Hand off and "Discard A" for an attempt already merged. | R2, R5 | After Keep the bar shows the record, an Undo (it reverts the merge commit until main moves on), and what happened to the other attempt: "B is archived with its worktree for 7 days". |
| 7 | Timeline events | The tick on "Follow-up landed" was forced grey by the event row's icon colour, so the only green in the row disappeared. | R5 | Status icons keep their colour inside event rows. |

What held up without changes: the palette (grouped, with a designed empty state), the model menu, the
voice state, the answered request folding into a one-line record, the live Run start (the panel opens,
the output streams in line by line, the control counts up), hover on project rows (compose and the
chevron appear; nothing shifts), and the sidebar auto-hiding before the conversation would drop below
520 px.

## Final pass

The final set (58 shots in `shots/`, taken with the installed screenshot tool) was read once more, screen by
screen. Two wording faults turned up and were fixed and re-shot.

| # | Screen | Finding | Rule | Fix |
|---|---|---|---|---|
| 1 | Launched thread after landing (m) | The banner and the event said "Follow-up kept". On the Receipt, Keep means merge, so one word carried two meanings, and "kept" read as if this thread's work had been merged. | R3, R5 | The banner moves its own promise into the past tense: "Opus 5.5 followed up at 10:49, when this thread's checks passed." The event says what happened: "Mythra woke Opus 5.5 in … with this Receipt". ia.md §7 now fixes the words: a follow-up waits, fires and wakes a thread, and is never "kept". |
| 2 | Parent after the follow-up (m) | The wake event said "Opus is reading its Receipt", while the live line under it said "Waiting on 2 agents". Two present tenses for one agent. | R5 | The event is history, in the past tense ("Opus read its Receipt"); only the live line speaks for now. |

## Where each rule stands after three rounds

| Rule | Where it is met | Residual risk |
| --- | --- | --- |
| R1 No AI slop | Neutral canvas, hairlines, ink primary buttons; the accent appears only on what needs you, focus, the current period and the mark. No pills, no all caps, one card per moment (request, landing, the selected Desk item). | Three tinted or raised cards can share a screen (request card, landing card, Desk card). Each is earned, but it is the edge of the rule. |
| R2 One home | ia.md §14 lists every element's home. One Run control; the Run menu doesn't repeat Stop; a peeked request isn't drawn twice; the post-Keep bar can't act on a merged attempt. | Hand off and Try another approach are reachable from the ⋯ menu and the Receipt bar (different screens). |
| R3 Self-explanatory navigation | The sidebar names machines, projects and threads; every page has a titled section list; breadcrumbs on nested views; the strip labels every row. | The glyph language (arc, ink dot, clock, stack) has to be learned; tooltips and the Desk's words carry it until then. |
| R4 Conversation first | Panels stack on the right in one panel; the sidebar slides away before the conversation drops below 520 px; the strip folds to one line below 860 px of height. | At 1180 × 800 with Run open the conversation is 530 px: legal, but snug. |
| R5 Craft | Type scale, 4 px grid, aligned edges, deliberate icon sizes, hover/focus/disabled/empty/loading/error/stale states (see the States appendix), only tokens. | See weaknesses 3, 4, 6 and 10. |
| R6 Folio's composer and approval card | Both are the starting point, refined: equal-height picker chips, monochrome provider glyphs, a mono command well, ink primary, Details on the right, compact form in the peek. | — |
| R7 T3 Code as reference | Same skeleton (projects/threads sidebar, toggle in the toolbar, composer pickers, canvas + accent themes); beyond it: Desk, Receipts with Mythra-run checks, a managed-agent roster, follow-ups, project setup. | Morgan should check the sidebar order: stable by default, T3's "recent activity" order is a setting. |
| R8 Fun | The real mark on a new thread; a run landing (rise, tick, sheen, wake); checks going green on re-run; Keep resolving into a record; the Desk badge pop; the nudge when you jump to a request. All once, never looping. | Motion was checked frame by frame in code and in mid-animation shots, not in a screen recording. |
| R9 Appearance | Mode, four themes, seven accents (none on a status hue), interface and code font, text size, density, motion; all attributes on `<html>`; preview applies live. | No custom accent picker (a free hue could land on green or red). |
| R10 Projects first-class | New-project flow (5 steps, each prefilled and skippable), project page with the instructions manager (layers, loaders, sync, editor) and agent configuration (roles, presets, sub-agent and follow-up policy). | The instructions editor is a plain monospace editor; no diff view when Haiku suggests changes. |
| R11 Surviving functions | Desk, Receipts, roster, Done when, queue: all present, all redrawn. | — |

## Remaining weaknesses

Listed honestly, most important first.

1. **It is a prototype on fixed data.** Routes and flags set up each state. The flows that really run are:
   answering requests, Run start, stop and restart, re-running B's checks, Keep and Undo, voice, the
   palette, appearance, finishing setup, and the follow-up landing. Most other buttons do nothing.
2. **Narrow windows are untested below 1180 px wide.** Above that, the 520 px rule holds. Below it, the
   Receipt matrix and the Desk rows would need their own layouts: stacked attempts and two-line rows.
3. **The Appearance preview is narrow.** At 19.5 em the sample request title wraps. A full-width mini
   window above the controls would preview themes better, at the cost of pushing the controls down.
4. **The Receipt only covers two attempts.** Three or four would need horizontal scrolling or a "compare
   two" picker. At 1920 px the diff could sit beside the matrix; it is still stacked under it.
5. **Long thread titles truncate in the 248 px sidebar,** as they do in T3 Code. Rows have no hover title
   yet, so the full name is only in the toolbar and the palette.
6. **Done when items truncate when a panel is open.** At 1440 px with the peek open, the conversation is
   about 700 px wide and the strip cuts "Held queue entries replay after an engine re…" and the test
   command. The full text is in the tooltip. Letting the items wrap would cost the strip a line, which
   rule 4 weighs against.
7. **The peek's compact composer is icon-only** for access and effort. That keeps the 380 px pane clean,
   but people discover what the icons mean through tooltips.
8. **Only the Windows rendering was seen.** Faces are Segoe UI Variable and Cascadia. macOS (SF Pro, the
   traffic lights in the sidebar row) is specified in system.md but was never rendered.
9. **No screen-reader pass.** Roles, labels and keyboard paths exist for the main flows. Focus order in
   menus and the palette is basic, and the matrix table hasn't been checked with a reader.
10. **Inline code spacing.** Code chips have a filled background, so "( queue/store.ts )" still looks as if
    it has spaces inside the parentheses. Dropping the fill (mono text alone) would fix that but makes
    code harder to spot in prose. Left as is.
11. **The brand mark follows the accent.** That keeps one colour per screen, but with a blue accent the
    logo is blue. If Morgan wants the mark always orange, that is a one-line token change
    (`--mark-*` from a fixed hue).
12. **The terminal is a mock.** Several shells show as a "+" in the pane header, with no design yet for
    switching between them beyond stacked panes.
