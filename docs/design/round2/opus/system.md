# Design system (round 2, Opus)

The tokens are in [tokens.css](tokens.css). This file says how to use them. The prototype
([index.html](index.html)) uses nothing else: no raw colours, sizes or durations outside tokens.css.

## 1. Principles

1. **Restraint is the look.** Neutral surfaces, ink text, hairline borders. Colour appears only when it
   means something, and the accent means one thing: **this needs you** (plus the keyboard focus ring and,
   in a chart, the current period).
2. **Native, not web.** System fonts, the platform's UI text size, real window chrome, menus and popovers
   that behave like the OS's, keyboard first. No hero banners, no gradients on chrome, no cards for the
   sake of cards.
3. **Every surface says what it is.** Labels are sentence case and sit next to what they label. No
   all-caps micro-labels, no unlabeled tabs.
4. **Delight comes from motion with meaning.** Things that finish, land; checks that pass, draw their tick;
   stale evidence looks faded and comes back to full ink when it's fresh again. Nothing loops for decoration
   except the brand mark on a new thread.
5. **Built on tokens so people can make it theirs.** Theme, accent, fonts, text size, density and motion
   are attributes on `<html>`; every colour is derived from a canvas and an accent, the way T3 Code's
   themes work.

## 2. Type

**Faces.** Segoe UI Variable on Windows, SF Pro on macOS, Cascadia Mono / SF Mono for code. These are the
faces the OS itself uses, so Mythra reads as part of the machine, renders crisply at small sizes (hinting
and optical sizes are tuned for them), and costs nothing to load. Segoe UI Variable ships optical sizes:
`Text` for 13–16 px and `Display` for headings, which is why headings use `--font-display`.

| Token | Size / line | Weight | Used for |
| --- | --- | --- | --- |
| `--fs-caption` | 11 / 14 | 400–600 | keycaps, axis ticks, badge numbers |
| `--fs-small` | 12 / 16 | 400–500 | secondary meta, field labels, table heads, task strip labels |
| `--fs-ui` | 13 / 18 | 400–600 | the default for chrome: sidebar, buttons, menus, inputs, toolbar title |
| `--fs-body` | 14 / 22 | 400 | conversation prose and long text (Appearance can set 13–16) |
| `--fs-title` | 16 / 22 | 600 | section titles inside pages, dialog titles |
| `--fs-heading` | 22 / 28 | 600 | page titles (Desk, Usage, Settings, a project) |
| `--fs-display` | 28 / 34 | 600 | the new-thread question |
| `--fs-hero` | 48 / 52 | 600 | one hero figure per view (Usage total) |
| `--fs-code` | 12.5 / 20 | 400 | code, commands, terminal, Run output |

Rules: chrome is 13 px because that's the platform UI size on both systems; the conversation is 14 px
because it is read, not scanned. Three weights only. Numbers in tables and timers use `tabular-nums`; big
standalone figures don't. Headings at 22 px and above get `--tracking-display`. Never all caps.

## 3. Space and size

A 4 px grid: `--sp-4` … `--sp-64`. `--sp-2` and `--sp-6` exist only for icon-to-text gaps and hairline
insets.

| Rhythm | Value |
| --- | --- |
| Icon to its label | 6 |
| Between controls in a row | 4 (toolbar), 8 (forms) |
| Row padding, horizontal | 8 (sidebar), 12 (lists) |
| Between timeline items | 12; between runs 24 |
| Section gap inside a page | 32 |
| Page gutter | 24 (main views), 20 (conversation sides at minimum width) |

**Density** (`--density`: 0.86 / 1 / 1.14) scales the things you click (rows, controls, strip rows, list
padding), never the gaps between ideas, so compact mode stays calm.

Fixed layout sizes: toolbar 44, pane header 36, sidebar 248, side panel `clamp(400px, 34vw, 560px)`,
prose column 680, page content 920, conversation minimum 520 (see ia.md §5.4).

Fixed details, also tokens so nothing in a screen is a raw number: the live dot (`--dot-live` 6), small
controls (`--control-h-sm` 24 × density), badge 18, keycap 16, project monogram (`--tile` 18), the
glyph column every status glyph sits in (`--glyph-col` 18), the strip's label column (`--strip-label-w`
84), the settings and project section list (`--nav-w` 208), form width 720, palette 640, popover 320,
menu minimum 220, tooltip maximum 320, and the new-thread mark (`--mark-new`: 96 below 820 px of height,
128, or 160 on a large screen). The prototype's only inline styles are data: a meter's percentage and the
index that staggers streamed lines.

