# Design system (round 3.1)

Round 3's system, revised for rules 17 to 21: the Agents panel, the Run and Terminal drawer, the
sub-agent's thread in the main window, and the records that replaced the strip. Colours, type, the
composer and the motion system are round 3's.

The rules behind every screen in the prototype. [`tokens.css`](tokens.css) holds the values; this file
explains them, measures them and says how to use them. [`ia.md`](ia.md) says what goes where.
[`critique.md`](critique.md) says what still falls short.

## 1. Principles

1. **The conversation is the product.** The chrome stays quiet: hairline borders, translucent fills and
   three greys of text. Nothing decorates.
2. **The accent means "needs you",** and nothing else on a working screen. Primary buttons are ink,
   never the accent (rule 1).
3. **Every element has one home** (ia.md §13). Other places can open it, but they never copy it.
4. **The UI shows the state the engine reports.** A timer can count up from an engine timestamp. It
   never decides that something started, finished or failed.
5. **Motion explains a change:** where something came from and where it went. It is quick, it can be
   interrupted, and it never makes you wait (§8).
6. **Input comes first.** A click or key paints its result in the next frame. Nothing animates layout
   (§9).

## 2. Colour

### 2.1 The model

A theme is two inputs:

- a **canvas**: one hue and a small chroma. Every neutral is tinted by it.
- an **accent**: a hue and a chroma.

