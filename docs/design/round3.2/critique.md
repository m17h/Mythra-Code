# Critique log (round 3.2)

Two loops. Each one captured the whole set in light and dark at full size, I looked at every shot,
fixed what was wrong, and captured again. The clips were then recorded and checked frame by frame on
their contact sheets. Mid-clip GIF frames were also decoded back to images, to check that the
transparent "unchanged" pixels composite correctly.

## Loop 1: the first full set

| Seen in | Problem | Fix |
| --- | --- | --- |
| `a-visuals`, `e-full-chart` | The chart was clipped in its frame. At full size it drew 141 px wide in a 1080 px stage. | The kind class `chart` collided with Usage's `.chart` rule. Kind classes are now prefixed (`k-chart`). |
| `e-`, `h-` | The full-size backdrop was 97% opaque, and the app's text ghosted through behind the visual. | The backdrop is now opaque. |
| `e-`, `h-` | Close was a bare × beside the window's own ×: two identical marks 140 px apart. | Close is a labelled button ("Close Esc"), pushed right and set off by a divider. |
| `f-full-source` | In the source view, tag names showed as grey blocks. | The highlighter's `.sk` class was the skeleton loader's. Its classes are now prefixed `h-`. |
| `g-full-html` | The page reflowed at 1240 px into a short layout in a tall, empty stage. | A page is drawn at the width it was written for and scaled up, so it looks as it does in the frame. The stage is capped at 1080 px. |
| `d-visual-loading` | The loading frame sat under the composer, and its label was hidden. | The shot scrolls to it. |
| `o-quit-dialog` | It said 11 agents, while the Agents button said 10 sub-agents, and the panel showed a third thread's agent at work. | The count is everything quitting stops: each running thread's agent, plus every sub-agent working, waiting or queued, even under a thread that waits on you. It is now 12, over three threads. |
| `l-`, `m-` | The two logos for "Same provider as the thread" overlapped into one smudge. | They are side by side, with a 4 px gap. |
| `s-usage` | Usage said "OpenAI API key" and "Anthropic API key" where Settings says "Codex API key" and "Claude API key". The plan rows had no logos. | The labels match Settings, and the plans carry their logos. |

## Loop 2: the fixes, and what the clips showed

| Seen in | Problem | Fix |
| --- | --- | --- |
| `a-`, `g-` | The HTML explainer left about 70 px of empty page under its last line, both inline and at full size. | The page's declared shape is now 720 × 282. See weakness 1: the real fix is the engine. |
| `02-settings-and-quit` (recording) | Settings opened on Appearance, as in 3.1, so the close setting needed a click to find. | Settings opens on General, the first section. |
| `n-settings-subagents` | The guidance box came filled in, but decision 0008 §3 says it ships empty. | It ships empty and shows the example placeholder. The 1920 shot uses `guide=filled` to show it in use. |
| `logos.js`, README | The logo notes claimed more brand guidance than the kits state. | They now say what the files are and how they're used. |
| `01-visuals` contact sheets | The open and close motions are continuous. In the first frames the stage starts exactly on the frame's rectangle and the backdrop fades in under it; on close, the screenshot lands in its own frame and the frame reappears only after the motion ends. | No change. |
| `02-settings-and-quit` contact sheets | The dialog settles in within about 120 ms, with Cancel focused. | No change. |
| GIFs | 0.9 to 1.6 MB each at 960 px. A decoded mid-clip frame matches the WebM's. | No change. |

## The colour check

The chart uses one hue at two steps. The first pair, checked while writing this log, failed:

| Mode | Before | After | Validator |
| --- | --- | --- | --- |
| Light | `#a9c6ef` | `#2470d0` | The pale step failed the lightness band and the chroma floor (it reads grey) |
| Dark | `#3d5f8c` | `#6aa8f5` | Failed lightness (after) and chroma (before) |

So both pairs were re-stepped, and the chart shots and `01-visuals` re-recorded:

| Mode | Before | After | Validator |
| --- | --- | --- | --- |
| Light | `#7fa9e8` | `#1f63c0` | Passes. ΔE 21.9 under protanopia, 22.6 normal |
| Dark | `#3a66ad` | `#629ff0` | Passes. ΔE 18.2 under deuteranopia, 18.3 normal |