## 4. Radii

| Token | px | Used for |
| --- | --- | --- |
| `--r-xs` | 4 | keycaps, checkboxes, tiny tags, chart bar ends |
| `--r-sm` | 6 | buttons, inputs, sidebar and menu rows, chips |
| `--r-md` | 8 | popovers, menus, code blocks, side panel panes, inline wells |
| `--r-lg` | 12 | the composer, request cards, dialogs |
| `--r-xl` | 16 | the command palette |
| `--r-full` | — | status dots, the send button, avatars |

Nested corners follow `outer = inner + padding` (a 6 px button inside a 12 px card with 6 px padding).

## 5. Colour

### 5.1 Model

Two inputs, as in T3 Code: **canvas** (`--canvas-h`, `--canvas-c`) tints every neutral; **accent**
(`--accent-h`, `--accent-c`) is the one colour. Surfaces, text, lines and fills are derived in OKLCH, so a
theme or accent change is one attribute and the whole palette stays in tune.

Surfaces from recessed to raised: `--bg-app` (sidebar, window base) → `--bg-panel` (side panel) →
`--bg-content` (conversation) → `--bg-raised` (composer, cards) ; `--bg-sunken` for wells (code, commands);
`--bg-overlay` for menus and the palette. In both modes the sidebar is the most recessed surface, so the
conversation reads as the page.

### 5.2 Meaning

| Colour | Means | Never used for |
| --- | --- | --- |
| Accent | needs you (dot, badge, request card tint), keyboard focus, the current period in a chart, the brand mark | buttons by default, links, decoration, "running" |
| Ink (`--fill-strong`) | the primary action in a surface (Allow once, Keep, Continue, Send) | — |
| Positive (green) | a check passed, criteria satisfied; and one exception, the live dot inside the Run control while the dev server runs, because "it's up" is the good state of that one control | "online" decoration, agents running |
| Negative (red) | failed, denied, destructive, recording | risk flags that are informational |
| Ghosted ink | **stale** evidence: the result is shown at reduced contrast with the reason | — |
| Secondary ink | running, waiting, informational risk flags | — |

There is no yellow or amber status colour: stale is a matter of *trust* (faded to `--ghost`, 0.5), and
anything that needs you is the accent. That keeps the palette to neutral + one accent + green + red.

Data marks are neutral too: usage meters fill with `--text-3`, the daily chart's bars are `--fill-press`
with today in the accent (the current period), and the spending limit is a dashed `--line-3` rule.

### 5.3 Contrast (computed with an OKLCH → sRGB script, WCAG 2.x)

| Pair | Light | Dark |
| --- | --- | --- |
| `--text-1` on content | 16.3 | 15.2 |
| `--text-2` on content | 6.7 | 7.7 |
| `--text-3` on content | 4.6 | 4.5 |
| `--accent-text` on content (orange) | 5.0 | 7.7 |
| `--accent-on` on `--accent-fill` (badge) | 4.6 (white) | 6.5 (ink) |
| `--positive` / `--negative` on content | 4.9 / 5.2 | 8.2 / 6.2 |

Every accent preset sets its own per-use lightness so its text and badges keep 4.5:1 (amber needs darker
text than orange; graphite uses ink). **No preset sits on a status hue**: positive is hue 150 and negative
27, so there is no green or red accent, and "needs you" can never be mistaken for "passed" or "failed".

### 5.4 The brand mark

The new-thread mark (legacy `AnimatedMythraLogo`) keeps its real SVG and animation. Its six gradient stops
are `--mark-*`, re-hued around `--accent-h` with the brand's own lightness and chroma offsets, so the
default accent reproduces the original `#FFC15E … #D9480A` exactly and another accent gives a matching mark.
Graphite gives a silver mark.

## 6. Elevation and borders

Borders do most of the work; shadows are a hint.

| Level | Example | Treatment |
| --- | --- | --- |
| 0 | sidebar, conversation, side panel | colour change only, separated by `--line-1` |
| 1 | composer, request card, inputs | `--bg-raised`, `--line-2` border, `--shadow-1` |
| 2 | menus, popovers, tooltips | `--bg-overlay`, `--line-2`, `--shadow-2` |
| 3 | command palette, dialogs | `--bg-overlay`, `--line-2`, `--shadow-3`, `--scrim` behind |

One border per edge, never a border plus a contrasting background plus a shadow on the same small element.
Cards never nest in cards: inside a card, structure is made with spacing and `--line-1` dividers.