All colours are OKLCH. Derived colours (the request card's tint and border, diff rows) are
`color-mix()` of tokens, so a new theme or accent needs no new colour values.

Light and dark mirror each other's hierarchy. In both, the sidebar is the most recessed surface and the
conversation is the calmest. The dark palette is Astra's from round 2 (rule 13), re-expressed in OKLCH.
Light mode uses the same hue family.

### 2.2 Values (Mythra theme, orange accent)

Resolved by Chrome. Translucent tokens are shown flattened on `--bg-content`.

| Token | Role | Light | Dark |
| --- | --- | --- | --- |
| `--bg-app` | sidebar, window base | #f3f4f7 | #151618 |
| `--bg-panel` | the Agents panel, the drawer, page wells | #f7f9fc | #191a1c |
| `--bg-content` | conversation, pages | #ffffff | #1c1d1f |
| `--bg-raised` | composer, cards, inputs | #ffffff | #252628 |
| `--bg-sunken` | code, commands, terminal | #f4f6f9 | #17181a |
| `--bg-bubble` | your messages | #f0f1f3 | #2a2c2f |
| `--bg-overlay` | menus, palette, layers | #ffffff | #232427 |
| `--text-1` | titles, primary text | #1f2126 | #f2f2f3 |
| `--text-prose` | long reading | #393c41 | #ced2d9 |
| `--text-2` | secondary | #585b61 | #aaaeb4 |
| `--text-3` | meta, placeholders | #6c6f75 | #91959b |
| `--text-4` | disabled only | #a1a5ab | #66696f |
| `--line-1` | dividers (9% / 7.5% ink) | #ebebec | #2b2c2f |
| `--line-2` | control and card borders | #dededf | #38393b |
| `--line-3` | hover borders, handles | #c5c6c7 | #4b4c4f |
| `--fill-hover` | hover | #f4f4f4 | #28292b |
| `--fill-selected` | the current row | #eeefef | #303134 |
| `--fill-press` | pressed | #ebebec | #323335 |
| `--key` | the primary button | #25282d | #ebecee |
| `--accent` | needs-you dots, the arrival ring | #dd6c18 | #ff8e45 |
| `--accent-text` | "Needs you", the Desk count | #b84b0b | #ffa880 |
| `--accent-soft` | the request card | #fdf6f1 | #2c2522 |
| `--accent-line` | its border | #f5d3ba | #613f2a |
| `--positive` | passed, finished | #277358 | #80cdab |
| `--negative` | failed | #b34137 | #f59589 |
| `--live` | the Run dot | #2a9d67 | #65d097 |
| `--focus` | focus rings, resize handles | #4174b4 | #94bff3 |
| `--link` | links | #30629b | #9ecafa |
| `--chart-bar` | the neutral chart series | #ced1d8 | #45484d |

### 2.3 Rules for colour

- **Lines and fills are translucent** ink, so they sit on any surface without new tokens.
- **The accent only marks what needs you:**
  - the needs-you dot (sidebar, Desk, and the back button when its thread needs you);
  - the Desk count;
  - the request card's tint and border;
  - the one ring when a request arrives;
  - the usage meter when it is near a limit.

  Nothing else on a working screen is the accent. The current bar in the Usage chart is ink. The
  Agents panel, its button's count and the agents record never use it: a sub-agent never needs you.
- **Status is green and red only.** Stale evidence is ghosted (`--ghost`, 45% opacity), never yellow.
  Running is a grey spinner.
- **Focus and links use one blue,** which is never an accent preset, so a focus ring can't be mistaken
  for "needs you".
- No accent preset sits on a status hue (passed is 165°, failed is 28°). Graphite is the no-colour accent.
- **Themes:**
  - Mythra (cool grey, Astra's), Warm, Slate: change only the canvas hue and chroma.
  - High contrast: also strengthens text and lines.

### 2.4 Contrast (measured)

These are WCAG 2 ratios of the resolved colours (`tools/` in the scratchpad read them back from Chrome).
Text needs 4.5:1; dots and rings need 3:1.

| Pair | Mythra light | Mythra dark | Worst of all themes |
| --- | --- | --- | --- |
| `text-1` on content | 16.1 | 15.1 | 14.9 |
| `text-prose` on content | 11.1 | 11.1 | 11.0 |
| `text-2` on content | 6.8 | 7.6 | 6.8 |
| `text-3` on content | 5.0 | 5.6 | 5.0 |
| `text-3` on the sidebar (`bg-app`) | 4.6 | 6.0 | 4.6 |
| `text-3` on the Agents panel and the drawer (`bg-panel`) | 4.8 | 5.8 | 4.8 |
| `accent-text` on the request card | 4.85 | 8.0 | 4.85 |
| `accent` dot on the sidebar | 3.06 | 7.9 | 3.01 (amber) |
| `on-key` on `key` (primary button) | 14.8 | 14.3 | 14.3 |
| `positive` / `negative` on content | 5.7 / 5.6 | 9.0 / 7.7 | 5.6 |
| `focus` ring on content | 4.8 | 8.8 | 4.8 |

Two rows needed changes, made in critique loop 3:

- **Light `text-3`** was 4.1:1 on the sidebar. It went from L 0.565 to 0.54, and `text-2` from 0.5 to
  0.47 so the step between the two stays visible.
- **Light orange dots** were 2.6:1 on the sidebar. The orange went from L 0.697 to 0.655, and amber from
  0.72 to 0.65.

Every accent preset now meets both minimums in both modes, measured in all seven.

## 3. Type

The app uses the system's own faces:

- Windows: Segoe UI Variable (Text for UI, Display for headings) and Cascadia Mono.
- macOS: SF Pro and SF Mono.

Three weights (400, 500, 600). Never all caps. Numbers that change are tabular.

| Token | Size / line | Used for |
| --- | --- | --- |
| `--fs-caption` | 11 / 14 | keycaps, axis ticks |
| `--fs-meta` | 12 / 16 | ages, secondary facts, field hints |
| `--fs-ui` | 13 / 18 | buttons, chips, toolbar, inputs, table cells |
| `--fs-row` | 14 / 20 | sidebar and list rows, menus, labels |
| `--fs-body` | 15 / 24 | conversation prose (Appearance: 13 to 17) |
| `--fs-code` | 13 / 20 | code, commands, logs (follows the prose size) |
| `--fs-title` | 16 / 22 | layer and section titles |
| `--fs-heading` | 22 / 28 | page titles (Desk, Usage, a project) |
| `--fs-display` | 28 / 34 | the new-thread question |
| `--fs-hero` | 40 / 44 | the one figure on Usage |

Why these sizes:

- Chrome text is 13. Rows people read are 14. The conversation is 15, because it is read rather than
  scanned.
- Headings of 20 px and up get −0.011em tracking.
- Inline code in prose has no border. It sits on a `--fill-selected` wash at 0.9em with ligatures off,
  so `->` stays two characters.

## 4. Space, size and layout

**The grid.** Everything is on a 4 px grid: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64. The 2 and 6 steps
exist only for icon-to-text gaps and hairline insets.

**Density** scales what you click (rows, controls, list padding) by 0.875, 1 or 1.125. It never changes
the gaps between ideas.

**Sizes:**

| Token | Value | Notes |
| --- | --- | --- |
| `--row-h` | 30 | sidebar, menu and list rows |
| `--control-h` | 28 | buttons, chips, inputs; `-sm` 24, `-lg` 32 (the primary answer in a card) |
| `--toolbar-h` | 44 | also the height of a layer header |
| `--banner-h` | 36 | the engine-away banner |
| `--pane-head-h` | 40 | the drawer's tab row |
| `--sidebar-w` | 256 | resizable 220 to 360 |
| `--agents-w` | 21% of the window | the Agents panel: clamped 280 to 336; resizable 260 to 420 |
| `--drawer-h` | 32% of the window's height | Run and Terminal: clamped 200 to 360; resizable from 160 to 70% of the main area |
| `--conv-min` | 520 | the conversation is never narrower: the sidebar leaves first |
| `--measure` | 720 | the conversation column, centered |
| `--page-max` | 960 | Desk, Usage; a Receipt is 1080 |
| `--nav-w` | 200 | section lists in Settings, a project, setup |
| `--caption-zone` | 138 | three Windows caption buttons; every header leaves it free |

**Alignment rules:**

- One status-glyph column (16 px) in every list: sidebar, Desk, the Agents panel, the agents record,
  palette.
- Ages and counts are right-aligned and tabular.
- Row actions float over the age on hover, so the ages stay aligned (Desk, sidebar).

## 5. Shape, depth and brand

### 5.1 Radii

| Radius | Used for |
| --- | --- |
| 4 | keycaps, checkboxes, tags |
| 6 | buttons, chips, inputs, rows |
| 8 | menus, popovers, code wells |
| 12 | the request card, the landing card |
| 16 | the composer and the palette |

Nested corners subtract the inset: a segmented thumb is 6 − 2.

### 5.2 Borders

Borders do the work:

- Hairline `--line-2` on controls and cards.
- `--line-1` for dividers, drawn as an inset box-shadow so it never shifts the layout.

### 5.3 Elevation

Shadows only hint:

- `--shadow-1`: the segmented thumb, the switch knob, the landing card (the one card that marks an
  ending).
- `--shadow-composer`: the composer's own soft lift.
- `--shadow-2`: menus, popovers, tooltips.
- `--shadow-3`: the palette, the peeked sidebar, the Agents panel when it overlays (below 800 px).

Shadows are never animated (§9). Dark mode uses deeper, blacker shadows, because a lighter surface
already says "raised".

### 5.4 The brand mark

The Mythra mark keeps its own orange gradients whatever the accent (`--mark-*`). It appears in three
places:

- static, in the sidebar's brand row;
- animated, on the new-thread screen;
- as the project tile of Mythra Code itself.

The animated mark is the legacy one from `legacy/brand/` (the only 1.x asset that carries over),
redrawn with the same parts:

- the pieces assemble once (1.3 s);
- it idles only while it is on screen and the window is visible;
- it tilts toward the pointer;
- it stays still under reduced motion.

## 6. Icons and glyphs

### 6.1 Icons

The icons are one hand-drawn set (`icons.js`):

- a 1.5 px stroke on a 16 grid, with round caps;
- drawn at 14 in chips and menus, 16 in rows and toolbars, 12 in dense metadata.

Rules:

- An icon always has a text label or a tooltip.
- An icon is never coloured for decoration. The only coloured icons are status glyphs.

### 6.2 Status glyphs

One column, one meaning each, everywhere (the table is in ia.md §4):

- **Needs you:** a 7 px accent dot.
- **Ready to review:** a 6 px ink dot.
- **Running:** a grey spinner.
- **Failed:** a red ⊗.
- **Passed:** a green ✓ in a circle.
- **Queued:** a grey clock. A sub-agent waiting for its thread's agent uses it too.
- **Not proven yet:** a grey ring.
- **A sub-agent done:** a grey ✓; **stopped:** a grey ■. Not the green circle: an agent finishing is
  not a check passing, and twelve green circles would shout.

When a glyph changes, the new one pops in (spring-pop) and the spinner fades out. The pop is how your
eye finds the change.

## 7. Components

Each is listed with its anatomy, its states and its motion. Hover and press fills are instant, because
a fill that fades in feels slow. Only things that appear, leave or move are animated.

### 7.1 Controls

- **Button** (`.btn`): 28 high, 12 padding, 13 medium, 6 radius, hairline border on `--bg-raised`.
  - **Key** (ink, `.key`): the one primary action in a group.
  - **Ghost:** tertiary actions.
  - **lg** (32): the answers in a request card. **sm** (24): row actions.
  - Disabled is 45% opacity with no pointer events.
  - A button can carry its keycaps (Allow once `Ctrl` `Enter` shows in its tooltip).
- **Icon button** (`.ib`): 28 square. Hover fill; `--fill-selected` while pressed or while its menu is
  open.
- **Chip** (`.chip`): a borderless control with a value and a chevron, such as the model chip, access
  chip, checkout chip and project chip. A sub-value is in text-3 ("Opus 5.5 High").
- **Segmented control:** a quiet track with a raised thumb. The thumb glides to the new option as a
  shared element (d4, glide).
- **Switch:** the track changes colour at once; the knob springs (d3, spring-snap).
- **Menu** (`.pop`, `.mi`):
  - 30 px rows, icon at 14, the key hint on the right in text-3;
  - a separator is a full-bleed hairline;
  - a row of choices inside a menu (effort) is an `.mseg`, so it takes one click, not a second menu.
- **Tooltip:**
  - inverted in light mode, lifted in dark;
  - 12 px, with the shortcut's keycaps;
  - appears after 450 ms, then instantly while you move between controls (warm for 600 ms);
  - an overflowing title shows its full text as its tooltip, and only when it is cut off.
- **Keycaps:** 18 high, 11 px medium, on `--fill-quiet` with a 1 px bottom edge.

### 7.2 The shell

- **Sidebar rows:**
  - 30 high, glyph column, title, age on the right.
  - The current row is `--fill-selected` with text-1.
  - Hover reveals ⋯ over the age. A project row reveals + and ⚙ over its count.
  - **Sub-agent row:** only the one you are viewing is nested, under its thread: 26 high, indented,
    with a 2 px guide line, and it is the one filled row. Its thread's row reads in ink (text-1).
- **Toolbar:** sidebar toggle, then the crumb (project / **title ⌄**), the checkout chip, the Run
  control, the terminal, ⋯, a hairline divider and **Agents**. It spans the conversation and the Agents
  panel, so showing the panel moves no button. Caption buttons sit in the caption zone on the right.
  - At 1100 px of toolbar or less, with the sidebar open, the project name and its slash give way (the
    sidebar shows the project right above the thread); the checkout label shortens to 140 px.
- **Title button** (`.here-btn`): the thread's title with a small chevron; it opens **About this
  thread** (a sheet: Done when, Agents, Follow-up, each with its actions). In a sub-agent it opens
  **About this agent**.
- **Back button** (`.backb`): in a sub-agent's toolbar, first: a bordered pill, ← and the thread's
  title (96 to 300 px, it truncates last), with the accent dot when that thread needs you. Its tooltip
  shows Esc. A sub-agent's toolbar has no Run control (Run is its thread's app).
- **Run control:** a split button with a hairline border.
  - The main part shows ▶ Run, ◌ Starting, ● Running 4:13 or ● Exited.
  - The second part is ■ Stop or ↻ Run again.
  - The chevron opens the menu.
  - With the engine away it is drawn disabled, with the reason in its tooltip.
  - Every state is in [round 3's ia.md §5](../round3/ia.md#5-the-thread).
- **Agents button** (`.tb-agents`): the agents icon, "Agents" and a neutral count pill of the agents at
  work (working, waiting or queued; none: no pill). `--fill-selected` while the panel is open. Its name
  says the count ("Agents: 10 at work").
- **Agents panel** (`aside.agents`): docked on the right under the toolbar, `--agents-w` wide, on
  `--bg-panel` with a hairline on its left edge; resizable from its left edge.
  - Header: "Agents" (14 semibold) and the totals in text-3 ("7 working · 1 waiting · 2 queued").
  - A group per thread, hairlines between groups. The group header is a 28 px row in 12 px medium: the
    project tile and the thread's title (text-3; text-1 when you are in that thread or one of its
    agents).
  - Agent rows have two lines: glyph, name (text-1) and a coarse age ("3m"); then, under the name, the
    provider icon, model and what it is doing now (text-3, one line, truncated). The row of the agent
    you are viewing is `--fill-selected`.
  - Finished agents fold into one 28 px line, "› 5 done · 1 stopped", aligned with the names; open, each
    is one line with the time it took.
  - Empty: two sentences in text-3, top-aligned.
- **Drawer** (`.drawer`): under the conversation, as wide as it, `--drawer-h` high, on `--bg-panel`
  with a hairline on top; its top edge (a 9 px grab area) resizes it.
  - The 40 px tab row: **● Run** `pnpm dev`, **>_ Terminal** PowerShell (a second terminal adds
    "Terminal 2 · Git Bash", and each gets ×), + (pick a shell), then Clear (on Run) and Hide ⌄.
  - The body is the mono log; output fades out under the tab row over 14 px, so a line cut at the top
    reads as scrolled, not broken.
- **Layer** (Settings, a project, setup): covers the main area, never the sidebar.
  - The header has ← Back at the left (Esc), the title, and actions on the right. There is no second ✕
    beside the window's own.
  - A 200 px section list whose selection glides.
  - A footer only when there is something to commit (Create project).
- **Palette** (Ctrl+K): 640 wide at 13% from the top, with a 16 radius, the search field, then groups
  (Threads, Agents, Actions, Settings). Agents lists only the agents at work.
  - Each action shows its keys.
  - The footer says what Enter and Ctrl+Enter do.

### 7.3 The thread

- **Nothing above the conversation** (rule 18). The toolbar is the only chrome over it. The
  conversation scrolls under it, and its top 16 px fade like the composer's 24, so a line cut in half
  reads as scrolled (a painted gradient, not a mask, so it costs nothing to scroll).
- **Timeline items:**
  - the bubble (yours, right, `--bg-bubble`, 12 radius);
  - **pins** under the bubble, right-aligned like a footnote, at the meta size: "Done when" and
    "Follow-up" labels, then one line per criterion or follow-up with its glyph;
  - "Worked for…" lines (text-3, chevron);
  - prose (15/24, `--text-prose`);
  - **the agents record**: one two-line button. Line 1, chevron, "Started 12 agents" and the states in
    the five words; line 2, a shield and "Opus answered 5 requests from them: 4 allowed, 1 denied" in
    text-3. Unfolded: 30 px agent rows (glyph, name, model, time, ›), then "Requests Opus answered", one
    line each;
  - records (one line, ✓ or ⊗, the time; a sub-agent's "from" record has a grey icon);
  - checks;
  - the live line ("Waiting on 6 agents · 3m 12s").
- **A sub-agent's brief** sits where your message would, labelled "✳ Opus" above the bubble: in an
  agent's thread, Opus is the one asking, not you.
- **Request card** (Folio lineage, rule 6):
  - `--accent-soft` with a hairline `--accent-line` border, 16 padding, 12 radius;
  - only ever for the thread's own agent (decision 0006);
  - head: the dot, "**Opus** wants to run a command", "just now";
  - then why, the exact command in a sunken well with its folder (the folder moves under the command
    when the card's content is narrower than 560 px), and the answers: **Allow once** (key, lg), Allow
    for this thread, Deny, and Details ⌄ on the right.
  - It draws above the timeline (z-index 1 inside an isolated scroller) so content can slide under it.
- **Landing card:** `--bg-raised` with `--shadow-1`. It shows "Ready to review", the facts (Done when
  2 of 2 met · 4 files changed +71 −7 · Follow-up started), then **Review changes** (key) and Show diff.
- **Composer** (Folio lineage):
  - 16 radius on `--bg-raised` with `--shadow-composer`;
  - the queue row attaches to its top edge;
  - the field, then + · model chip · access chip, then mic · Stop (while running) · Send;
  - a 24 px fade above it lets the timeline scroll under;
  - in a sub-agent: "Queue a message for this agent", the agent's model, and "Asks Opus" as its access
    (the menu offers Same as Opus or Read only, never more).
- **About this thread** (`.sheet.details`): a 400 px sheet under the title. Three sections with 12 px
  semibold heads (Done when · Agents · Follow-up), each a glyph row with its actions on the right. A
  thread without one says what it is in one line and offers to add it.

### 7.4 Pages

- **Desk rows:** 10 px vertical padding, glyph column, "**who** what", where, age.
  - The selected request expands into a request card in place.
  - The actions of failed and review rows float over the age on hover.
- **Receipt matrix:**
  - sticky row labels;
  - one column per attempt, with the chosen one tinted;
  - a stale attempt is ghosted at 45% with its reason and Re-run;
  - a running cell shows a spinner;
  - a flag beside a pass marks a risk.
- **Settings rows** (`.srow`): label and hint on the left, the control on the right, hairline
  dividers. Each group is one bordered list under a 13 px semibold title: one level of grouping, never
  a card inside a card.
- **Editor:** numbered rows (a 44 px gutter), one row per source line, soft-wrapped with a hanging
  indent, a header with the path and Open in editor.

### 7.5 States

| State | How it looks |
| --- | --- |
| Empty | One sentence saying what will appear and the one action that makes it appear (no project: "Add a project" with a dashed outline in the sidebar; Desk: "Nothing needs you" and how many threads are running; idle Run tab: "Nothing is running in this checkout" with F5; Agents: "No agents are working" and what will appear there) |
| Loading | Skeleton bars in the shape of what is coming (`.sk`, a 1.6 s pulse). Titles and the crumb show at once; only the body waits. Never a centered spinner |
| Error | One quiet card: what happened, in words; the exact detail in mono; the actions that help (Show output, Ask Opus to fix it). When the engine is away, a banner says so ("Reconnecting in 3 s…", Retry now); Run is disabled with "Waiting for the engine"; sending pauses with "Nothing you type is lost"; everything stays readable |
| Focus | A 2 px `--focus` outline, 1 px offset, on `:focus-visible` only |
| Disabled | 45% opacity, or `--text-4`; the reason is in the tooltip |

## 8. Motion

### 8.1 Tokens

| Token | Value | For |
| --- | --- | --- |
| `--dur-1` | 100 ms | tooltips, hover reveals |
| `--dur-2` | 150 ms | menus in, view cross-fades |
| `--dur-3` | 200 ms | arrivals: rows, sheets, layers, the palette |
| `--dur-4` | 280 ms | moves: sidebar, Agents panel, drawer, a pushed view, FLIP, shared elements |
| `--dur-5` | 420 ms | pops (a dot, a tick, a count): the overshoot needs time to settle |
| `--dur-exit` | 120 ms | every exit |
| `--dur-sheen` | 900 ms | the one sweep across a landing card |
| `--stagger` | 40 ms | items that arrive together |
| `--stagger-line` | 24 ms | streamed output lines |
| `--delay-room` | 90 ms | an arrival that waits for room (§8.3) |
| `--rise`, `--nudge` | 8 px, 12 px | how far things travel in |
| `--pop-from` | 0.96 | menus grow from this scale |

### 8.2 Curves

Every curve that answers a click starts at full speed, so nothing waits a frame to begin. The springs are
released with velocity, so they never start from rest.

| Curve | Start speed | Progress at 10% / 20% / 30% of the time | Reaches 80% / 95% / 99% |
| --- | --- | --- | --- |
| `--ease-glide` cubic-bezier(.25, 1, .5, 1), moves | 4× | 35 / 60 / 76% | 33 / 54 / 71% |
| `--ease-out` cubic-bezier(.16, 1, .3, 1), arrivals | 6.2× | 49 / 75 / 88% | 23 / 43 / 62% |
| `--ease-in` cubic-bezier(.5, 0, .75, 0), exits that move | 0 | 0 / 0 / 1% | 95 / 99 / 100% |
| `--spring-snap` ζ 0.8, v 6 | at once | peaks at 102.7% at 45% | a knob, a chevron, a card settling |
| `--spring-pop` ζ 0.62, v 6 | at once | peaks at 110.6% at 31% | a dot, a tick, a count |

In practice, the sidebar measured by the recorder after a click is:

| Time | Distance |
| --- | --- |
| 16 ms | 53 px (21%) |
| 50 ms | 141 px |
| 100 ms | 213 px |
| 200 ms | 254 px |
| 233 ms | done |

The toolbar's left group moves the same distance in the same frames. The centered column moves half as
far.

### 8.3 The rules

1. **Animate only `transform` and `opacity`.** The sidebar, the Agents panel and the drawer slide with
   transforms. What they uncover moves with FLIP: measure, change the layout once, then transform from the old place to
   the new. Nothing animates width, height, left, top, colour, shadow or blur.
2. **Every animation can be interrupted.** A new change cancels a running move and starts from where
   things are on screen (the rects include running transforms). No animation ever blocks input, and
   nothing waits for an animation to end.
3. **Exits are faster than arrivals** (120 ms), and their fades are linear, so a departure is mostly gone
   before anything takes its place. A whole view that is pushed away fades on `--ease-out` instead, and
   the view that replaces it starts 72 ms later, so the two are never drawn over each other.
4. **Three rules keep two things from being drawn over each other** (`core.js`, `MC.play`):
   - **ride:** an arrival right after an item that moves travels with that item. New content at the end
     of a scrolling list comes in with the list as one piece. A sent message or the landing card never
     crosses the text above it.
   - **room:** an arrival in the middle of a list waits `--delay-room` while the items after it make
     room, and draws above them. This is the approval card arriving.
   - **gap:** items that close the gap left by a departure wait `--delay-room` for it to fade. This is a
     Desk row answered.
5. **A move inside a moving container only adds its own part**, so nested FLIPs never double.
6. **Hover never animates a fill.** Hover-revealed actions fade in at d1 so that sweeping the pointer
   down a list doesn't flicker.
7. **Nothing loops forever** except a spinner while something really runs. The idle mark animates only
   on screen.
8. **While a resize handle is dragged, nothing animates,** so the edge follows the pointer exactly.

### 8.4 Every moment

| Moment | Motion |
| --- | --- |
| Sidebar open / close (Ctrl+B) | Slides 256 px, d4 glide. The toolbar's left group and the conversation column FLIP in the same frames. It is hidden from the accessibility tree after closing |
| Sidebar peek (narrow window) | The same slide over the content, with `--shadow-3`. It closes on an outside click or Esc |
| Project fold / unfold | The chevron turns (d3 snap). Rows below FLIP up or down (d4 glide). Unfolded rows rise 4 px and fade, 24 ms apart |
| Agents open / close (its button, Ctrl+Shift+A) | Slides from the right edge, d4 glide. The conversation re-centres with FLIP in the same frames (measured: both 83% of the way at 100 ms). The button's pressed fill is instant |
| Agents at work change | A new row rises 8 px (d3 out). A finished row fades (120 ms) and the rows below close the gap after 90 ms; the "5 done" line takes the count. The button's count pops |
| Opening a sub-agent (push) | The thread slides 12 px left and clears (120 ms, ease-out). The agent's thread comes in from 24 px right (d4 glide) 72 ms later. In the toolbar, the thread's title travels from the crumb into the back button (shared element, translate only) and the back arrow fades in once the title has passed it; the thread's own controls (checkout, Run, terminal, ⋯) clear with it, and the agent's title and controls arrive with its view. Nothing slides through anything else |
| Back (pop, Esc, Alt+←) | The mirror image. The title travels back to the crumb. The thread returns at the scroll position you left, the row you came from glows once (`--fill-selected`, 1.4 s, opacity only), and keyboard focus lands on it |
| Drawer open / close (Ctrl+J, Run, terminal) | Rises from the bottom edge, d4 glide; the composer rides up in the same frames and the conversation keeps its last line in view. Closing is the reverse. A tab change cross-fades the body in place (d2) |
| Agents record unfold | The chevron turns (d3 snap). The rows fade in (d2) and what follows moves down (FLIP, d4 glide) |
| Spinners | Every spinner turns in step (one shared phase), so a column of working agents reads as one rhythm, not ten |
| Layer open (Settings, a project, setup) | Fades in (d2) and settles 12 px (d3 out). The sidebar row of what it shows becomes current. Closing: a 6 px drop and fade in 170 ms |
| Section change in a layer | The selection glides to the new row (shared element, d4). The content cross-fades (d2) |
| Menu, popover, sheet | Grows from 0.96 at its anchor's corner and fades (d2 out). Exit: 120 ms |
| Palette (Ctrl+K) | The scrim fades. The palette drops 8 px and grows from 0.98 (d3). Results re-rank without motion: typing must feel instant |
| Tooltip | Fades in d1 after 450 ms, then instantly while warm |
| A request arriving (the thread's own agent) | Room opens (d4 glide). The card drops in 12 px with snap (d4) after 90 ms. One accent ring pulses (1.1 s). The sidebar dot and Desk count pop |
| Answering a request | The card shrinks to 0.98 and fades (120 ms). The record line fades in where it was. The rest closes the gap after 90 ms |
| Checks running → passed | Each spinner fades and its tick pops (d5 pop), as the engine reports them. The header changes from "Running checks" to "Checks passed" |
| Run landing | The landing card rides in with the conversation as one piece (d4 glide). One sheen crosses it 260 ms later (900 ms, once). The sidebar glyph pops from spinner to ink dot |
| Run started (F5) | The control morphs from ▶ Run to ◌ Starting 0:00 to ● Running. The drawer opens on Run if it is closed. Output lines arrive 24 ms apart. The live dot pops |
| Sending a message | The field clears in the same frame. The bubble rises 8 px (d3 out). A queued message flies from its queue row to its place in the timeline (shared element, d4 × 1.2) |
| New thread | The view cross-fades (d2). The mark assembles (1.3 s, the only long animation, never blocking typing). Sending: the composer glides from the middle to the bottom (shared element) |
| Desk: answer, move | The answered row slides 16 px left and fades (120 ms). The rest closes the gap after 90 ms. J/K moves the selection at once; the rows around it glide to make room for the opened request |
| Usage chart | Bars grow from the baseline (scaleY, 420 ms glide), 40 ms apart, once per visit |
| Appearance changes | Instant. Cross-fading every colour would repaint the whole window for 200 ms |

### 8.5 Reduced motion

Settings › Appearance › Motion is System (follows `prefers-reduced-motion`), Full or Reduced. Under
Reduced:

- nothing travels: distances are 0 and moves take 1 ms, so positions change at once;
- arrivals and exits are quick cross-fades (90 ms and 60 ms);
- nothing waits for room;
- the request card's ring blinks once instead of growing;
- spinners pulse instead of turning;
- the mark is still.

### 8.6 How the clips were measured

`tools/motion.mjs` records each clip with Chrome's animation clock slowed 8× (CDP
`Animation.setPlaybackRate`, plus the prototype's own timers). It grabs screenshots as fast as they
come, stamps them on the slowed clock, and resamples them to 50 fps of real time. The clips therefore
show the real durations and curves, frame by frame.

An optional probe logs elements' positions on every animation frame. The sidebar table in §8.2 came from
it, and so did these round 3.1 checks:

- **Agents panel** (`01-agents-panel`): the panel's left edge moves 1280 → 1000 and the column's 384 →
  266 in the same frames; both are 83% of the way at 100 ms.
- **Drawer** (`03-run-and-terminal`): the drawer's top moves 800 → 544 and the composer's 653 → 397 in
  the same frames.
- The largest gap between frames in any clip was 25 ms (two frames at 50 fps are 20 ms apart).

## 9. Performance rules for the real app

**The budgets:**

| What | Budget |
| --- | --- |
| Input to the next paint | under 50 ms, typically one frame |
| Animation | 60 fps, with no long task over 50 ms while anything moves |
| Switching threads | under 100 ms to the first paint of the new thread |
| Opening the app | first paint under 500 ms; the last thread you had open, not a splash |

**Rendering:**

1. **Animate `transform` and `opacity` only** (§8.3). Promote with `will-change` only while something is
   moving, then remove it.
2. **Read, then write.** Measure every rect first, change the DOM once, then start animations, as
   `MC.capture` and `MC.play` do. Never interleave measuring and writing in a loop.
3. **Virtualize everything that grows:**
   - the timeline (thousands of items), the sidebar, Run output and terminal scrollback;
   - the diff, the Desk, the palette results.

   Render the viewport plus one screen. A long thread costs the same as a short one.
4. **Stream by appending.** New tokens append to the last text node, and a finished message is frozen.
   Markdown is parsed incrementally per block, never re-parsed from the start. Syntax highlighting runs
   off the main thread (a worker) and is applied when ready.
5. **Use `content-visibility: auto`** for off-screen blocks (old turns, collapsed logs) with a
   `contain-intrinsic-size` from their last measured height. Use `contain: layout paint` on the
   sidebar, the Agents panel, the drawer and each timeline item. The Agents panel's ages tick once a
   minute; only the open sub-agent's live line ticks every second.
6. **Timers update text, not trees.** "Running 4:13" changes one text node once a second. It doesn't
   re-render the toolbar. Relative ages update once a minute, all at once.
7. **No blur or backdrop-filter on large surfaces,** and no animated shadows or filters. Shadows only on
   small floating things (menus, tooltips, the palette).
8. **System fonts only,** so nothing downloads or shifts. The icons are one inline SVG sprite, not an
   icon font.
9. **One style recalculation per change.** Appearance settings flip attributes on `<html>` and every
   colour follows its tokens.

**Data and the WebView2 bridge:**

- The UI subscribes to the engine's events and keeps a normalized store. A thread view reads only
  what is on screen.
- Batch events per animation frame. Never post one message per token across the bridge.
- WebView2 (Chromium) composites `transform` and `opacity` on the GPU, as Chrome does. Turn on GPU
  rasterization, and test on an integrated GPU at 150% scaling, the common Windows laptop.

**Measuring:**

- The motion recorder (§8.6) shows dropped frames as gaps (each clip logs its largest gap).
- Chrome's Performance panel attached to WebView2 (`--remote-debugging-port`) shows long tasks.
- A test that opens a 2,000-item thread and scrolls it end to end must hold 60 fps.

## 10. Appearance

Settings › Appearance flips attributes on `<html>`; every value follows. A live preview shows the app in
light and dark side by side.

| Setting | Values | Changes |
| --- | --- | --- |
| Mode | System, Light, Dark | `data-mode` (System resolves before the first paint, so there is no flash) |
| Theme | Mythra, Warm, Slate, High contrast | `data-theme`: canvas hue and chroma; contrast also text and lines |
| Accent | Orange, Amber, Teal, Blue, Violet, Magenta, Graphite | `data-accent`: hue, chroma and the lightnesses that keep 4.5:1 text and 3:1 dots |
| Interface font | Segoe UI Variable, Segoe UI, Bahnschrift | `--font-ui` |
| Code font | Cascadia Mono, Cascadia Code, Consolas | `--font-mono` |
| Conversation text | 13 to 17 px | `--text-body-size` and the code size with it |
| Density | Compact, Default, Roomy | `--density` (rows and controls only) |
| Motion | System, Full, Reduced | `data-motion` |

## 11. Platform

- **Windows first.**
  - The caption buttons are drawn by the app in the caption zone, with the red close hover.
  - Toolbars are drag regions; controls inside them aren't.
  - Segoe UI Variable and Cascadia Mono.
- **macOS** (`?os=mac`): traffic lights in the sidebar's brand row, which is 84 px inset. SF Pro and SF
  Mono. The rest is the same.
- **Shortcuts** use Ctrl on Windows and ⌘ on macOS. Keycaps are drawn for the platform.

## 12. Accessibility

- Every control is a real button, radio or tab with a name. Icon buttons have an `aria-label`. A
  tooltip never holds the only name.
- Lists are listboxes or menus with `aria-selected` / `aria-current`. Sheets and menus are `aria-haspopup`
  and `aria-expanded` on their opener.
- A polite live region announces what the engine reports. Examples: "Queue entries survive an engine
  restart needs you: Opus wants to run a command"; "Queue entries survive an engine restart is ready to
  review". A sub-agent's progress is never announced (it would be ten voices); its thread's live line is.
- The Agents panel is a labelled complementary landmark (`aside`, "Agents"). Each row is a button that
  reads the agent's name, how long it has run, its model and what it is doing ("Waiting for Opus",
  "Queued"); the one you are viewing is `aria-current`. The toggle's name carries the count ("Agents:
  10 at work") and it is `aria-pressed`.
- In a sub-agent's thread, the back button is the toolbar's first control after the sidebar toggle,
  named "Back to <thread>". Going back returns focus to the control that opened the agent: its row in the
  panel, or its place in the record.
- Focus:
  - it is always visible (`:focus-visible`);
  - Esc closes the top thing and returns focus to where it was;
  - the palette traps focus while open.
- Contrast meets WCAG AA for text (4.5:1) and graphics (3:1) in every theme and accent (§2.4).
- Status never relies on colour alone: a glyph shape, a word ("Needs you", "Failed") and a colour.
- A held key never answers two requests: Ctrl+Enter and Ctrl+Backspace ignore key repeat.
- Reduced motion is honoured (§8.5). Text size goes to 17 px without breaking any layout.
