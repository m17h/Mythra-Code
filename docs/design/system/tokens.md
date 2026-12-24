# Tokens

Every value is in [`apps/web/src/styles/tokens.css`](../../../apps/web/src/styles/tokens.css). This page
explains them. If a value you need isn't a token, ask whether the design needs it before adding one;
if it does, add it to `tokens.css` (and to `Token` in `src/theme/tokens.ts` if code reads it) in the
same change.

## Colour

### The model

A theme is two inputs, both OKLCH:

- a **canvas**: one hue and a small chroma (`--canvas-h`, `--canvas-c`). Every neutral is tinted by it.
- an **accent**: a hue and a chroma (`--accent-h`, `--accent-c`), plus the lightnesses that keep it
  readable in each mode (`--accent-l-lt`, `--accent-tl-lt`, `--accent-l-dk`, `--accent-tl-dk`).

Every colour token is written `light-dark(<light>, <dark>)`, so both values sit side by side and the
element's colour scheme picks one. **A new colour token always gets both values.** Derived colours (the
request card's tint and border, diff rows) are `color-mix()` of tokens, so a new theme or accent needs no
new colour values.

**The dark palette is Astra's** from round 2 (feedback rule 13), re-expressed in OKLCH; light mode uses
the same hue family. In both modes the sidebar is the most recessed surface and the conversation the
calmest. Measured in Chrome, `tokens.css` resolves to exactly the prototype's colours in light, dark,
preview scopes, every theme and every accent.

### Values (Mythra theme, orange accent)

Translucent tokens are shown flattened on `--bg-content`.

| Token | Role | Light | Dark |
| --- | --- | --- | --- |
| `--bg-app` | sidebar, window base | #f3f4f7 | #151618 |
| `--bg-panel` | Agents panel, drawer, page wells | #f7f9fc | #191a1c |
| `--bg-content` | conversation, pages | #ffffff | #1c1d1f |
| `--bg-raised` | composer, cards, inputs, buttons | #ffffff | #252628 |
| `--bg-sunken` | code, commands, terminal wells | #f4f6f9 | #17181a |
| `--bg-bubble` | your messages | #f0f1f3 | #2a2c2f |
| `--bg-overlay` | menus, palette, layers, dialogs | #ffffff | #232427 |
| `--scrim` | behind the palette and dialogs | ink 20% | black 50% |
| `--text-1` | titles, primary text, ink | #1f2126 | #f2f2f3 |
| `--text-prose` | long reading | #393c41 | #ced2d9 |
| `--text-2` | secondary | #585b61 | #aaaeb4 |
| `--text-3` | meta, placeholders | #6c6f75 | #91959b |
| `--text-4` | disabled only | #a1a5ab | #66696f |
| `--line-1` | dividers | #ebebec | #2b2c2f |
| `--line-2` | control and card borders | #dededf | #38393b |
| `--line-3` | hover borders, handles | #c5c6c7 | #4b4c4f |
| `--fill-hover` · `-selected` · `-press` | hover, current row, pressed | #f4f4f4 · #eeefef · #ebebec | #28292b · #303134 · #323335 |
| `--fill-quiet` | keycaps, tracks, tags | ink 4.5% | white 5% |
| `--key` / `--on-key` | the primary button | #25282d / white | #ebecee / #1c1d20 |
| `--accent` | needs-you dots, the arrival ring | #dd6c18 | #ff8e45 |
| `--accent-text` | "Needs you", the Inbox count | #b84b0b | #ffa880 |
| `--accent-soft` / `--accent-line` | the request card and its border | #fdf6f1 / #f5d3ba | #2c2522 / #613f2a |
| `--positive` / `--negative` | passed / failed | #277358 / #b34137 | #80cdab / #f59589 |
| `--live` | the Run dot | #2a9d67 | #65d097 |
| `--focus` / `--link` | focus rings, resize handles / links | #4174b4 / #30629b | #94bff3 / #9ecafa |
| `--highlight` | a phrase an agent highlights in a reply, nothing else | #f7edc4 | #514727 |
| `--tip-bg` | tooltips (inverted in light, lifted in dark) | #24262b | #353739 |
| `--caption-close` / `--on-caption-close` | the Windows close button under the pointer | #c42b1c / white | #c42b1c / white |
| `--diff-add`, `--diff-del`, `--ansi-*` | diffs, terminal colours | | |