## 7. Icons

Drawn for Mythra on a 16 px grid, 1.5 px strokes, round caps and joins (one family: no mixing filled and
outlined sets). Media glyphs (play, stop, record) and status dots are solid, as they are on every OS;
everything else is outlined. Sizes: 12 (chevrons, inline glyphs), 14 (dense rows, meta), 16 (default: toolbar,
sidebar, buttons), 20 (setup steps, empty states), 32 (illustrations). Icons take the colour of the text
next to them; `--text-3` when decorative, `--text-2` when interactive, `--text-1` on hover.

Provider glyphs (Claude's spark, Codex's knot) are monochrome, in the text colour. The accent stays free.

**Status glyphs** are one family used everywhere (sidebar, Desk, roster, palette, follow-ups), 14 px in
rows and 16 px on the Desk:

| Glyph | State | Colour |
| --- | --- | --- |
| Filled dot 7 px | needs you | accent |
| Filled dot 6 px | ready to review (unread Receipt) | `--text-1` |
| Turning arc | running, starting, checking, waiting on agents | `--text-2` |
| Cross in circle | failed | negative |
| Tick in circle | passed, kept | positive (checks), `--text-3` (kept) |
| Clock | queued, scheduled follow-up | `--text-3` |
| Hollow circle | unverified criterion | `--text-3` |
| Small dot 3 px | idle, reviewed | `--text-4` |

## 8. Motion and delight

