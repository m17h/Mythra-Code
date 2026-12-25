# Primitives

The parts every screen is built from. Each is one component with one CSS module. States apply to all:
**focus** is a 2 px `--focus` outline, 1 px out, on `:focus-visible` only; **disabled** is `--ghost`
(45%) opacity or `--text-4`, no pointer events, and the reason in the tooltip; **hover and press fills
are instant**. Behaviour (focus traps, roving focus, menus) can come from unstyled Radix primitives.

Prototype classes are given in brackets so you can find the reference in `../round3.1/`.

## Buttons [`.btn`]

28 high (`--control-h`), 12 px padding, `--fs-ui` medium, `--r-sm`, hairline `--line-2` on `--bg-raised`.

| Variant | Use |
| --- | --- |
| **Key** (`--key` ink, `--on-key` text) | the one primary action in a group. Never the accent |
| Default | secondary actions |
| **Ghost** (no border, `--text-2`) | tertiary actions, "Send now" in the queue row |
| **lg** (32) | the answers in a request card |
| **sm** (24, 8 px padding, `--fs-meta`) | row actions |
| Negative text (`--negative`) | destructive actions, the confirming one in a dialog too. Red text and a red-tinted hairline (none on ghost) on `--bg-raised`, never a red fill and never the key fill: `Button` refuses `key` with `negative` |

