# Motion

Feedback rules 8, 15 and 16: beautiful motion on every open and close, quick, smooth, interruptible,
never in the way, and only `transform` and `opacity`. The round 3.1 clips
([`../round3.1/motion/`](../round3.1/motion/)) show these values at real speed.

## Tokens

| Token | Value | For |
| --- | --- | --- |
| `--dur-1` | 100 ms | tooltips, hover reveals, small fades |
| `--dur-2` | 150 ms | menus and popovers in, view and tab cross-fades |
| `--dur-3` | 200 ms | arrivals: rows, cards, sheets, layers, the palette, dialogs |
| `--dur-4` | 280 ms | moves: sidebar, Agents panel, drawer, a pushed view, FLIP, shared elements |
| `--dur-5` | 420 ms | pops (a dot, a tick, a count): the overshoot needs time to settle |
| `--dur-exit` | 120 ms | every exit |
| `--dur-layer-exit` | 170 ms | a layer closing: a 6 px drop and fade |
| `--dur-sheen` | 900 ms | the one sweep of light across a landing card, once |
| `--stagger` | 40 ms | items arriving together |
| `--delay-room` | 90 ms | an arrival that waits for room (below) |
| `--delay-push` | 72 ms | the arriving view starts this long after the leaving one |
| `--tip-delay` · `--tip-warm` | 450 · 600 ms | tooltip delay · then instant while warm |
| `--rise` · `--nudge` · `--push` | 8 · 12 · 24 px | how far things travel in |
| `--pop-from` | 0.96 | menus and popovers grow from this scale |

**Curves.** Every curve that answers a click starts at full speed: nothing waits a frame to begin.

| Curve | For | Shape |
| --- | --- | --- |
| `--ease-glide` cubic-bezier(.25, 1, .5, 1) | moves | 4× start speed; 80% there at 33% of the time, 99% at 71% |
| `--ease-out` cubic-bezier(.16, 1, .3, 1) | arrivals that fade, rise or scale | 6.2× start speed; 80% at 23% |
| `--ease-in` cubic-bezier(.5, 0, .75, 0) | exits that move | accelerates away; exit fades are linear |
| `--ease-in-out` cubic-bezier(.45, 0, .25, 1) | the landing sheen only | |
| `--spring-snap` `linear(…)` ζ 0.8 | a knob, a chevron, a card settling | peaks at 102.7% |
| `--spring-pop` `linear(…)` ζ 0.62 | a dot, a tick, a count appearing | peaks at 110.6% |

Measured in the prototype, the sidebar after a click: 21% of the way at 16 ms, 141 px at 50 ms,
213 px at 100 ms, done at 233 ms. That is the feel to match.

**In code.** The production build writes `170ms` as `.17s`: read a token through `readNumber`, never `parseFloat`.
CSS transitions use the tokens directly. Web Animations read them through
`timing("dur-4", "ease-glide")` from `src/theme/tokens.ts`, so both run on one clock and reduced motion
is one switch.

## The rules

1. **Animate only `transform` and `opacity`.** The sidebar, the Agents panel and the drawer slide with
   transforms. What they uncover moves with **FLIP**: measure, change the layout once, then transform
   from the old place to the new. Nothing animates width, height, top, left, colour, shadow or blur.
2. **Every animation can be interrupted.** A new change cancels a running move and starts from where
   things are on screen (measure including running transforms). No animation blocks input; no code
   waits for an animation to end before acting.
3. **Exits are faster than arrivals** (120 ms) and their fades are linear, so a departure is mostly gone
   before anything takes its place. A whole view that is pushed away fades on `--ease-out`, and its
   replacement starts `--delay-push` (72 ms) later, so the two are never drawn over each other.
4. **Nothing is drawn over anything else in passing:**
   - **ride:** an arrival right after an item that moves travels with it. New content at the end of a
     scrolling list comes in with the list as one piece; a sent message never crosses the text above it.
   - **room:** an arrival in the middle of a list waits `--delay-room` while the items after it make
     room, and draws above them (the request card arriving, on its own times below).
   - **gap:** items that close a departure's gap wait `--delay-room` for it to fade (an Inbox row
     answered).
5. **A move inside a moving container only adds its own part**, so nested FLIPs never double.
6. **Hover and press fills are instant.** A fill that fades in feels slow. Hover-revealed actions fade in
   at `--dur-1` so sweeping the pointer down a list doesn't flicker.