Durations `--dur-1` 90 ms (hover, press) · `--dur-2` 150 ms (popovers) · `--dur-3` 220 ms (panels,
expand) · `--dur-4` 320 ms (view changes, landings) · `--dur-5` 560 ms (celebrations). Staggers:
`--stagger` 60 ms between items that arrive together, `--stagger-line` 40 ms between streamed output
lines. The brand mark keeps its own timings (`--mark-*`), copied from the legacy component. Easing
`--ease-out` (the mark's own curve) for things arriving, `--ease-in-out` for things moving between two
places, `--ease-spring` for small pops (a tick, a badge).

Every animation answers "what changed?":

| Moment | Motion |
| --- | --- |
| New thread | The real Mythra mark assembles, breathes, glints, blinks its caret, tilts toward the pointer and comes apart on hover (unchanged from the brand component). |
| Sending | Your message rises from the composer into the timeline (`--dur-3`). |
| Side panel opens | It slides 16 px and fades in while the conversation column re-centers with the same curve. Nothing jumps. |
| A request arrives elsewhere | The Desk badge pops once (`--ease-spring`). No loop, no toast. |
| Answering a request | The card folds into a one-line record ("Allowed once · 10:46") in `--dur-3`. |
| A run lands | The live line becomes a landing card that rises in (`--dur-4`); its tick draws; one green sheen crosses it (`--dur-5`, `--ease-sheen`); then the follow-up row arrives. The sidebar arc settles into the ink review dot. |
| Checks going green | Each check's tick draws itself, staggered by `--stagger`; when all pass, one soft sheen sweeps across the row, borrowed from the mark's sheen. Once, never looping. |
| Stale → fresh | A re-run result fades from ghosted to full ink. Trust, visibly restored. |
| Keep | The button resolves into "Kept · 4f2a91c" with a tick draw. |
| Desk cleared | When the last item that needs you is answered, the section closes and "Nothing needs you" fades in with a small mark that breathes once. |
| Voice | Live level bars while recording; a red dot and elapsed time so it's never ambiguous. |

`data-motion="reduced"` (or the OS setting) makes every duration 1 ms, stops the mark's idle loop and
replaces the spinner with a static arc.

## 9. States

| State | Treatment |
| --- | --- |
| Hover | `--fill-hover` behind rows and quiet buttons; bordered controls go `--line-3`. Text never changes weight on hover. 90 ms. |
| Pressed | `--fill-press`. |
| Selected | `--fill-selected` and `--text-1`; a sidebar row also gets `--fw-medium`. No coloured bar. |
| Focus (keyboard only) | `:focus-visible` → 2 px `--focus` outline with 2 px offset, following the element's radius. Mouse focus shows nothing. |
| Disabled | `--text-4`, no hover, `cursor: default`, and a tooltip that says why (for example "Archive is unavailable while 2 agents run"). |
| Loading | Skeleton bars in `--fill-quiet` with a slow opacity pulse (1.6 s); spinners only for things the engine reports as running. |
| Empty | A one-line statement of fact in `--text-2`, one action, and a 32 px glyph in `--text-4` when the area is large. Never a joke, never an illustration of a person. |
| Error | `--negative` icon and text, the reason in plain words, and the one action that fixes it. |
| Stale | `--text-3` glyph and text with the reason ("send.ts changed 2m ago") and Re-run. |

## 10. Primitives

| Primitive | Spec |
| --- | --- |
| Button, primary | `--fill-strong` / `--on-strong`, `--control-h`, `--r-sm`, 13 px medium, 12 px side padding. One per surface. |
| Button, secondary | transparent, `--line-2` border, `--text-1`. |
| Button, quiet | no border; `--text-2`; `--fill-hover` on hover. Toolbar and inline actions. |
| Button, destructive | quiet with `--negative` text; confirmation for anything that deletes. |
| Icon button | 28 × 28, 16 px icon, `--r-sm`, quiet. Toggles show their on state with `--fill-selected`. |
| Picker chip (composer) | quiet button: 16 px glyph, 13 px label, 12 px chevron in `--text-3`. |
| Keycap | 11 px, `--fill-quiet`, `--line-1` border, `--r-xs`, 16 px tall. |
| Segmented control | `--fill-quiet` track, selected segment `--bg-raised` + `--shadow-1`. Always preceded by its label. |
| Switch | 28 × 16; on = `--fill-strong`, not accent. |
| Input | `--bg-raised`, `--line-2`, `--r-sm`, `--control-h`; focus = `--focus` ring. |
| Row (list) | full-bleed hover, `--r-sm`, `--row-h`; meta right-aligned in `--text-3` with `tabular-nums`. |
| Request card | Folio's card refined: `--accent-soft` surface, `--accent-line` border, `--r-lg`; title line says who asks what; the command in a `--bg-sunken` well in mono; ink primary button, secondary, quiet Deny; Details on the right. |
| Composer | Folio's composer refined: `--bg-raised`, `--line-2`, `--r-lg`, `--shadow-1`; field 14 px; control row of picker chips; mic and send on the right (send is a 28 px ink circle). |
| Pane (side panel) | header 36 px: title 13 px medium, meta 12 px `--text-3`, quiet icon buttons; body on `--bg-panel`. |
| Banner | `--fill-quiet`, an icon, and two lines: the relationship with a link ("Delegated by …", "Launched by …") over its terms in `--text-3`; at most one action, on the right. |
| Menu / popover | `--bg-overlay`, `--r-md`, `--shadow-2`, 4 px inner padding, 28 px rows. |
| Tooltip | `--fill-strong` background, `--on-strong` text, 12 px, `--r-sm`, at most 320 px. A shortcut shows as a keycap; a mouse hint ("Click to peek") is a quieter second line, never a keycap. |

## 11. Appearance (what people can change)

Settings › Appearance changes attributes on `<html>`; nothing else is involved.

| Setting | Options | Token effect |
| --- | --- | --- |
| Mode | System · Light · Dark | `data-mode` |
| Theme | Mythra (warm) · Stone (neutral) · Slate (cool) · Contrast | `--canvas-h`, `--canvas-c`, contrast overrides |
| Accent | Orange · Amber · Teal · Blue · Violet · Magenta · Graphite | `--accent-h`, `--accent-c`, per-use lightness; the mark follows |
| Interface font | System · Segoe UI · Calibri · Bahnschrift | `--font-ui` |
| Code font | Cascadia Mono · Cascadia Code · Consolas | `--font-mono` |
| Conversation text | 13 · 14 · 15 · 16 | `--text-body-size`, `--text-code-size` |
| Density | Compact · Default · Roomy | `--density` |
| Motion | System · Full · Reduced | `data-motion` |

There is no free-form CSS editor (PLAN: not planned).

## 12. Platform

| | Windows (Alpha 1) | macOS |
| --- | --- | --- |
| Window controls | Caption buttons at the toolbar's far right, 46 × 44 each | Traffic lights in the sidebar's top row |
| Modifier | `Ctrl`, `Alt` | `⌘`, `⌥` (`⌘[` / `⌘]` for back and forward) |
| Faces | Segoe UI Variable, Cascadia Mono | SF Pro, SF Mono |
| Sidebar material | `--bg-app` (solid; Mica optional later) | `--bg-app` (solid; vibrancy optional later) |
| Paths | `C:\dev\mythra-code` | `~/dev/mythra-code` (never hard-coded separators) |
