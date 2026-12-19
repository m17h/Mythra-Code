# Pro UI design system

Morgan's brief (2026-11-01): a clean interface that feels like a professional
Apple app, with ideas from pro tools such as Linear, Raycast and Xcode.
Density is balanced, like Xcode or Finder. All built-in themes stay, and each
keeps its accent. Since 1.37.3 Mythra and Light Mythra are orange (the brand
colour); Legacy Mythra (`legacy-mythra`) and Legacy Light Mythra
(`legacy-light-mythra`) keep the original cyan/blue look exactly. In the two
orange themes the warning ink (`--orange`, a frozen name) is amber-yellow so a
warning never reads as the accent.

## Owner rules (read first; they override anything below)

Morgan set these after the December 2026 redesign undid several of them.
Every UI change, and especially any future redesign, must keep them. Change
one only when Morgan explicitly asks for that change.

1. **No coloured lines or bars at a row's left edge**: not for selection,
   focus, hover, a working state or a highlight, anywhere (sidebar, Settings
   rail, lists, menus, queues). Never an outline or focus ring around the
   selected sidebar thread. Selection is a background fill, plus a heavier
   title in the sidebar.
2. **Agent work stays condensed.** In the conversation, a run is one line
   ("Worked for 3m 4s · 2 commands · 2 files +8 −1 · Work log ›"; while it
   works, one line with the current step). Every step lives in the **Work
   log** window. Never list, stream or expand steps in the chat.
3. **Keep names as they are.** Don't rename features, panels, sections,
   buttons or settings unless Morgan asks. Current names: **Tools** (right
   panel, never "Workspace"), **Activity** (sidebar row for threads across
   projects and computers), **Work log** (per-run window), **Chats**,
   **Settings** and its section names, **Skills & MCP**. Two features must
   never share a name.
4. **Don't break the effort sliders.** The reasoning slider stays inline in
   the composer and visible at every width. Every slider style (Studio,
   Aurora, Astra, Pixel, Ink, Reactor, Comet, Coil, Poet) must look and
   animate exactly as in the last release, including the Settings previews
   and per-project overrides. Before shipping a composer change, check every
   style in dark and light against the last release.
5. **Keep what exists.** A redesign may move or restyle a feature but must
   not remove it or change how it behaves without asking. Compare the
   behaviour of each surface with the last release before calling it done.
6. **Fixed look-and-feel decisions:** the animated logo on the new-thread
   screen stays as is, including its continuous idle animation; the working mark is the dot-matrix (never a spinner);
   sidebar thread cards are two-line; projects in the sidebar collapse and
   remember it; the composer never shifts or changes height; dialogs dim with
   `--scrim` and blur 6px, identically on macOS and Windows (no platform or
   reduced-transparency carve-outs).
7. **Showing work to Morgan:** a curated set of about 15 key screens with a
   Before/After toggle, not hundreds of screenshots.

This is the reference for everything drawn in the app:

| What | Where |
| --- | --- |
| Tokens | `src/styles/lumen/tokens.css` |
| Primitives | `src/components/ui/` (import from `components/ui`) |
| Primitive styles | `src/styles/ui/*.css` |
| Live gallery | `npm run dev`, then open `/?ui-gallery` (dev builds only; `&theme=kiwi`, `&demo=dialog`) |

New UI is built from the primitives. Don't restyle a primitive locally; add a
variant to it instead.

## Compatibility rules

These rules apply to every stylesheet in `src/styles/lumen`, `src/styles/ui`
and the component sheets. The production targets are Safari 13 on macOS and
Chrome 105 on Windows.

- **No `@layer` and no container queries.** For width-responsive components,
  use `useWidthBucket(ref, [sm, md])`. It writes `data-size="sm|md|lg"` on the
  element, and CSS keys off that attribute.
- **Themed rules start with the shell scope**
  `.app-shell[data-theme][data-color-scheme]`, which has (0,3,0) specificity.
  The UI sheets load after Lumen and before `custom-themes.css`. Compiled
  custom themes are scoped at (0,5,0), so they always win.
- **No `:is()`, `:where()`, `:has()` or `:focus-visible` inside a selector
  list.** Safari 13 drops the whole rule. Write `:focus-visible` rules on their
  own, and repeat them with `html[data-input-modality="keyboard"] … :focus`.
  `:has()` may only add polish, never carry layout or state.
- **`color-mix()` only after a plain fallback.** Declare the plain value
  first, then add the `color-mix()` version later or inside
  `@supports (color: color-mix(in srgb, red, blue))`.
- **No raw colours outside `tokens.css`.** `npm run check:css` lists them.
  Exceptions are in `scripts/css-token-allowlist.json`, each with a reason.
  A literal inside a `var()` fallback is allowed.
- Delete legacy CSS rather than overriding it. When a primitive replaces a
  surface's styles, remove the old rules in the same change.

## Tokens

There are two tiers.

- **Tier A is the theme contract.** These are the names
  `src/lib/customThemes/spec.ts` knows: `--bg`, `--sidebar`, `--panel*`,
  `--field`, `--menu-surface`, `--line*`, `--text`, `--ink-2`, `--muted*`,
  `--accent*`, `--on-accent`, `--lm-fill`, the status inks and tints, `--r-*`,
  `--fs-*`, `--elev-*`, `--diff-*`, `--syntax-*`, `--signal-*`, `--git-*` and
  so on. Only theme blocks set them: the built-in themes in `tokens.css` and
  compiled custom themes. **Values may change, but names are frozen.** Never
  rename or remove one. Old aliases (`--green*`, `--amber`, `--lm-grad*`,
  `--lm-glow`, `--fs-micro`…) stay for themes and custom CSS. Don't use them
  in new rules.