### Rules

- **The accent means "needs you"** and nothing else on a working screen: the needs-you dot (sidebar,
  Inbox, the back button when its thread needs you), the Inbox count, the request card's tint and border,
  the one ring when a request arrives, and the usage meter near a limit. The Agents panel, its count and
  the agents record never use it: a sub-agent never needs you.
- **Primary buttons are ink** (`--key`), never the accent.
- **Status is green and red only.** Stale evidence is ghosted (`--ghost`, 45%), never yellow. Running is
  a grey spinner.
- **Focus and links share one blue** that is never an accent preset, so a ring can't read as "needs you".
- **A highlight is soft straw** (`--highlight`), under `--text-1`: an agent's emphasis, never a status or
  something that needs you.
- **Lines and fills are translucent ink**, so they sit on any surface without new tokens.
- No accent preset sits on a status hue (passed 165°, failed 28°). Graphite is the no-colour accent. Green (142°)
  is a leaf green with twice the chroma of "passed". It replaced amber, which was too close to orange; a saved amber becomes green.

### Contrast (measured, WCAG 2)

Text needs 4.5:1, dots and rings 3:1. Worst case across every theme and accent:

| Pair | Light | Dark | Worst |
| --- | --- | --- | --- |
| `text-3` on `bg-app` (the sidebar) | 4.6 | 6.0 | 4.6 |
| `text-3` on `bg-panel` | 4.8 | 5.8 | 4.8 |
| `accent-text` on the request card | 4.85 | 8.0 | 4.85 |
| `accent` dot on the sidebar | 3.05 | 7.9 | 3.05 (orange) |
| `positive` / `negative` on content | 5.7 / 5.6 | 9.0 / 7.7 | 5.6 |
| `text-1` / `link` on `highlight` (default theme) | 13.7 / 5.3 | 8.2 / 5.4 | 5.3 |
| `focus` ring on content | 4.8 | 8.8 | 4.8 |