The "before" step stays under 3:1 against the surface in both modes, which the validator flags as a
warning. Its relief is in place: every dot carries its value as text, and the legend names both
series. Identity never rests on colour alone.

## Rules 22–26

| Rule | Where it stands |
| --- | --- |
| 22 Real logos | Met. The official Claude Spark (Clay) and Codex mark appear in every place a model or provider is named (ia.md §11): `q-`, `r-`, `s-`, `p-`, `m-`, `n-`, `t-`. The source of each is in the README. Only the two providers' logos appear (0008 §4). |
| 23 Visuals in the chat | Met for chart, page, screenshot and generated image. Each has a frame with title and caption, one click to full size with an animated open and close (`01-visuals`), Source for charts and pages, Copy and Save for images, and loading and blocked states, in light and dark (`a-` to `i-`). Mermaid and raw SVG use the page frame but aren't shown (weakness 3). |
| 24 Rename Desk | Met: Inbox (decided in 0008). The subtitle says what lands there and the empty state says what will (`j-`, `k-`); the reasoning is in ia.md §2. |
| 25 Settings | Met. Thread titles has a switch and a "Written by" picker with logos and a default (`l-`, `m-`). "When I close the window" offers Quit (default) or the tray. The quit dialog has Stop and quit and Cancel (`o-`). The Sub-agents section is new (`n-`). Settings is shown opening and closing (`02-settings-and-quit`), and where each setting sits is in ia.md §3. |
| 26 Clips on a phone | Met. Every clip is a GIF (960 px, about 17 fps, under 2 MB) next to its WebM. |

**Round 3.1 weak spots:**

| 3.1 weak spot | Now |
| --- | --- |
| 1 Done when shows twice | Fixed: you act on the lines themselves, and About this thread only summarises (`u-`, `v-`; ia.md §8) |
| 4 Nested sub-agents | Closed by decision 0008 §2: one level only |
| 5 Two kinds of Back | Fixed: Back, Esc and Alt+← all go to the agent's own thread (`04-subagent-and-back`; ia.md §5) |
| 7 No arrow keys in the panel | Fixed: one Tab stop, then ↑ ↓ Home End (`x-`, `03-agents-logos`) |
| 8 Drawer height at 800 px | Fixed: 220 px by default on an 800 px window (`w-`) |
| 12 Remote agents | Gone with machine grouping (0008 §5) |

## Remaining weaknesses

1. **A page's height is a guess.** The frame takes the shape the agent declares. If the declaration is
   too tall, there is empty space; if it is too short, the page is clipped. This round got it wrong
   twice. The real frame should take its height from the page itself, by a message from inside the
   sandbox, with a maximum and a "Show all" for anything taller.
2. **Only one chart form is designed.** The dumbbell is drawn and checked. Bars, lines and areas follow
   the same rules, but aren't drawn yet, and the chart spec's schema isn't written.
3. **Mermaid and raw SVG** (decision 0007 §1) would use the page frame. Neither is shown, and Mermaid
   needs its own theme mapping.
4. **A thread with many visuals** is a long scroll. There's no way to fold old ones, and the pager
   ("2 of 5") is the only overview.
5. **Hover tips in the full-size view** can appear under the pointer left from the click that opened it
   (seen in `01-visuals`). The tip should wait for the pointer to move.
6. **The full-size view's focus handling is basic.** It hasn't been checked with a screen reader, and
   focus isn't trapped inside it.
7. **The quit dialog lists threads, not agents.** With many threads it needs a cap ("and 4 more").
   What the tray icon and its menu show isn't designed.
8. **A generated title replacing the first-message title** has no motion yet. Decision 0007 says it
   replaces it when it arrives, and it should change in place, quietly.
9. **Titles still truncate at 1280** in the sidebar and the panel's group headers (3.1 weakness 2).
10. **The panel's activity line is cut at 280 px** (3.1 weakness 3).
11. **A sub-agent's terminal** must say where it runs (3.1 weakness 6).
12. **Below 800 px wide** isn't shot (3.1 weakness 9).
13. **The real app starts with Agents hidden.** Whether people find it from the count on its button
    hasn't been tried (3.1 weakness 10).
14. **A denial that hands a decision back to you** shows only as "1 denied" until the record is unfolded
    (3.1 weakness 11).