- **Tier B is what component CSS reads.** These are derived from Tier A on
  the same selector, so a theme's override reaches every component. Never
  define a Tier-A name from a Tier-B one.

| Group | Tier-B names |
| --- | --- |
| Surfaces | `--surface-canvas` < `-base` < `-source` (sidebar, rails) < `-card` < `-raised` < `-strong`; `-field`, `-menu`, `-code`; states `-hover`, `-pressed`, `-selected`, `-selected-hover` |
| Ink | `--ink-primary`, `-secondary`, `-tertiary`, `-quaternary`, `-reading` (chat prose), `-code` |
| Lines | `--border-subtle`, `--border`, `--border-strong`, `--popover-edge` |
| Controls | `--control-bg`, `-bg-hover`, `-border`, `-edge-strong` |
| Accent | `--accent-ink`, `--accent-fill`, `-fill-hover`, `-fill-press`, `--accent-ring`, `--on-accent` |
| Status | `--success`, `--warning`, `--danger`, `--info-ink`, each with `-soft` (tint) and `-line` (hairline); `--on-danger` |
| Shape | `--radius-chip` 4, `-control` 6, `-card` 10, `-popover` 10, `-tooltip` 6, `-dialog` 12 |
| Shadow | `--shadow-control`, `-popover`, `-drag`, `-dialog`. Only things that float cast a shadow. |
| Type | `--type-caption`, `-section`, `-small`, `-small-strong`, `-ui`, `-ui-strong`, `-pane`, `-reading`, `-heading`, `-title`, `-display`, `-code`, `-mono-ui`. Each is a `font` shorthand. |
| Motion | `--dur-press` 60, `-fast` 100, `-base` 160, `-slow` 240, `-slower` 360; `--ease-out`, `-in`, `-in-out` |
| Focus | `--focus-color`, `--focus-width` 2, `--focus-offset` 2, `--focus-ring-field` |
| Sizes | `--ctl-sm/md/lg` 24/28/32, `--row-sm/md/lg` 28/32/52, `--icon-xs…lg` 12/14/16/20, `--dialog-sm…xl` 400/560/720/960, `--menu-min/max`, `--popover-max`, `--tooltip-max`, `--toast-w` |
| Stacking | `--z-raised` < `-sticky` < `-composer` < `-drawer` < `-drawer-chrome` < `-peek-scrim` < `-peek` < `-popover` < `-modal` < `-toast` < `-top`. Use a raw number only to order siblings inside one component. |

**Signal and Git colours (optional in custom themes):**

- `--signal-1/2/3` are the logo's own gradient.
  - Mythra: `#FFC15E` / `#FF7A1F` / `#E8480C`.
  - Light Mythra: `#F58220` / `#E8620F` / `#C9450A`.
  - Legacy Mythra: `#35E7F2` / `#148EFF` / `#1644E8`.
  - Legacy Light Mythra: `#08AEEA` / `#176BFA` / `#1247D9`.
  - Every other theme falls back to its accent.
- `--git-modified`, `-added`, `-untracked`, `-deleted`, `-renamed` and
  `-conflict` default to the status inks. The accent never means a Git state.

## Type

Seven sizes and three weights (400, 500, 600). Nothing is smaller than 11px.

| Role | Token | Size / line |
| --- | --- | --- |
| Captions, meta, section labels | `--type-caption`, `--type-section` (600) | 11 / 14 |
| Secondary text | `--type-small` | 12 / 16 |
| Interface text, buttons, rows | `--type-ui`; pane titles `--type-pane` | 13 / 18 |
| Chat prose | `--type-reading` | 14 / 22 |
| Section and card headings | `--type-heading` | 16 / 22 |
| Sheet and page titles | `--type-title` | 20 / 26 |
| Landing headline | `--type-display`, `--track-display` | 28 / 34 |
| Code | `--type-code` (blocks), `--type-mono-ui` (paths and hashes in UI) | 13 / 20, 12 / 16 |

- Mono is only for code, commands, paths, branches and hashes. Labels,
  counts, kbd hints, badges and captions are never mono.
- Captions are in sentence case: no `text-transform: uppercase`, and no wide
  tracking.
- Numbers that change use `.ui-num` (tabular figures). Text that may overflow
  uses `.ui-truncate`, and the full text goes in a tooltip.

## Spacing, shape and density

- **Spacing:** a 4px grid. The steps are `--s-1` (4), `-2` (8), `-3` (12),
  `-4` (16), `-5` (20), `-6` (24), `-8` (32), `-10` (40) and `-12` (48), plus
  `--s-half` (2) and `--s-1h` (6) for optical work.
- **Corners:** rounded squares, never ovals (Morgan).
  - Chips, badges and kbd: 4px.
  - Controls and menu items: 6px.
  - Cards, list rows, menus and popovers: 10px.
  - Dialogs, sheets and toasts: 12px.
  - `--r-pill` is only for switch tracks, slim rails and progress bars.
- **Window structure:**
  - The sidebar, chat and Tools sit flush, split by 1px `--border` hairlines,
    with no floating islands.
  - Content panes use `--surface-base`; source lists use `--surface-source`.
  - Cards (`--surface-card` with a 1px `--border`) group content. Don't nest
    cards; inside a card, use hairline rows.
- **Hit targets:** every target is at least 24px, including when an icon is
  smaller.

## States

All primitives share one state language.