Change a colour and you re-measure it (round 3.1's system.md §2.4 has the method).

## Type

Three roles, each a font from the one bundled list (Appearance, below):

| Token | Used for | Default |
| --- | --- | --- |
| `--font-ui` (and `--font-display`, the same font, for headings) | the interface | Figtree |
| `--font-chat` | what the user and the agents write: message bubbles and replies, in the thread and quoted on a receipt | the interface font |
| `--font-mono` | code, commands, diffs, logs, the terminal; also code inside a message | Cascadia Mono |

Figtree is the default because it's the closest bundled match to Segoe UI Variable, which the app was designed
in: the same x-height (0.50 em) and cap height (0.70 em), and text about 1.5% wider (Open Sans is 6% wider, Inter
7%). Microsoft's own stand-in, Selawik, has no medium weight and no italic. Inter, then Cascadia Mono, fill in
characters a font lacks. The proportional fonts bring a true italic; the monospaced ones are slanted for
emphasis in a message.

Interface parts inside a message (a code block's header, a visual's frame) set `--font-ui` themselves.
What's drawn inside a visual uses the Chat and Code fonts ([screens.md](screens.md) › Visuals in the chat).

Three weights: 400, 500, 600. **Never all caps.** Numbers that change are tabular
(`font-variant-numeric: tabular-nums`).

| Token | Size / line | Used for | Tailwind |
| --- | --- | --- | --- |
| `--fs-caption` | 11 / 14 | keycaps, axis ticks | `text-caption` |
| `--fs-meta` | 12 / 16 | ages, secondary facts, hints, menu key hints | `text-meta` |
| `--fs-ui` | 13 / 18 | buttons, chips, toolbar, inputs, table cells (the body default) | `text-ui` |
| `--fs-row` | 14 / 20 | sidebar and list rows, menus, labels, popover text | `text-row` |
| `--fs-body` | 15 / 24 | conversation prose and bubbles (Appearance: 13–17) | `text-body` |
| `--fs-code` | 13 / 20 | code, commands, logs (follows the prose size) | `text-code` |
| `--fs-title` | 16 / 22 | layer, section and dialog titles | `text-title` |
| `--fs-heading` | 22 / 28 | page titles (Inbox, Usage, a project) | `text-heading` |
| `--fs-display` | 28 / 34 | the new-thread question | `text-display` |
| `--fs-hero` | 40 / 44 | the one figure on Usage | `text-hero` |

Headings of 20 px and up use `--font-display` and `--tracking-tight` (−0.011em). Inline code in prose
has no border: 0.86em on a `--fill-selected` wash, `--r-xs`, ligatures off so `->` stays two
characters.

## Space and size

**A 4 px grid:** `--sp-4` … `--sp-64` (4, 8, 12, 16, 20, 24, 32, 40, 48, 64). `--sp-2` and `--sp-6` only
for icon-to-text gaps and hairline insets. Tailwind's spacing is the same grid (`p-3` = 12 px).

**Density** (`--density`: 0.875, 1, 1.125) scales what you click (rows, controls, list padding), never the
gaps between ideas.

| Token | Value | Notes |
| --- | --- | --- |
| `--row-h` | 30 | sidebar, menu and list rows |
| `--control-h` · `-sm` · `-lg` | 28 · 24 · 32 | buttons, chips, inputs · row actions, tabs · the answers in a request card |
| `--list-pad-y` | 10 | Inbox and table rows |
| `--toolbar-h` | 44 | also a layer's header |
| `--pane-head-h` | 40 | the drawer's tab row |
| `--caption-zone` | 138 | three Windows caption buttons; every header leaves it free |
| `--lights-zone` | 84 | the Mac's three window buttons; the header at the top left leaves it free |
| `--glyph-col` | 16 | the status-glyph column in every list |
| `--icon-sm` · `--icon-lg` | 14 · 20 | 14 chips and menus, 20 the model picker. An `Icon`'s `size` is 12 (dense metadata), 14, 16 (rows and toolbars), 20 or 32 |
| `--dot-needs` / `--dot-review` / `--dot-live` | 7 / 6 / 6 | the three dots |
| `--kbd-h`, `--badge-h`, `--tile` | 18, 18, 16 | keycaps, count pills, project tile |
| `--mark-new` | 88 / 120 / 152 | the new-thread mark, by window height |

Layout widths (`--sidebar-w`, `--agents-w`, `--drawer-h`, `--measure`, …) are in [layout.md](layout.md).

## Radii

| Token | px | Used for |
| --- | --- | --- |
| `--r-xs` | 4 | keycaps, checkboxes, tags, inline code |
| `--r-sm` | 6 | buttons, chips, inputs, rows, tabs, tooltips |
| `--r-md` | 8 | menus, popovers, code wells, panes |
| `--r-lg` | 12 | bubbles, the request card, the landing card, dialogs |
| `--r-xl` | 16 | the composer, the palette |
| `--r-full` | — | send and stop buttons, switches, count pills |

Nested corners subtract the inset: a segmented thumb in a 2 px track is `calc(var(--r-sm) - 2px)`.

## Borders and shadows

Borders do the work: a hairline `--line-2` on controls and cards; `--line-1` for dividers, drawn as an
inset box-shadow so it never shifts layout. Shadows only hint, and are **never animated**.

| Token | On |
| --- | --- |
| `--shadow-1` | the segmented thumb, the switch knob, the landing card |
| `--shadow-composer` | the composer's soft lift |
| `--shadow-2` | menus, popovers, tooltips, toasts |
| `--shadow-3` | the palette, dialogs, the peeked sidebar, the Agents panel when it overlays |

Dark mode's shadows are deeper and blacker (a lighter surface already says "raised"); they differ in
shape, so `tokens.css` restates them for dark.

## Layers (z-index)

Nothing sets a z-index above 1 except through these. Inside a component, use 0 and 1 only.

| Token | Value | What |
| --- | --- | --- |
| `--z-sticky` | 5 | sticky headers in lists and the Receipt matrix |
| `--z-panel` | 10 | sidebar, Agents panel |
| `--z-layer` | 30 | Settings, a project, Add project |
| `--z-sidebar-peek` | 35 | the sidebar peeking over content, or a layer, in a narrow window |
| `--z-dialog` | 40 | dialogs and their scrim |
| `--z-popover` | 50 | menus, popovers, sheets |
| `--z-palette` | 60 | Ctrl+K and its scrim |
| `--z-toast` | 65 | toasts |
| `--z-tip` | 70 | tooltips |
| `--z-caption` | 80 | the Windows caption buttons, always on top |

## Appearance hooks (for M3.20)

Settings › Appearance writes these through `applyAppearance()` in
[`src/theme/appearance.ts`](../../../apps/web/src/theme/appearance.ts). Every change is instant: one
attribute (or, for a font, one custom property), one style recalculation, no cross-fade (fading every colour repaints the window).

| Setting | Values | Hook |
| --- | --- | --- |
| Mode | Light (default), Dark | `data-mode`. `index.html` starts in light, as the desktop window does (`mode.rs`), and `public/appearance-boot.js` puts the saved mode in its place before the first paint |
| Theme | Mythra, Warm, Slate, High contrast | `data-theme`: canvas hue and chroma; contrast also strengthens text and lines |
| Accent | Orange (default), Green, Teal, Blue, Violet, Magenta, Graphite, or custom | `data-accent`; a custom accent sets `--accent-h`, `--accent-c` and the four lightnesses inline. M3.20 must measure a custom accent (4.5:1 text, 3:1 dots on the sidebar, both modes) before offering it |
| Interface font | Figtree (default), Inter, Geist, Open Sans, IBM Plex Sans, Atkinson Hyperlegible Next, Source Serif 4, Literata, Cascadia Mono, Cascadia Code, JetBrains Mono, Fira Code, Geist Mono, IBM Plex Mono | `--font-ui`, set inline |
| Chat font | Same as interface (default), or any font in that list | `--font-chat`, set inline |
| Code font | Any font in that list; Cascadia Mono by default | `--font-mono`, set inline |
| Conversation text | 13–17 px | `data-text-size`: `--text-body-size` and the code size with it |
| Density | Compact, Default, Roomy | `data-density` |
| Motion | Full (default), Reduced | `data-motion`: `full` or `reduced` |

**The OS never decides any of these** (decisions/0017, decision 6). No `prefers-*` query, system colour or
`system-ui` font, and Windows' contrast themes don't repaint the app (`forced-color-adjust: none`). Dates,
times, numbers and sorting go through `src/locale.ts`, in US English with the computer's time zone.
`scripts/os-settings.test.mjs` fails when one of them comes back. In the desktop app the window follows the
app's mode too (`src/theme/shell.ts`, `mode.rs`).

The Appearance preview draws the app in light and dark side by side: wrap each copy in
`data-scope="light"` / `"dark"` (plus `data-theme` / `data-accent` to preview a choice). The brand
mark keeps its own orange gradients whatever the accent (`--mark-*`).

The saved settings belong to M3.20; until it lands, `main.tsx` applies `DEFAULT_APPEARANCE`.

## Tailwind names

| Tokens | Utility |
| --- | --- |
| `--bg-app` … `--bg-overlay`, `--scrim` | `bg-app`, `bg-panel`, `bg-content`, `bg-raised`, `bg-sunken`, `bg-bubble`, `bg-overlay`, `bg-scrim` |
| `--text-1`, `-prose`, `-2`, `-3`, `-4` | `text-fg-1`, `text-fg-prose`, `text-fg-2`, `text-fg-3`, `text-fg-4` |
| `--line-1..3` | `border-line-1` … (the default border colour is `--line-2`) |
| `--fill-hover`, `-press`, `-selected`, `-quiet` | `bg-hover`, `bg-press`, `bg-selected`, `bg-quiet` |
| `--key`, `--accent*`, `--positive*`, `--negative*`, `--live`, `--focus`, `--link` | same names: `bg-key`, `text-accent-text`, `text-negative`, … |
| `--fs-*` with `--lh-*` | `text-caption` … `text-hero` |
| `--fw-*`, `--tracking-tight` | `font-regular`, `font-medium`, `font-semibold`, `tracking-tight` |
| `--font-ui`, `--font-mono` | `font-sans`, `font-code` (`--font-chat`: `font-(family-name:--font-chat)`) |
| `--r-*` | `rounded-xs` … `rounded-xl`, `rounded-full` |
| breakpoints | `w800:`, `w1024:`, `w1280:`, `w1920:` (min-width) |
| anything else | `h-(--toolbar-h)`, `max-w-(--measure)`, … |