7. **Nothing loops forever** except a spinner while something really runs, and every spinner turns in
   step (one shared phase): ten working agents read as one rhythm. The idle brand mark animates only
   while on screen and the window is visible (below).
8. **While a resize handle is dragged, nothing animates,** so the edge follows the pointer exactly.
9. **Appearance changes are instant.** Cross-fading every colour repaints the whole window.
10. **The UI never animates a state the engine didn't report.** A timer may count up from an engine
    timestamp; it never decides that something started, finished or failed.

## Every open and close

| Surface | Opens | Closes |
| --- | --- | --- |
| **Sidebar** (Ctrl+B) | slides in 256 px from the left, `--dur-4` glide; the toolbar's left group and the conversation column FLIP in the same frames | the reverse; then hidden from the accessibility tree |
| **Sidebar peek** (narrow window) | the same slide, over the content, `--shadow-3` | the reverse, on an outside click or Esc |
| **Agents panel** (its button, Ctrl+Shift+A) | slides in from the right edge, `--dur-4` glide; the conversation re-centres with FLIP in the same frames (both 83% there at 100 ms); the button's pressed fill is instant | the reverse |
| **Agents panel, under 800 px** | slides over the conversation with `--shadow-3` | the reverse; a row click also closes it |
| **Run / Terminal drawer** (Ctrl+J, Ctrl+`, Run) | rises from the bottom edge, `--dur-4` glide; the composer rides up in the same frames and the conversation keeps its last line in view | the reverse |
| **Drawer tab change** | the body cross-fades in place, `--dur-2` | |
| **Sub-agent (push)** | the thread slides 12 px left and clears (120 ms, ease-out); the agent's view comes in from `--push` (24 px) right, `--dur-4` glide, 72 ms later; the thread's title travels from the crumb into the Back button (translate only), the back arrow fades in once the title has passed; the thread's own toolbar controls leave with it and the agent's arrive with its view | **Back (pop):** the mirror image; the thread returns at the scroll position you left, the row you came from glows once (`--fill-selected`, 1.4 s, opacity only) and takes keyboard focus |
| **Layer** (Settings, a project, Add project) | fades in (`--dur-2`) and settles from 12 px (`--dur-3`, out); the sidebar row of what it shows becomes current | a 6 px drop and fade, `--dur-layer-exit` |
| **Section change in a layer** | the selection glides to the new row (shared element, `--dur-4`); the content cross-fades (`--dur-2`) | |
| **Another choice in a segmented control** (effort levels included) | the raised thumb glides to it (shared element, `--dur-4`); it's simply there when the control first shows or its choices change | |
| **Menu, popover, picker, sheet** | grows from `--pop-from` at its anchor's corner and fades, `--dur-2` out | fades, 120 ms |
| **Palette** (Ctrl+K) | the scrim fades; the palette drops 8 px and grows from 0.98, `--dur-3`. Results re-rank with no motion: typing must feel instant | fades, 120 ms |
| **Dialog** | the scrim fades in (`--dur-2`); the dialog rises `--rise` and grows from 0.98, `--dur-3` out | fades and shrinks to 0.98, 120 ms |
| **Toast** | rises `--rise` and fades, `--dur-3` out | fades, 120 ms; the rest close the gap after `--delay-room` |
| **Tooltip** | fades in, `--dur-1`, after 450 ms; instantly while warm | disappears at once |
| **Disclosure** (work log, answered requests, project fold) | the chevron turns (`--dur-3`, snap); rows fade in (`--dur-2`, 24 ms apart) and what follows moves down (FLIP, `--dur-4` glide) | the reverse |
| **First-run setup, and the tour** | on the app's start: there whole, with no fade, since the app would show through it. Opened over the app: fades in over the window, `--dur-2` | left for the app: [the way in](#the-first-run). Closed over what was under it (the tour, or a setup opened again): fades, `--dur-layer-exit` |

## The first run

| Moment | Motion |
| --- | --- |
| The welcome | still water with "Click anywhere to start" in it, for as long as the user likes. A click hits it right there, and the rings run out ([3.8 s](#the-water-before-it)). Then [the scene](#the-welcome-scene), 21.4 s, with no controls over it: nothing skips it. When it settles, the heading's words rise 70 ms apart, then the line (340 ms) and the buttons (460 ms). Coming back shows the settled scene and the words at once |
| Welcome → first step | the big mark travels to the top corner and becomes the small one (560 ms, eased in and out): a long way, so slower than a step |
| Step to step | the old step fades and moves `--nudge`; the new one comes in from `--push`, `--dur-4` glide, its parts `--stagger` apart. Back mirrors it. The top and the foot stay still |
| A tour stop | the names make room with FLIP; the picture plays once, on 260 ms beats, and rests on a frame that says it all. Nothing loops |
| Setup → the app | 820 ms, once (`onboarding/enter.ts`). The step shrinks to 0.97 and fades (`--dur-3`), the top and foot fade (`--dur-exit`). From the first frame the small mark leaves its corner, over everything, and grows into New thread's (660 ms, eased in and out). The sidebar slides in with it (580 ms, after 80), the toolbar fades in (300 ms, after 300), and the heading, the composer and the row under it rise 28 px and fade in (420 ms, 60 ms apart, after 280). The composer has the focus from the start |

- The setup's background is the app's canvas, so it's just taken away: at once, or when a page that's still loading
  or a closing Settings is done (420 ms at most).
- **Start your first thread, Skip the tour, Finish later, Esc and Look around first** all go this way. From the welcome it's
  the big mark that shrinks into New thread's. On a page other than New thread the page rises as one piece and no mark travels.
- Ctrl+B, or opening the setup again, drops what still runs.

Under Reduced the water lies still and a click only fades it away, the scene still plays (decisions/0017), the words fade in whole; the marks don't travel, the setup only fades away at its end, and each picture starts on its last frame.

## Moments inside a thread

| Moment | Motion |
| --- | --- |
| Sending a message | the field clears in the same frame; the bubble rises 8 px (`--dur-3`, out). A queued message flies from its queue row to its place in the timeline (shared element, `--dur-4` × 1.2) |
| New thread → first send | the composer glides from the middle to the bottom (shared element, 480 ms, eased in and out with `cubic-bezier(.45, 0, .15, 1)` so it's seen to travel) and works from its first frame; the row under it clears (120 ms), the mark and heading rise 12 px and fade (220 ms), and the conversation rises 8 px into their place once they're mostly gone (180 ms in). The new-thread screen stays still until the thread is there to draw. It never reads the motion setting (decisions/0017; `frame/glide.ts`) |
| An agent writes | nothing moves: the view stays where it is, even at the end, and "Jump to latest" shows once there's more below. Only you move the conversation: what you send brings its end into view, and Jump goes to the latest without following it (`timeline/stick.ts`) |
| A long conversation at its end | half a second after you're back there, the older messages are let go and only the latest stay loaded (at least 100, and enough to fill twice the view and the room above it). Nothing on screen moves; scrolling up loads them again. Never while you read further up, select text, have a visual open full size, jump to a passage or share the thread (`timeline/useTranscriptWindow.ts`, `timeline/window.ts`) |
| Scrolling a conversation | its scrollbar shows (`--dur-2`) while you scroll, drag it or point at it, and fades out (`--dur-5`) two seconds after. With reduced motion it comes and goes without the fade (`timeline/scrollbar.ts`) |
| Opening a thread | it shows its end from its first frame, or the loading shape until its messages are here; nothing slides |
| A notice, a queued message or attached images come or go at the composer | the composer glides to its new place on the first send's curve (360 ms, a shorter trip). In a thread the conversation keeps its last line in view and rides with it, unless you've scrolled up; on New thread the mark, the heading and the row under the box glide too. For images, the box's top edge moves and the field stays put. What arrives fades in and rises 8 px (220 ms, after 90 ms; images after 160 ms, once the box has grown); what goes fades where it was (120 ms). Typing that grows the field stays instant. It never reads the motion setting (decisions/0017; `frame/composerGlide.ts`) |
| A request, a question or a "Waiting for you" card arriving | the conversation glides up to make room, as for a notice at the composer (360 ms, the same curve), unless you've scrolled up. The card is in its place and answers from its first frame; it fades in (200 ms) and drops 12 px with snap (280 ms) after 180 ms, once its room is mostly clear, or at once when nothing has to move. One accent ring leaves its edge (1.1 s); the sidebar dot and Inbox count pop. A card that was there when the thread opened plays nothing. It never reads the motion setting (decisions/0017; `frame/cardGlide.ts`, `frame/conversationGlide.ts`) |
| Answering a request, or it's withdrawn | the card shrinks to 0.98 and fades where it was (120 ms), from however far in it was; the conversation and the other cards glide into its room in the same frames (360 ms; the curve starts slowly, so the card is mostly gone first). The record line comes with the conversation. A conversation you've scrolled up stays where you're reading. It never reads the motion setting |
| Checks running → passed | each spinner fades and its tick pops (`--dur-5`, pop), as the engine reports them |
| Run landing | the landing card rides in with the conversation (`--dur-4`); one sheen crosses it 260 ms later; the sidebar glyph pops from spinner to ink dot |
| Run started (F5) | the Run control morphs ▶ Run → ◌ Starting 0:00 → ● Running; the drawer opens on Run if closed; output lines arrive 24 ms apart; the live dot pops |
| A sub-agent starts, or leaves the list (the Agents panel) | the new one takes the top place: it fades in (220 ms) and comes down 8 px into it, after 90 ms, while the ones below glide down one place (360 ms, the first send's curve). One that finishes fades where it was (120 ms) and the rows below glide up; the "5 done" line takes the count. A change halfway carries on from where the rows are. Opening a thread, or the panel, plays nothing for agents that were there. The Agents button's count pops. It never reads the motion setting (decisions/0017; `frame/agentsGlide.ts`) |
| Agents at work, in the conversation | their line arrives like any record and stays one line. While any works its glyph turns; when they are done the tick pops. The count changes in place. Pressed, the panel slides in as from its button and their rows glow once |
| A status glyph changes | the new glyph pops in (spring-pop); a spinner fades out. The pop is how the eye finds the change |
| An item comes into the Inbox, or leaves it | a new one fades in and comes down 8 px into its place after 90 ms, while those below glide down to make room (360 ms). One that leaves (answered, seen, at work again) slides 16 px left and fades (120 ms), and the rest close the gap after 90 ms. A thread opened from the Inbox leaves 260 ms after the user is back on the page, once it can be watched. Only the engine's changes play: nothing arrives or leaves when the page opens, a card opens in place or Working unfolds. J/K moves the selection at once (`inbox/glide.ts`) |
| A project is removed (its ⋯ menu, or Edit) | nothing moves until the engine reports it gone. As the dialog fades, its rows slip 20 px left and fade, one after another from the last up (170 ms each, their starts at most 90 ms apart); after 80 ms what's below glides up into the room (300 ms, the first send's curve), about 380 ms in all. In a list scrolled to its end it's what's above that comes down, so the rows clear from the first. Its threads' rows stay until the project goes, so it leaves in one piece. If it was open, its page fades (200 ms) over New thread in the same moment. It never reads the motion setting (decisions/0017; `frame/projectsGlide.tsx`, `frame/viewFade.ts`) |
| Usage chart | bars grow from the baseline (scaleY, 420 ms glide), 40 ms apart, once per visit |

## The animated mark

`brand/AnimatedMythraLogo.tsx`, wherever the big mark appears (New thread and its Welcome). It never reads
the motion setting (decisions/0017).

| Part | Motion |
| --- | --- |
| Arriving | the four pieces fly together, 900 ms each, 120 ms apart |
| Idle | every 5.6 s the pieces drift gently apart and settle back together, ease-in-out, each 350 ms after the last. The timing is the original website's; the distance is 2.5 times its own for the smaller mark, so about 5 px at 120 px. A sheen crosses every 7.5 s |
| The `>` | blinks every 1.1 s, through idle and hover alike: cream on a dark canvas, ink on a light one |
| Hover, click or tap | the pieces come apart over 500 ms, and an idle drift glides back to nothing in the same 500 ms, so the apart pose is always the same. Leaving brings them together (900 ms); the idle drift starts again from rest 1.3 s after |

## The welcome scene

`brand/welcome-scene/`, the first thing onboarding shows. It waits for the user in [still water](#the-water-before-it),
plays once, 21.4 s, then idles. It never reads the
motion setting (decisions/0017). `timeline.ts` holds every time below. Its clock starts at −8: a flower is drawn
and dances before 0, and the bunch it becomes part of plays from there. The camera is still over the paper, then moves without a break.

| From | What happens | Camera |
| --- | --- | --- |
| −8 s | a blank sheet, in the app's own canvas colour | still, over the paper |
| −7.6 s | a graphite pencil draws a poppy: a faint circle, the petals, the stem, two leaves. On a dark canvas its lines are silver, as on black paper | still |
| −5.3 s | coral, green and wine pencils colour it in, each filling its own part with strokes along the petals and veins | still |
| −3.6 s | the drawing comes alive as in an old animated film: it winds up to the left, swings right and back, petals folding and opening, leaves lifting in turn. 17 drawings, each held two or three 24ths of a second, every one lined and hatched afresh | still |
| −1.9 s | mid-swing, the drawing turns real from its heart outwards, line on line, and the dance goes on in every frame until it runs out at −0.1: it's the big poppy at the top of the bunch, still wearing its drawing | starts back and down |
| −1.4 s | the other stems come up round it as shoots, then leaves and the first flowers | arrives low, facing the bunch |
| 0 s | a bunch of flowers opens from bud, stirring in the wind | low and close, drifting round |
| 2.2 s | the stems let go; the flowers lift and turn, each to the side it was already on | rises to look straight down |
| 4.9 s | they land as the mark: amber sides, coral middle, wine fold, daisies for the caret | still |
| 5.1 s | autumn leaves (maple, oak, beech) drop turning onto them, corner to corner, until they cover the whole mark; a few lie over its edge. The caret's daisies lie on top | leans |
| 6.2 s | they lie there; grass grows under them, held down and unseen | leans further, for its depth |
| 7.1 s | a gust crosses from left to right in about 1.3 s: each leaf shivers, lifts at its windward side, and tumbles off the right of the screen. The grass springs up where it lay. The last is gone by about 9 | still leaning |
| 9.35 s | a circuit board sweeps in from the left; parts drop on, copper draws itself, signals run | swings round |
| 10.9 s | a blueprint comes down it; glyphs, a rule, a set square; a compass draws a circle | steps back |
| 12.1 s | the mark's own enamel spreads from the caret; the tools leave; flowers grow round two corners | settles over it |
| 13.4 s | the pieces breathe apart and back (5.6 s, as the animated mark's), a sheen every 7.5 s, the caret dims slowly | floats, a few degrees |

- **The fold is always darkest, the middle deep and the sides bright,** in every living material and the drawing,
  so the mark is read before its outline is. Each change crosses it its own way.
- **The drawing is made from the flower's own shapes** (`hero.ts`, `sketch.ts`), seen by the opening's camera, so it isn't
  crossfaded; the film's drawings use the same poses as the real flower (`cel.ts`): the flower's surface first carries the drawing, then its own colour and light.
- **Nothing skips it** once it has started: no click, no key, no button, and the setup's own keys and × wait until it has settled. Someone who
  has seen it in this window gets the settled frame (a 320 ms fade).
- **It gives way before it stutters:** when 24 frames average 21 ms or more it lowers its sharpness, then its shadows,
  in three steps; still over 55 ms for five such windows in a row (over 6 s), it goes to the settled frame. Settled, it draws about 30 frames a second.
- **It stops** while the window isn't in front of the user (behind another program, minimized, in the tray) or it's off
  screen, and carries on from the same moment. A window that opens behind another plays it when the user gets there.
- **Paper Waltz** starts on the blank sheet, once the click's rings are gone. The click that starts it all lets the
  browser play it, and it's loaded and decoded while the rings run. The music and effects follow the scene clock, including pauses.
  The final note dies away under the welcome text. The idle mark, a return to the settled scene and the
  fallback mark are silent. If audio can't play, the picture and controls keep their usual timing.
- **Without WebGL2 on a real graphics card,** or if the card is lost, the animated mark stands in its place.
- **Before the click** nothing plays. Only the recorded water drop is loaded and decoded (unless motion is reduced). The computer's sound is opened, suspended: opening it on the click
  would hold back the first frame of the splash by some 70 ms.
- It isn't bound by rule 1 (`transform` and `opacity`): it's one canvas, and nothing in the page moves.

### The water before it

`pond.ts` (what happens when), `water.ts` and `water-shaders.ts` (how it's done), `water-drop.m4a` (its one sound).

| From the click | What happens |
| --- | --- |
| before it | the sheet the scene starts on, under a little water: slightly cooler, a touch deeper at the edges. The prompt lies under it and bends as waves pass over it |
| the pointer moves | a stick through the water: it leaves a V of small waves that spreads behind it and dies away in about 2 s |
| 0 s | the click is the impact, as if a drop hit there, with the sound of a single recorded drop. The next frame shows it. It throws up nine droplets, each landing with a ring of its own, and the surface swings up and down a few times, which makes the rings |
| 0.1 to 2.2 s | the rings spread at 280 px a second. The first one washes the prompt away |
| 1.7 to 3.8 s | the rings run out and the water goes from the sheet. The scene's clock starts at −8 on exactly that sheet |

- **It's a real surface.** A field of heights, one point for every 4 px, follows the wave equation in steps of at most 1/120 s:
  two float textures, each step drawn from one into the other. Stick, click and droplets only push it; the wake and the
  rings come by themselves. It goes on 16 points past the window, where waves run out instead of coming back.
- **What's seen** is a photo of the scene's own blank sheet, bent by the slope of the surface and lit from the upper left, as
  the drawing is. A flat surface shows it unchanged but for the water's colour, so the scene begins without a seam.
- **Still, it costs nothing.** 3 s after the pointer stops the surface is flat and no frame is drawn until it moves
  again. It stops with the scene when the window isn't in front, and its textures are freed before the first pencil.
- **Starting it.** A click anywhere but on the window's own buttons, or Enter or Space, which hit the middle. A mouse starts it as its
  button goes down; a finger, and a click on the bar along the top (which also moves the window), as it comes up. For a screen reader
  the prompt is a button. A click that also brings the window forward counts, on Windows; on a Mac the system keeps that one
  to itself, as it does in any app, and the next starts it.
- **Reduced motion:** no wake, no splash and no drop sound. The click fades the water from the sheet in 700 ms.
- **Where the graphics card can't draw into float textures,** the prompt lies on the plain sheet and a click starts the scene at once.
- Someone who has seen the scene in this window doesn't meet the water again; **Open setup** shows it from the start.

## Reduced motion

Settings › Appearance › Motion is Full (the default) or Reduced, as `data-motion="full" | "reduced"` on
`<html>`. The OS's own setting is never read (decisions/0017, decision 6). Under Reduced, `tokens.css` changes the
tokens, so most components need nothing:

- nothing travels: `--rise`, `--nudge`, `--push` are 0 and `--pop-from` is 1; moves (`--dur-4`, `--dur-5`)
  take 1 ms, so positions change at once;
- arrivals and exits are quick cross-fades (90 ms and 60 ms); nothing staggers or waits for room;
- components must also: make spinners pulse instead of turning; drop the landing sheen.
  In a CSS module: `:global([data-motion="reduced"]) .spinner { … }`; in Tailwind: `motion-reduce:`.

## Performance budget

| What | Budget |
| --- | --- |
| Input to the next paint | under 50 ms, typically one frame |
| Animation | 60 fps, with no long task over 50 ms while anything moves |
| Switching threads | under 100 ms to the first paint of the new thread |
| Opening the app | first paint under 500 ms, where you were, or on the Inbox when it has news (no splash) |

How to stay inside it:

1. `transform` and `opacity` only; `will-change` only while something moves, then removed (timeline rows
   keep theirs, rule 5). A spinner that can turn for hours takes thousands of turns per iteration
   (`ui/Icon.module.css`): as each iteration ends, the browser runs the whole page at the display's
   full rate for a moment.
2. **Read, then write:** measure every rect first, change the DOM once, then start animations. Never
   interleave measuring and writing in a loop.
3. **Virtualize everything that grows:** the timeline, the sidebar, Run output and terminal scrollback,
   diffs, the Inbox, palette results. A long thread costs what a short one does.
4. **Stream whole words:** the engine sends text every 50 ms, a reply shows up to its last whole word
   (a table row or a fence's first line once it's complete), and only the block being written draws
   again (`timeline/markdown/settled.ts`). Shiki highlights in a worker.
5. `content-visibility: auto` for off-screen blocks with a `contain-intrinsic-size` from their last
   height; `contain: layout paint` on the sidebar, the Agents panel, the drawer and each timeline item.
   Timeline rows are layers of their own, so scrolling moves them instead of drawing them again at every
   step. `timeline.module.css` says how that leaves the text's antialiasing as it is.
6. **Timers update text, not trees:** "Running 4:13" changes one text node once a second. Relative ages
   update once a minute, all together; the Agents panel's ages are coarse ("3m").
7. No blur or `backdrop-filter` on large surfaces; shadows only on small floating things.
8. Batch engine events per animation frame; never one bridge message per token.
9. Test on an integrated GPU at 150% scaling, the common Windows laptop. A 2,000-item thread must scroll
   end to end at 60 fps.