- **Hover:** a `--surface-hover` fill. No lift, no shadow change.
- **Pressed or on:** `--surface-pressed`. A toolbar toggle that is on also
  gets an accent icon.
- **Selected in a list:** the neutral `--surface-selected` fill. The accent
  marks only an icon, a check or a dot.
  - **Never a coloured bar or line at a row's left edge** for selection,
    focus, work or highlight: not in the sidebar, the Settings rail, menus or
    lists. Morgan has removed it from this app several times. Selection is
    the fill (plus a heavier title in the sidebar); forced colours get a
    `Highlight` outline.
  - Sidebar thread cards never show the accent focus ring: opening a card
    leaves focus on it, and the ring read as a blue outline around the
    selection. Keyboard focus on another card shows the hover fill; forced
    colours keep a `Highlight` outline.
  - A selected choice card (a theme tile) uses a 1px `--accent` border plus
    `0 0 0 1px var(--accent)`.
- **Disabled:** opacity .45, no hover, `cursor: default`. A disabled button
  that needs a reason gets a tooltip.
- **Busy:** `Button busy` replaces the icon with the working mark and keeps
  the button's width.
- **Focus:** keyboard focus only (`:focus-visible`, plus the
  `data-input-modality="keyboard"` duplicates).
  - Buttons, segments, tabs and switches: a 2px `--focus-color` outline at
    2px offset.
  - Fields and selects: a `--focus-color` border plus `--focus-ring-field`.
  - Menu rows: the `--lm-menu-focus` fill. Hover is the lighter hover
    fill.
  - Remove `outline` only in a rule that also draws one of these.
- **Modal focus:** modal surfaces contain focus with `useModalFocus` /
  `containTab`. What they cover is `inert`, Escape closes from anywhere, and
  focus returns to the opener.

## Icons

- Use lucide at 12, 14, 16 or 20px (`ICON_PX`: `xs`, `sm`, `md`, `lg`). 24px
  is only for illustrations and empty states.
  - 16 is the default in rows and buttons.
  - 14 is for small buttons and meta.
  - 12 is for inline marks.
- The stroke is 1.75 everywhere, set globally (`.ui-icon-xs` uses 2.25).
  Don't pass `strokeWidth`.
- Icons are decorative (`aria-hidden`). An icon-only control is an
  `IconButton`; its `label` is required and becomes the tooltip.
- Provider logos are `ProviderMark`, never an ad-hoc `<img>`.

## Motion

- Durations are `--dur-*` and the easing is `--ease-out`. Entrances move at
  most 4–6px. Nothing bounces, overshoots, lifts on hover, shrinks on press,
  staggers or loops for decoration. The one exception is the animated logo
  on the new-thread screen, which keeps its idle loop (breathe, sheen, caret
  blink) while it is on screen.
- Every animation and transform sits inside
  `@media (prefers-reduced-motion: no-preference)`. Under reduced motion,
  things fade or appear.
- Legacy buttons animate colour only (`color`, `background-color`,
  `border-color`, `box-shadow` at `--dur-fast`), with `--dur-press` on
  `:active`.
- The one continuous motion is the working mark while work is actually
  running. **There are no spinners.** A spinning ring, `.spin` or
  `LoaderCircle` is never used (owner decision, 2026-11-18). Loading content
  shows a `Skeleton`, and running work shows `PixelStatus` /
  `PixelWorkingMark`.
- Expanding panels use `SmoothDisclosure`
  (`src/components/SmoothDisclosure.tsx`).
- `AnimatedMythraLogo` is a protected exception. Don't touch it.

## Primitives

All primitives are exported from `src/components/ui/index.ts`. Classes are
prefixed `ui-`. Legacy class names that themes target (`primary-button`,
`secondary-button`, `icon-button`, `toggle-switch`, `lm-empty`, `app-toast`)
are still emitted, so existing custom themes keep working.

| Primitive | Use |
| --- | --- |
| `Button` | Variants: `primary` (one per view), `secondary`, `ghost` (toolbars), `danger` (red ink, quiet), `danger-solid` (the confirm in a destructive dialog), `inverse`, `link`. Sizes `sm`/`md`/`lg` = 24/28/32. Props: `icon`, `iconAfter`, `shortcut` (a `ShortcutId`, rendered as a platform-correct kbd hint), `busy`, `pressed`, `fullWidth`. |
| `IconButton` | Square `ghost` or `secondary` button. `label` is required: it gives the aria-label and the tooltip, with the shortcut if one is given. |
| `Input`, `TextArea`, `SearchField`, `Field` | Use `Field` to wrap a control with a label, help text and an error (`aria-describedby` is wired). `SearchField` has a leading icon and a clear button. |
| `Menu`, `MenuItem`, `MenuSection`, `MenuSeparator` | Menus are top-layer popovers anchored to their trigger, with roving focus, typeahead and Escape. Items take an `icon`, a `description`, a `shortcut`, `checked` (checkbox) or `selected` (radio), `danger`, and `disabled` with a `reason`. |
| `Popover` | Anchored, non-modal content (usage, filters). Closes on an outside press or Escape. |
| `Select` | A single choice from a list, styled like a field. Use it instead of a native `<select>` in the app chrome. |
| `SegmentedControl` | 2–4 mutually exclusive views or modes, on a recessed track. |
| `Tabs` | `line` tabs inside a pane; `rail` for vertical navigation. They take `count` and `icon`. |
| `Switch`, `Checkbox`, `Radio` | Use a switch to apply a setting immediately. Checkboxes and radios are for forms. A switch is 32×18 (`sm` is 26×14). |
| `Badge`, `GitStatusBadge` | Tones: neutral, accent, success, warning, danger, info. Kinds: `count`, `status` (with a dot), `tag`; `outline` is also available. Git letters use `--git-*` and carry a full name for screen readers. |
| `Card`, `CardRow` | Grouped settings and content. Rows are separated by hairlines. |
| `ListRow` | `single` (32) or `double` (52, inbox-style: title plus context). Hover actions overlay the meta, so the label never reflows. `nav` marks the current row with the selection fill. |
| `Tooltip`, `useTooltip`, `Kbd` | Tooltips appear after 500ms (instantly when moving between tooltips), are at most 280px wide and are never interactive. `Kbd` renders a shortcut for the current platform. |
| `Dialog` | Sizes `sm`/`md`/`lg`/`xl`. Props: title, description, optional icon tile with a tone, footer and `footerStart`, `role="alertdialog"` for destructive confirms, and `initialFocus`. |
| `toast` + `ToastViewport` | See "Overlays". |
| `Banner` | An inline, persistent notice in a pane (info, success, warning, danger), with at most one action. Not for transient events. |
| `EmptyState` | Icon, title, one sentence and one next action. Sizes: `lg` (a whole pane), `md` (a section or popover list), `inline`. |
| `Skeleton` | Loading placeholders that keep the final layout. A still block under reduced motion. |
| `PixelStatus`, `PixelWorkingMark` | See below. |
| `ProviderMark`, `providerName` | See below. |
| `useWidthBucket` | Width-responsive components without container queries. |
| `anchor.ts` | `portalHostFor`, `useAnchoredPosition`, `showInTopLayer`, `useOutsidePress`: positioning shared by menus, popovers and tooltips (zoom-aware). |