States: default · hover (`--fill-hover` laid over) · pressed (`--fill-press`) · focus · disabled ·
busy (label stays, a 12 px spinner replaces the icon, `aria-busy`). Labels say what happens ("Allow
once", "Show agents"), never "OK". A button can show its keycaps in its tooltip.

Keys: Enter and Space activate. A held key never answers two requests: request answers ignore key
repeat.

## Icon buttons [`.ib`]

28 square, `--r-sm`, icon 16 in `--text-2`. Hover: `--fill-hover`, `--text-1`. `--fill-selected` while
pressed (`aria-pressed`) or while its menu is open (`aria-expanded`). `sm` is 24. **Always** an
`aria-label` and a tooltip; an icon never stands alone. Send and Stop in the composer are 30 px round:
Send is `--key` (disabled: `--fill-press` with `--text-4`), Stop is a hairline ring.

## Chips [`.chip`]

A borderless control showing a value and a chevron: model, access, checkout, project. 28 high, 8 px
padding, `--text-2`; hover or open: `--fill-hover`, `--text-1`. A sub-value is `--text-3` ("Opus 5.5
High"). It opens a picker (below). The checkout chip keeps its words; it never collapses to an icon.

## Passage cards

A quoted passage of a reply (screens.md › Feedback on a passage): 272 wide, `--fill-quiet`, hairline
`--line-1`, `--r-md`. A quote glyph in `--text-3`, the passage's start on one line (`--fs-ui`), and under
it "Opus 5.5's reply, 2:40 PM" (`--fs-meta`, `--text-3`). × removes it. In a sent message: no fill,
hairline `--line-2`, no ×. Hover (after the tooltip delay) or focus shows the whole passage over it, on
`--bg-overlay` at `--r-lg`, at most 440 wide and 40% of the window high, then it scrolls; Esc closes it. On a shared
page the sent card is a fold with a 12 px chevron: open, it grows to 440 and has the whole passage in it.

## Menus [`.pop`, `.mi`]

`--bg-overlay`, hairline `--line-2`, `--r-md`, `--shadow-2`, 4 px padding, 224–440 px wide.

- Rows (`--row-h` 30, `--fs-row`): optional 14 px icon in `--text-2`, label, then the key hint on the
  right in `--text-3` `--fs-meta`. Hover or keyboard-active row: `--fill-hover`. A checked radio row
  shows a tick on the right.
- Section label: `--fs-meta` `--text-3`, sentence case. Separator: a full-bleed `--line-1` hairline.
  Footnote (`.mfoot`): `--fs-meta` `--text-3`, says what the choice means.
- A row of choices inside a menu (effort) is an inline segmented control, so it's one click, not a
  second menu.
- Destructive rows are `--negative` text, last, after a separator.

States: closed · open (opener `aria-expanded`) · row hover/active · row checked · row disabled (with
reason). Keys: the opener opens on Enter, Space or ↓; ↑/↓ move, Home/End jump, typing a letter jumps
to the next row starting with it; Enter or Space chooses; ←/→ move within an inline segmented row;
Esc or Tab closes and focus returns to the opener. Opens anchored to the opener's corner and flips to
stay on screen.

## Tooltips [`.tip`]

Inverted in light mode (`--tip-bg`, `--tip-fg`), lifted with a hairline in dark. `--fs-meta`, 5 × 8 px
padding, `--r-sm`, `--shadow-2`, max 300 px, with the shortcut's keycaps. Appears after `--tip-delay`
(450 ms), then instantly while moving between controls for `--tip-warm` (600 ms). Also on keyboard
focus. An overflowing title shows its full text as its tooltip, only when it is actually cut off. A
tooltip is never the only name of a control (`aria-label` is). Esc hides it.

## Keycaps [`.kbd`]

18 high, `--fs-caption` medium, `--r-xs`, `--fill-quiet` with a 1 px `--line-1` bottom edge,
`--text-3`. Platform-specific: Ctrl on Windows, ⌘ on macOS. Inside a key button they take
`--on-key` at 16%.

## Pickers

A chip or a select-style button that opens a menu of choices. Same keys as menus; the current value is
checked and gets focus when the menu opens.

| Picker | Where | Choices |
| --- | --- | --- |
| **Model and effort** | composer | [the model picker](#the-model-picker), with **Favorites** and the providers in its rail; under it **Effort** as one segmented row (Low, Medium, High, Max) and one line on setting the default. In a sub-agent: "Applies to this sub-agent only" |
| **Access** | composer | Read only · Ask first · Edit files · Full access. Notes come from each mode's `enforcement`, never a provider name: Edit files says "commands sandboxed" (`osSandbox`) or "asks before commands" (`approvalOnly`), Full access says "never asks" (`none`), and a mode that reports nothing gets no note. The footnote starts with what holds the levels below Full access. When they agree: "Commands run in a sandbox: they can read most of your disk but write only in this checkout, its Git data and your temp folder. Full access has no sandbox." or "There's no sandbox: a command you allow runs with your account's full access." When they differ, it names them, levels without a sandbox first (Codex since decisions/0009): "Ask first has no sandbox: what you allow can act anywhere your account can. Read only and Edit files run commands in a sandbox: they can read most of your disk but write only in this checkout, its Git data and your temp folder. Full access has no sandbox." A level that reports nothing, or no limit, leaves the footnote out. Then "Applies to this thread and the agents it starts. Project default: Ask first." In a sub-agent: only **Same as <agent>** or **Read only**, footnote "Its requests and questions go to <agent>, never to you" |
| **Checkout** | toolbar | the thread's worktree or the main checkout, with its actions (a popover) |
| **New thread** | every New thread button | Chat ("no project"), the projects, then "Add project…" |
| **Project** | new thread | the projects, then "Add project…" |
| **Where it works** | new thread | New worktree from main · This checkout (main) · Existing worktree…; footnote on what a worktree is |
| **New terminal** | drawer + | the installed shells, then "Default shell…" |
| **Select** [`.select`] | Settings | 180 px minimum, hairline, value and chevron; opens a menu |

### The model picker

One component everywhere a model is picked (decisions/0017): a dialog of one size (`--picker-w` ×
`--picker-h`), so it never jumps as the list changes.

- **Only providers that are set up** (`status` is `ready`) are here: in the rail, in search and in Favorites.
  The others come back by themselves once they're ready.
- **The rail** (left): **Favorites** (a star), a hairline, then each provider's logo with its name as the
  tooltip. A provider without a bundled logo shows its initial. While one isn't set up, a quiet **+** at the
  bottom, "Set up more providers", opens Settings › Providers (not in a dialog).
- **The search field** (top right, focused on open) finds models in every provider by name, id or provider.
  Each result says which provider it's from; Enter picks the first, which is filled.
- **The pane:** the provider and account ("Claude Code · Claude Max"), then its models, the current one ticked. At
  most 40 rows of a provider at once ("Showing 40 of 243. Search to narrow the list."). A choice that isn't a
  model ("Same as Threads") leads the list.
- **The star** ends each row: on hover or focus, and always when starred. It's ink, never the accent. Starring
  neither picks the model nor closes the picker. The engine keeps them (`settings.favoriteModels`). A starred model its provider no longer lists is greyed, "Not offered
  right now", and can be unstarred.
- **Favorites are in the user's own order.** A new star goes last. Drag a row (by touch, its grip) or press
  Alt+↑ / Alt+↓ to move it; the others glide out of its way, Esc puts it back, and the order is saved once, on
  the drop. Only the Favorites pane can be reordered. A favorite that's hidden keeps its place.
- **The default for new threads** is tagged **Default** [`.badge`] wherever it's listed: the first favorite that
  can run, else the first ready provider's default (rule: [screens.md › New thread](screens.md#new-thread)).
- **It opens** on Favorites when the current model is starred, otherwise on its provider, so the current model
  is always in view.
- **Newer models:** one the installed program runs but is too old to list (`unlisted`) is a row like any other.
  In its provider's pane, quiet text beside its name says "Newer than Claude Code 2.1.346", cut short before the name is.
- Under both panes: **Effort** and the footnote, where the picker has them. Choosing an effort applies it and
  leaves the picker open, and the raised thumb glides to it (`--dur-4`, glide); picking a model closes it.
  A right-click on a level (Shift+F10 or the menu key when
  it has focus; the tooltip says "Right-click to make default") makes it the default for new threads
  (`settings.defaultEffort`, Medium at first). There's no title: "Default" stands right over that level, or
  "Default: Medium" at the start of that line when the model doesn't have it. Under the levels, one quiet line,
  "Right-click a level to make it the default everywhere". Nothing explains what effort is. The levels
  are still named "Effort" for screen readers, with the default in their description.

Provider logos are the official marks, bundled in `apps/web/src/composer/logos/`; where each came from is at the
top of `marks.generated.ts`. Read the logo from provider metadata, never from a provider name.

## List rows [`.row`, `.arow`]

One status-glyph column (`--glyph-col` 16) on the left in every list, so glyphs align across the
sidebar, the Inbox, the Agents panel and the palette. Ages and counts right-aligned
and tabular.

| Row | Anatomy |
| --- | --- |
| Sidebar | `--row-h`, 8 px padding, glyph · title (`--fs-row`, `--text-2`) · age (`--fs-meta`). Hover reveals ⋯ over the age; a project row reveals + and ⚙ over its count |
| Sub-agent in the sidebar | only the one you're viewing: 26 high, indented, a 2 px guide line, the one filled row; its thread's row reads in `--text-1` |
| Sidebar in edit mode (M3.30) | checkbox · glyph (or a project's tile) · title · age; the whole row is the checkbox (`role="checkbox"`, `aria-checked` true, false or mixed), Space or Enter toggles; no hover actions; a picked row reads in `--text-1` with no fill, so it never passes for the current page |
| Agents panel | two lines: glyph · name (`--text-1`) · coarse age ("3m"); then provider logo · model · what it's doing now (`--text-3`, one line, cut with tooltip) |
| Agents' line in the conversation | 28 px: glyph · "3 agents working · 1 waiting" · › |
| Inbox | two lines: glyph · **title** (semibold until seen) · project · age; then why it's here · detail (`--text-3`, one line). Open Receipt, Mark as seen and ⋯ float over the age on hover and on the selected row |

States: default · hover (`--fill-hover`) · current or selected (`--fill-selected`, `--text-1`,
`aria-current` or `aria-selected`) · focus · needs you (the accent dot in the glyph column, the only
accent in the list) · stale (`--ghost`) · just returned to (glows once). Hover-revealed actions also
appear on `:focus-within` and fade at `--dur-1`.

Keys: lists are listboxes or menus; ↑/↓ move (J/K too on the Inbox and in the Agents panel), Enter
opens, Home/End jump. A list is one Tab stop (roving focus), never one stop per row.

## Expandable rows

`settings/Fold.tsx`, for a page of things that each have a state and a few details (Settings › Providers).

- **Closed:** at least 60 high in a group's bordered list: a 16 px icon · the name (`--fs-row`, medium) over one line of
  state (a glyph and a word in `--text-2`, then the detail in `--text-3`, cut with a tooltip) · up to two controls ·
  a chevron. The whole row opens it, chevron included; nothing may sit over the chevron. The controls work without opening it. Under 960 px wide they drop below the text.
- **Open:** lines (`Line`) indented to the name, in shared columns: label (152) · what it says · controls. No hairlines
  and no box inside. `head` lines are semibold and head what's under them; `fact` lines are quieter.
- **Info mark** (`Help`): a 14 px mark in a 20 px button for help that isn't worth a line. Its text is the tooltip and the
  button's name.
- **Keys:** the row is one button (`aria-expanded`), then its controls, then what it opened. Enter or Space toggles.
- **Motion:** [motion.md](motion.md) › Disclosure: the chevron turns, the lines fade in, what follows slides (FLIP).
- A row opens by itself only when something in it needs a look. Rows open independently.

## State glyphs [`.glyph`]

One meaning each, everywhere. Status never relies on colour alone: a shape, a word and a colour.

| Glyph | Meaning | Colour |
| --- | --- | --- |
| ● 7 px dot | **needs you** (a thread's own agent asks) | `--accent`, the only accent in any list |
| ◌ turning arc | working, or waiting on its agents | `--text-2`; all spinners in one phase |
| ● 6 px dot | ready to review | `--text-1` (ink) |
| ⊗ | a check or a run failed | `--negative` |
| ⊗ grey | a check failed and you accepted it (M4.1): a failure still, never a pass | `--text-3` |
| ✓ in a circle | a check passed; you signed a statement off | `--positive` |
| ◷ clock | queued; a follow-up waiting; a sub-agent waiting for its thread's agent | `--text-3` |
| ○ ring | a statement nobody has proven yet | `--text-3` |
| ✓ | a sub-agent is done | `--text-3` (not green: an agent finishing isn't a check passing) |
| ■ | a sub-agent was stopped | `--text-3` |
| ● 6 px dot | Run is up | `--live` |

A sub-agent is always **working, waiting, queued, done** or **stopped**: the same five words in the
panel, the palette and About this thread. The conversation's line says "finished" for done. A changed glyph pops in (`--spring-pop`).

## Badges and counts

- **Count pill** (Agents button): `--badge-h` 18, `--r-full`, `--fill-quiet`, `--fs-meta` semibold,
  `--text-2`, tabular. Neutral: agents never need you. No pill at zero.
- **Inbox count**: what waits and hasn't been seen, as bare text, `--fs-meta` semibold, `--accent-text`. The
  only accent in the sidebar. Nothing at zero.
- **Tag** ("API key", "own worktree"): `--fs-meta`, `--text-3`, `--fill-quiet`, `--r-xs`, 2 × 6 px.
  Never a decorative status pill (rule 1).
- A count change pops (`--spring-pop`).

## Inputs [`.input`, `.select`, switch, checkbox, segmented]

- **Text input**: 28 high, 8 px padding, hairline `--line-2`, `--r-sm`, `--bg-raised`, `--fs-ui`;
  placeholder `--text-3`. Focus: border `--focus` plus a 3 px ring of `--focus` at 20%. Invalid: border
  `--negative` and one line under it saying what's wrong and how to fix it (`aria-invalid`,
  `aria-describedby`). Disabled: `--ghost`.
- **Search field** (palette): borderless, 16 px icon, the full width of its surface.
  Its results: [screens.md › Search](screens.md#search-ctrlk).
- **Composer field**: see [screens.md › Composer](screens.md#composer-and-its-pickers).
- **Switch**: 30 × 18 track; the track colour changes at once (`--fill-press` off, `--key` on), the knob
  springs (`--dur-3`, snap). Space toggles. `role="switch"`, `aria-checked`.
- **Checkbox**: 16 px, `--r-xs`, `--line-3` ring; checked: `--key` with an `--on-key` tick; mixed: `--key`
  with an 8 × 2 `--on-key` dash (`ui/Checkbox.tsx`; a row that is a checkbox draws only the box).
- **Segmented control**: a `--fill-quiet` track, 2 px inset; a raised thumb (`--bg-raised`,
  `--shadow-1`) glides to the chosen option as a shared element (`--dur-4`, glide). `role="radiogroup"`;
  ←/→ move and choose.
- **Radio cards** (Settings, a project, Add project): one Tab stop; the arrow keys move and choose, around the
  ends (`ui/radios.ts`).
- **Slider** (conversation text size): native range on the tokens; ←/→ step one size, the preview
  updates live.

## Dialogs

For a decision that must be made before anything else (the close-with-agents-running dialog of decision
0007, discarding an attempt). Everything else is inline, a sheet or a layer.

`--bg-overlay`, `--r-lg`, `--shadow-3`, 440 px wide, 24 px padding, over a `--scrim` at `--z-dialog`.
Title `--fs-title` semibold; body `--fs-row` `--text-2`; actions right-aligned, the primary (key) last.
A destructive primary is a key button with a plain verb ("Stop them and quit"), never red fill.

Keys: focus starts on the least destructive action; Tab is trapped; Esc and clicking the scrim cancel, also
when what had focus went away (a button that turned off); Enter activates the focused button only. Focus
returns to the opener on close. `role="alertdialog"` when it interrupts, with `aria-labelledby` and
`aria-describedby`.

## Sheets [`.pop.sheet`]

A popover with content and actions, anchored to its opener: **About this thread** (400 px, under the
title). Sections with 12 px semibold heads, glyph rows with their actions on the right. Opens like a
menu; Esc closes; focus moves into it and returns to the opener.

## Toasts

Not in the prototype; added here so builders don't invent their own. A toast only confirms an action you
just took whose result isn't otherwise visible ("Link copied", "Exported to Downloads", "Archived ·
Undo"). **Never** for engine state (shown in place), for what needs you (the Inbox and its dots), or for
errors that need action (an inline error card).

Bottom-right of the main area, 16 px inset, above the drawer. `--bg-overlay`, hairline `--line-2`,
`--r-md`, `--shadow-2`, 8 × 12 px padding, `--fs-ui`, at most 360 px, optional one action (ghost button)
and ×. One at a time: a new toast replaces the old. Stays 4 s, paused while hovered or focused.
`role="status"`, polite. Esc dismisses it while focused. Review it in the real app before relying on it.

## Code blocks

- **Inline code**: `--font-mono` 0.86em on `--fill-selected`, `--r-xs`, 0.08 × 0.3em padding, no border,
  ligatures off, the prose colour.
- **Block**: `--bg-sunken`, `--r-md`, hairline `--line-1`, `--fs-code` / `--lh-code`, 12 × 16 px
  padding, scrolls horizontally (no wrap) with a header line: language in `--text-3` and **Copy** (ghost,
  sm) on hover or focus. The header isn't selectable, so a copied reply has the code and nothing else. Shiki highlights in a worker, with one light and one dark theme matching the
  tokens; unhighlighted text shows at once and colour arrives when ready.
- **Command well** (request card, work log): `--bg-sunken`, the prompt `$` in `--text-3` (not
  selectable), the command in `--text-1`, the folder right-aligned in `--text-3` `--fs-meta`.
- **Diff**: rows on `--diff-add` / `--diff-del`, gutter numbers `--text-3`, virtualized.
- **Log and terminal**: `--font-mono`, `--text-prose`, `pre-wrap`, hanging indent 4ch; ANSI colours from
  `--ansi-*`; links `--link` with a 40% underline, clickable.

Keys: Copy is a real button; Ctrl+C copies a selection; a focused block scrolls with ←/→.

## Tabs

Tabs say what they are ("Run pnpm dev", "Terminal PowerShell"), never "Tab 1" (rule 3).

**Drawer tabs** [`.dtab`]: 24 high, 8 px padding, `--r-sm`, `--fs-ui` `--text-2`; a 14 px glyph or icon
first (Run's glyph is the run's state); selected: `--fill-selected`, `--text-1`. A closable tab has an
18 px × that shows on hover and focus. **Section lists** (Settings, a project): vertical, 200 px, the
selection glides between rows.

Keys: `role="tablist"`; ←/→ (↑/↓ for vertical lists) move and select, Home/End jump; Delete or the ×
closes a closable tab; the tab panel follows. Middle-click closes a terminal tab.

## The drawer [`.drawer`]

The container for Run and Terminal (see [layout.md](layout.md) and [screens.md](screens.md#the-run-and-terminal-drawer)).
`--bg-panel`, a `--line-1` hairline on top, `--drawer-h` high. The top edge is a 9 px resize grab area.
Header (`--pane-head-h` 40): tabs · + (new terminal) · spacer · Clear (on Run) · Hide ⌄. The body scrolls
and fades out over `--fade-drawer` (14 px) under the header so a cut line reads as scrolled.

States: closed · open on a tab · resizing (nothing animates) · empty ("Nothing is running in this
checkout" and F5). Keys: Ctrl+J shows or hides it on the last tab; Ctrl+` opens it on a terminal; focus
moves into the drawer when it opens from a key and back to where it was when hidden; the resize handle
takes ↑/↓ (16 px steps) when focused.

## Empty, loading and error states

| State | How it looks |
| --- | --- |
| Empty | one sentence saying what will appear and the one action that makes it appear |
| Loading | skeleton bars in the shape of what's coming (a 1.6 s pulse). Titles and the crumb show at once; only the body waits. Never a centred spinner |
| Error | one quiet card: what happened, in words; the exact detail in mono; the actions that help |
| Engine away | a banner ("Reconnecting in 3 s…", Retry now); Run disabled ("Waiting for the engine"); sending pauses ("Nothing you type is lost"); everything stays readable. When the last session's engine still has work (Quit › Wait), the banner says that instead, with how many are at work and a ghost **Stop them**, which asks once in a dialog. When one of them waits for an answer, the icon takes the accent and the button its default look |