### PixelStatus and the signal colours

**Status is a shape.** Every run state is a 3×3 dot glyph with its own
figure. Colour only reinforces it.

| State | Figure |
| --- | --- |
| `working` | A comet on the ring, in the signal colours |
| `starting` / `queued` | The centre dot |
| `needs-you` | A plus, in amber. It pulses twice on arrival, then holds still. |
| `done-unread` | A check, in success green |
| `done` | A check, in quiet ink |
| `failed` | An X, in danger red |
| `paused` | Two columns |
| `stopped` | A half-strength ring |
| `unknown` | Four corners |

- **Sizes:**
  - `xs` / `sm`: inline, in buttons, the streaming caret.
  - `md`: the default, for sidebar cards, headers and rosters.
  - `lg`: cards and receipts.
  - `xl`: empty and loading states.
- `PixelWorkingMark` is `PixelStatus state="working"`. Pass `live={false}`
  to freeze it.
- The glyph is decorative unless it has a `label`. The words beside it and
  the app's status region carry the meaning. Status words are never removed
  or recoloured into the accent.
- **Signal rule:** `--signal-*` appears only while an agent is actually
  working. That covers the live dots and a 2px line under a busy stage
  header. It never goes on surfaces,
  buttons, text, borders, hover, selection or focus.

### ProviderMark

`<ProviderMark provider="claude" size={14|20|28} label />` draws the brand
plate (`--brand-*`, the same in every theme) and optionally the provider
name. `providerName(id)` gives the display name. Provider = the company
("OpenAI", "Claude", "Cursor", "OpenRouter", "LM Studio"); runtime = the
program ("Codex CLI", "Claude Code", "Cursor Agent").

## Overlays

- **Scrim and blur.** Every dialog, sheet and palette sits on one `--scrim`
  per theme (about 50% black on dark themes, a cool 26% veil on light ones)
  with a **6px backdrop blur**.
  - The blur is identical on macOS and Windows and stays on under
    `prefers-reduced-transparency` (Morgan, 2026-12-17). Don't add a
    platform or preference carve-out.
  - Drawers (sidebar peek, the narrow Tools sheet) use the scrim without
    blur, so what is behind them stays recognisable.
  - `--scrim-media` is for the image viewer only.
- **Dialogs are top-anchored.** They sit `max(48px, 10vh)` from the top, so a
  dialog that grows (an error, a disclosure) extends downwards instead of
  jumping. Settings, onboarding, the palette and the shortcuts sheet keep
  their own placement.
- **Menus and popovers** use `--surface-menu`, `--shadow-popover` (the shadow
  includes the hairline) and a 10px radius. They render in the top layer,
  inside the nearest open dialog when there is one. They enter with a
  4px / 160ms fade, and only fade under reduced motion.
- **Toasts** have one queue: `toast.success / info / warning / error /
  progress`, or `toast.show({...})` and `toast.update(id, …)`.
  - **Placement:** top-right, 12px under the title row and 16px from the
    right edge plus `--toast-inset-right`. Newest is on top, at most 3 are
    visible, and the rest collapse into "+N more". The same message twice
    refreshes the visible toast.
  - **Timing:** info 4s, success 3s, warning 6s. Errors and progress stay
    until closed or updated. Toasts with actions stay 7s. Hover, focus or a
    blurred window pauses the timer.
  - **Copy:** past tense, no final period ("Thread archived"), with at most
    one action such as "Undo".
  - **Pinned:** `pinned: true` (with `durationMs: 0`) is for a request that
    is still waiting. It has no close button, sits above the others and never
    folds into "+N more"; only its actions or code end it.
  - Mount `<ToastViewport />` once, in the app shell. Don't build another
    toast.
- **Inline over overlay.** A persistent problem is a `Banner` in the pane it
  concerns, not a toast.
- **The usage popover is a summary** of Settings › Usage › Limits: one meter
  per window with its reset time and a pace line in the meter's own terms
  ("Under pace · 34% used"; the tick shows how much of the window has gone,
  and both are spelled out on hover and for screen readers), then "More
  usage details", which opens Usage on Limits. "View limits" on a spending
  toast, the Claude rate-limit notice and the sidebar meter go there too.

## Approvals

Rule: a request (approval, question, the API-billing sub-agent card) always
has a visible surface until it is answered. Nothing but its own buttons
answers it.
- **The open thread's request** docks above its composer: shield, title,
  "Requested 12s ago", the reason, the command and the choices. Its ⌘↩ hint
  shows only while focus is inside the card; ⌘↩ never answers Mythra's own
  `openkiwi/*` cards. The transcript keeps a one-line marker in the turn's
  gutter ("Waiting for approval · Jump to request").
- **When that composer isn't on screen** (Settings or the Welcome covers the
  shell, another computer is shown, or the composer view crashed) the request
  opens the dialog instead, over whatever covers it. "Later" there goes back
  to the thread, where it stays docked. A desktop notification fires for it
  when the window is in the background.
- **Another thread's request** raises a pinned warning toast (Review, Open
  thread; Open thread closes Settings or the Welcome first), a line in the
  composer tray, "Needs approval" in the stage header status, and the
  sidebar and Activity marks. ⇧⌘A goes to the open thread's request, or reviews
  another thread's.

## Copy

- Use sentence case everywhere, including buttons, menu items, headers and
  captions.
- Name the action, not "OK" or "Yes": "Archive thread", "Discard changes".
  Destructive confirms say what is lost.
- End a command label with "…" only when choosing it asks for more input
  first ("Commit…", "Switch or create branch…").
- Write shortcuts per platform: ⌘ on macOS, Ctrl on Windows and Linux. Use
  `Kbd` / `shortcut` props, never a hard-coded "⌘" in copy.
- Be plain and short. Don't blame the user. Error text says what happened and
  what to do next.
- The right-hand panel is **Tools**, never "Workspace" (see Naming).

## Title row and stage header

- **One 48px row** (`--chrome-h`) runs across the window. The sidebar header,
  the stage header and the Tools header use it and end in the same 1px
  `--line` hairline (`src/styles/lumen/chrome.css`; `.chrome-row` opts a pane
  header in). `--topbar-h` is an alias of `--chrome-h`.
- **macOS** uses an overlay title bar (`titleBarStyle: "Overlay"`, traffic
  lights at 16,24): `useWindowChrome` sets `html[data-titlebar="overlay"]`,
  and whichever header starts at the window's left edge is inset by
  `--traffic-inset` (78px; 0 in fullscreen, `html[data-fullscreen]`). Empty
  space in the headers drags the window (`data-tauri-drag-region`, only on the
  element that carries it). Windows keeps native decorations.
- **Sidebar header:** [traffic lights] machine switcher … hide sidebar. No
  wordmark; the mark shows only without the overlay title bar.
- **Stage header** (`StageHeader.tsx`, also used by the remote stage and the
  theme preview), left to right: show sidebar and New thread (only while the
  sidebar is hidden), the project crumb (reveals it in the sidebar) / the
  thread title (double-click, F2 or "Rename" edits it in place), contextual
  chips (worktree branch, pull request when there is one, handoff, parent),
  then on the right the status (only when not idle: PixelStatus, the word and
  a run timer, "Working · 2:14"; approval and setup are amber buttons), Run,
  the "…" thread menu (thread actions only; project actions live in the
  sidebar's project menu and the palette) and the Tools toggle, always last,
  with a changed-file count while Tools is closed.
- **Width** is handled by buckets, not by measuring content (`useWidthBucket`
  writes `data-size`): below 760px the crumb, Run's command name and the
  Tools label go; below 560px chip text, Run's label and the status word and
  timer go too. Hidden labels stay in tooltips and aria-labels, and the full
  state is always in a `role="status"` region.
- **Signal line:** while the open thread works, a 2px band of `--signal-1…3`
  slides along the header's hairline; under reduced motion it is a still line.
- Account usage moved from the header to the sidebar footer, beside Settings.
  While another computer is shown, its quota renders in that same footer slot.

## Narrow windows

One rule (`paneFit` in `usePaneResize.ts`), in shell pixels so UI scale
counts: with Tools open, when sidebar + a 560px stage + Tools (up to 420px)
don't fit, the sidebar tucks away (asking for it floats it over the chat);
Tools then narrows toward 340px, and floats over the stage as a sheet
(`data-tools-overlay`) only when even that won't fit. The window's minimum
width is 900px. Saved widths and the sidebar preference are never
overwritten. With the sidebar hidden or tucked, resting the pointer on the
window's left 8px for 250ms floats the sidebar in (no scrim); it goes away
300ms after the pointer leaves.

## Keyboard regions

F6 / Shift+F6 move between the sidebar, the stage header, the conversation,
the message box and Tools (`lib/focusRegions.ts`). F2 renames the open
thread. ⌥⌘1–6 open Changes, Pull request, Git, Files, Terminal and Agents
(`lib/toolShortcuts.ts`); ⌥⌘7, 9 and 0 keep their old destinations as
unlisted aliases and ⌥⌘8 opens Checkpoints. F6 also leaves the terminal.

## Lists and long panes

- A row's status ("Needs approval", "Working 2m", "Failed", "Unavailable") is
  never truncated, in any state: pinned, selected, hovered, running or with
  its menu open. A row that is running or waiting on you puts its status on a
  second line under the title, so the title keeps the row's full width too;
  idle rows and a finished row's short "Done" stay one line. A row with a
  status hides its pin glyph until the status clears; the row menu has its
  own slot. The run time appears from 10s ("Working", then "Working 12s").
- A project row shows one indicator, by priority: threads waiting on you
  (amber hand + count) over threads working (the working mark + count). The
  tooltip and the row's accessible name give both counts.
- **One working mark.** Anything running (sidebar rows, project rows, the top
  bar status, the conversation's live run line, busy buttons) uses
  `PixelStatus` / `PixelWorkingMark`, which holds still under reduced motion.
  Owner decision (2026-11-18): never a spinning ring or a second spinner
  style.
- **The composer bar** is one row under the message box: Attach, the model
  switcher, Fast (a 24px chip, OpenAI only) and the reasoning rail on the
  left; Access, Sub-agents, voice and Send/Stop/Queue on the right. The rail
  and its level name are always visible and inline (owner decision): the
  level sits in a slot as wide as the longest stop name, so it never shifts
  the bar, and hovering a stop previews its name in muted text. Width is by
  buckets (`data-size`: words drop to icons below 800px, the bar wraps below
  520px) plus `useBarFit` (`data-bar="tight"` when Fast, Stop, Queue or a crew
  name crowd it). **Full access keeps its words at every width**; the bar
  sheds the other words around it. The context ring appears once usage is
  known. Accessible names start with the visible words ("Ask to act, access";
  "Steer: …"; "Queue: …"). In the Access menu, 1 and 2 switch at once; 3 only
  moves focus to Full access.
- **Effort slider styles.** Studio (the default) is one segment per level in
  the theme accent, lit up to the chosen level, with no knob or glow; hover
  ghosts the segments a click would change, and keyboard focus rings them.
  The other styles (Aurora, Astra, Pixel, Ink, Reactor, Comet, Coil, Poet)
  keep their main-branch look: their colours on the gauge and level name,
  their 14px rail geometry inside the row-tall press target. Nothing a style
  draws may widen the bar's scroll width (useBarFit would flip to tight).
- **Queued follow-ups** show three rows, then "+N more" (an edited or failed
  row always shows).
- **Sub-agents popover:** the header holds the on/off switch; off, the
  popover says so in one line. On, it shows the mode (Auto or My crews), the
  limits, and the engine under "Advanced" (open by itself when the chosen
  engine can't start). Activity appears only when there is some. Where the
  trigger's words drop to numbers, an unconfirmed status keeps a warning mark.
- **Transcript turns:** a finished run with failed steps reads in the warning
  tone with the attention glyph ("Failed · 2 commands", "Worked for 4m ·
  2 failed"), never a green check. A failed turn ends with its error card
  inside the turn (Copy details, Retry). A one-line shell command renders
  without the code header, with its Copy inside the line. Retry resends the
  turn's prompt row with its images and only when Send would start a turn; a
  turn steered while it ran disables Retry and says why. While streaming, only
  the streaming turn's rows re-render (stable turn slots, per-run
  subscriptions). While searching, prompts unclamp and the matched row is
  outlined as well as the words.
- **Sidebar rhythm:** New thread, Search, Activity and Chats sit on a 4px gap
  under an 8px top inset. Activity counts its own badges (it was briefly called "Inbox"; Morgan prefers Activity); ⇧⌘I with the
  sidebar hidden floats it in as a peek. Palette results from another project
  switch project first.
- Settings pages have no "On this page" strip (05 P3): a page is a title, a
  one-line description, then sections (13/600 heading, optional note, a card
  of hairline rows). Section-level actions ("Create preset", "Add model") sit
  at the right of the section heading. A field's label sits above it (Scope,
  the Run popover's Command and Button label), never to its left.
- **One status block.** A problem in a Settings card is one `Banner` (icon,
  message, one action such as "Try again"), not a red line plus a grey note.
  An account that can't be checked says "Can’t verify" in the attention
  tone, as the Welcome does.

## Agent activity in the conversation

Owner decision (Morgan, 2026-12-17): agent activity stays condensed. **The
conversation never lists a run's steps and never expands them in place**;
the step-by-step record lives in the **Work log** window. (The redesign briefly
opened runs in place with live step previews; Morgan reverted that.)

- **One line per run** (`WorkLog.tsx`), in the turn's 32px gutter under the
  reply header (provider · model · effort · time):
  - **Settled:** the state glyph, the lead and the facts, then a quiet
    "Work log ›": "✓ Worked for 3m 4s · 2 commands · 2 files +8 −1 ·
    Work log ›". Failed or partly done runs lead with "Failed",
    "Partly done after 2m" or "Stopped"; a run with failed steps uses the
    attention glyph. The newest run that changed files also offers a compact
    "Review changes ›" (Tools › Changes, which shows files as they are now).
  - **Live:** one line that never grows: the working mark, the step in
    progress ("Running `npm test`", "Thinking …the newest words"), then the
    clock and step count on the right ("0:42 · 6 steps"), and "No output for
    24s" after 20 quiet seconds. Waiting for approval uses the needs-you
    glyph in amber. No step previews and no sub-agent cards in the chat:
    sub-agents show in the sidebar, the composer's Sub-agents control and
    Tools › Agents, and in the window.
  - A conversation search hit on a run shows "N matches" on its line;
    next/previous onto it opens the window at the match.
- **The Work log window** (`ActivityDetailsModal.tsx`, titled "Work log").
  It was called "Activity" until 2026-12-17; Morgan renamed it so it isn't
  confused with the sidebar's cross-thread **Activity** row. Keep the two
  names distinct. It opens from the line, from "Open work log" in the
  reply's "…" menu, or from search. It is drawn
  like `Dialog` on the shared scrim and blur, and holds:
  - a header with the state tile, the same lead and facts as the line (diff
    counts in colour), skills used, and search match navigation;
  - a filter field and kind chips (Commands, Edits, Reads, Thinking,
    Messages, Agents, Failed), shown only for kinds present;
  - every step as a row that opens its full output, its real diff
    (`DiffText`), its thought or its sub-agent card (Open / Stop). Warnings
    stay open. A live run follows the end while the reader stays there;
  - for settled runs, project checks (and a remote saved diff) above the
    steps, and a footer: Saved diff, the turn's estimated cost, "…" (Commit
    current changes…, Pull request, Thread usage) and Review changes. Each
    action closes the window first.

## Tools panel

- **Insets.** Every tool's content starts 14px from the panel edge: the
  toolbar row, list rows, section headings and the commit footer. Rows keep
  an 8px gutter inside a 8px scroll padding. Nothing uses negative margins to
  reach the panel edge.
- **Changes.** Section headings ("Not staged", "Staged", "New files") are
  12/16 semibold with their count and section action on the right. Line
  counts sit in a fixed right column (`+N −N`, tabular, two 24px min
  columns), so they line up down the list whatever the file name's length.
  A row's inline preview drops the diff's own file header (the row is it).
- **Commit footer.** One full-width message field with the ✦ AI message
  button inside its top-right corner; a quiet `n/72` subject hint once the
  first line passes 50 characters (amber past 72); then one row: All /
  Staged as a segmented control (only with staged files), and the commit
  button with its menu. Why Commit is disabled is said under the row.
- **Git history.** Commits not on the upstream carry a "Not pushed" chip
  (info tone, ↑ glyph); the first row carries "HEAD". The worktree row joins
  the checkout card when the thread has no worktree of its own.
- **Files** colours names (and the status letter) by Git status with the
  same `--git-*` tokens as Changes (`gitStatusToken`), read from what Changes
  last loaded; no extra Git read.
- **Diff wrap.** Tools › Changes in Diff view owns the Wrap toggle in its
  toolbar. Anywhere else (a row preview, the Work log window, a remote turn diff) a
  diff with long lines offers a quiet "Wrap long lines" button under itself
  (`DiffWrapToolbar` context). One setting for every diff.
- **Run popover.** Labels above fields; "Discovery settings" is the sliders
  button's name; an unavailable saved model is a warning row with "Choose
  model"; why Save is disabled sits in the footer beside the buttons.
- **Remote machines** use the same Changes surface as local (the Git panel
  on its Changes surface, with the host's checks, AI review and turn diff
  slotted in): commit, Stage all / Unstage all / Revert all and the AI
  message work the same. Terminal and Agents have "Rescan" in their ··· menu.
- **Reads.** With Tools closed or on a non-Git tool, Git status is reread on
  window focus (debounced 250ms) and when any turn in the project ends, and
  quietly: a read that changes nothing doesn't re-render the app. The 10s
  poll runs only while a Git tool is on screen. A remote machine on screen
  reads nothing locally.

## Naming

- **Tools** (owner decision, 2026-11-18) is the right-hand panel (⌘B) with
  Changes, Pull request, Git, Files, Terminal and Agents. Checkpoints is a
  view of Changes (its scope menu), Worktree a section of Git, quick actions
  and workflows are the Terminal's task bar, and sub-agents, context & cost
  and skills & MCP are sections of Agents. Never call it "Workspace": in the
  sidebar a workspace is a project or Chats. Labels and paths say "Tools"
  ("Show Tools", "Tools → Agents"); running prose may say "the Tools
  panel". Ids and storage keys (`studio*`, `kiwi.studioTab`,
  `toggleWorkspace`) keep their old names.
- "Tools" means only that panel. The Settings page for skills, MCP servers
  and language tools is **"Skills & MCP"** (its ids `skills` and `tools` both
  open it; "MCP & language servers" stays a search keyword). Instructions and
  memory are one page, "Instructions & memory". Automations holds
  Workflows, Quick actions and Schedules. Usage has Spending · Limits ·
  Prices tabs; `openSettings("limits")` and `"pricing"` land on a tab, and a
  link followed while Settings is open still moves it. Agent tools are named
  for what they are ("MCP servers and skills follow this thread's access
  setting"), never just "tools".
- The palette's Tools entries take their names and icons from the rail
  (`studioTabMeta.ts`), as its Settings results do from `settingsPaneIcons.ts`.
  Links into the panel use the tab's own name ("Files", "Changes").
- **Ellipsis rule.** A command label ends in "…" only when choosing it asks
  for more input before anything happens ("Commit…" asks for a message,
  "Switch or create branch…" for a name). Labels that go to a control or run
  directly match that control's own words ("Fetch", "Pull", "Push").
- A Settings pane has one icon (`settingsPaneIcons.ts`), used by the Settings
  rail and by the palette's Settings results alike.
- An empty section has one next action, inside its empty state (not repeated
  as a header button and a "choose … below" sentence).

- **Provider** = the company whose models and account it is: "OpenAI",
  "Claude" / "Anthropic", "Cursor", "OpenRouter", "LM Studio". Use it for
  pickers, usage ("OpenAI usage"), instructions layers and thread labels.
- **Runtime** = the program Mythra Code drives: "Codex CLI", "Claude Code",
  "Cursor Agent". Use it only where that program itself is meant: install,
  update, version, disconnects, its own sub-agents and saved approval rules.
  Never bare "Codex" for either.
- **Account** = "ChatGPT account" / "Sign in with ChatGPT" only where the
  sign-in literally is a ChatGPT account or plan.

## Custom themes

Owner decision (2026-11-18): people can design their own themes, usually by
asking a model in any chat or through Settings → Appearance → Custom themes →
"Design a theme with AI". A custom theme is the user's own choice, so it may go
past this document's restraint rules: glows, gradients, coloured shadows and
continuous animation are allowed **inside a custom theme**, within the effect
library's caps (`src/lib/customThemes/effects.ts`) and the customCss
sanitizer (`sanitizeCss.ts`).

What stays the same:

- The built-in themes and all app chrome follow the rules above. The
  Custom themes section in Settings is itself Pro UI: neutral selection,
  hairline rows, tokens only. Only the previews show a theme's own look.
- Readability is enforced, not suggested: every ink is checked against every
  surface it sits on (4.5:1 for text), and inks are nudged or the theme is
  refused. Effects never sit behind panels, menus, fields or code.
- Theme entrances move up to 6px, and theme effects and keyframes use the
  sanitizer's flash limits. An enabled, app-selected button may grow up to
  4% on hover or keyboard focus, easing in over 140ms. Press feedback uses
  cosmetics, such as background, border colour or inset shadow. The grow,
  effects and other theme keyframe animations respect
  `prefers-reduced-motion`, the "Theme animations" switch, the theme's own
  switch and (by default) background pausing. Saved cosmetic transitions
  keep their existing behaviour.
- `PixelWorkingMark` stays the one working mark, and status words are never
  hidden or recoloured into the accent.
- Escape hatches always work, whatever a theme does: ⌘⌥⇧T (Ctrl+Alt+Shift+T),
  the palette's "Reset to default theme", the tray's "Use default theme", and
  safe mode (a theme that breaks a launch or a view is switched off and the
  user is told why).
- Models can create, adjust, undo and apply themes. Only the user can delete
  one, in Settings, with a confirmation and a short Undo.

Where effects show (2026-11-18):

- Backdrop and texture effects take `area`: `window` (default, the original
  behaviour), `chat` (the main panel: top bar, messages, composer; never the
  left navigator or the Tools panel) or `sidebar` (the left navigator only).
  ThemeEffectsLayer puts an area's effects in a box that follows that pane;
  the contrast check composites an effect only behind the surfaces it covers.
- Particles have a `shape`: dot (default), streak (rain), flake (snow), petal
  (blossoms), plus `angle` (−30…30°) for wind. Streaks fall at rain speed and
  may number up to 160; every other shape keeps the 60 cap (40 with links).
  Still a 30fps canvas. Measured in headless Chromium at 1440×900, main-thread
  task time per second: 24 dots 12 ms, 110 streaks 23 ms, 160 lively streaks
  34 ms, 60 petals 28 ms, 60 flakes 20 ms (streaks are one stroke per colour and
  depth, at most 9 draw calls).
- On a see-through theme, or one with customCss, the composer zone is clear
  and the message list fades its own text out with a 28px mask, so no
  opaque band hides the backdrop above the composer. The landing screens
  are positioned so a `.conversation::before` decoration stays under them.
- get_theme_design_kit carries `regions`, a checked map of the app's real
  selectors, the tokens that paint each region and how to decorate it
  (`src/lib/customThemes/designKit.ts`, tested against the markup).

Settings and previews (2026-11-18):

- Settings → Appearance → Custom themes shows no tiles: one row-style button,
  "Theme library · N themes" (with the theme in use, if any), opens the Theme
  library. With no themes the empty state ("Design a theme") stands alone.
- A theme's details in the library: the live preview, name, description and
  source, then "Use this theme" and "Refine with AI", its **Colors** (the
  swatches it sets, read-only, with "Copy CSS" for its CSS variables),
  Animations, History with Undo and Restore, and Duplicate / Delete…
  Duplicate is the store's own create from the current version. Focus
  returns to the opener, or to the Theme library row when the palette opened
  it.
- Saved themes written before the redesign may style `.settings-modal`,
  `.settings-pane` and `.settings-close`; those stay as class aliases on the
  Settings surface, page and Back button. No app CSS uses them.
- Library previews are a real, miniature copy of the window (sidebar, top
  bar, a short conversation, the composer) with the theme, its effects and
  its customCss applied (`CustomThemePreview.tsx`). It is drawn at 1200×750 in
  a closed shadow root that shares the app's stylesheets
  (`replicaSheets.ts`, `replicaCss.ts`); the theme is compiled with scope
  "preview" (`[data-ct-replica]` only), so the live theme never reaches a
  preview and a preview never restyles the app. Width/height media queries
  are decided for the replica's size, not the window's.
- Previews are built only near the screen, two per frame. Only the hovered or
  focused card and the details preview move, and only while motion is
  allowed; every other preview has all animation and transition switched
  off, and its particle canvas draws one frame at card resolution. A theme
  turned off by safe mode previews without customCss and stays still.
- While the library is open, the covered app and Settings pause their own
  animations, so nothing behind its scrim is redrawn every frame. Measured in
  headless Chromium at 1440×900 (2x), main-thread task time per second with
  24 themes: idle 0.1 ms; one animated card 10–30 ms (petals 10–16, rain 17–19,
  aurora + stars + animated composer border 29–30); details plus one hovered
  card 36 ms. Before this, an idle library over Settings cost about 130 ms/s.
