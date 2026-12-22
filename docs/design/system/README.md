# Mythra Code design system

The approved round 3.1 direction ([`../round3.1/`](../round3.1/README.md), decision
[0008](../../decisions/0008-ui-approved-scope-trims.md)), written down so several agents can build the
real UI at once without drifting. Read [`../feedback.md`](../feedback.md) first: its rules override
everything here.

| Read | For |
| --- | --- |
| [rules.md](rules.md) | Morgan's 26 rules as a do/don't checklist. Check your screen against it before you hand back |
| [tokens.md](tokens.md) | colour (light and dark), type, spacing, sizes, radii, shadows, layers, the Appearance hooks |
| [motion.md](motion.md) | durations, easings, how every surface opens and closes, reduced motion, the 60 fps budget |
| [layout.md](layout.md) | the app frame, column widths, the drawer, the Agents panel, breakpoints, the narrow window |
| [primitives.md](primitives.md) | buttons, menus, pickers, rows, glyphs, inputs, dialogs, toasts, code, tabs, the drawer: states and keys |
| [screens.md](screens.md) | screen-by-screen notes: new thread to About this thread |
| [keyboard.md](keyboard.md) | every shortcut in one table |

**Where the truth is.** Values live in code: [`apps/web/src/styles/tokens.css`](../../../apps/web/src/styles/tokens.css).
These docs explain and measure them. Behaviour is the prototype's
([`../round3.1/`](../round3.1/README.md): open `index.html` from disk); where the prototype and these
docs disagree, these docs win, and the difference is called out. Never open or copy the 1.x UI.

**Words.** The list of things waiting on you is the **Inbox** (decision 0008; internal names such as
`DeskEntry` and `desk.*` stay). The sidebar has no machine grouping. Sub-agents are one level deep.

## Who uses what

| Plan item | Start from |
| --- | --- |
| M2.7 app frame | layout.md, motion.md (sidebar, panel, drawer, layers), primitives.md (toolbar controls, tooltips, menus), screens.md › New thread. Also delete `apps/web/src/style.css` (the M1.8 placeholder) |
| M2.8 timeline | screens.md › Running thread, Condensed run, Sub-agent view; primitives.md › Code blocks, State glyphs; motion.md › arrivals and ride/room/gap |
| M2.9 composer | screens.md › Composer and its pickers; primitives.md › Pickers, Inputs |
| M3 UI items | screens.md for the screen; primitives.md for its parts; tokens.md › Appearance for M3.20 |

## How styles are written

- **Tokens are CSS custom properties** in `apps/web/src/styles/tokens.css`, loaded once by
  `src/styles/index.css` from `main.tsx`. Appearance settings are attributes on `<html>`
  (`src/theme/appearance.ts`), so a theme change is one style recalculation and nothing re-renders.
- **A component's styles are a CSS module next to it** (`Toolbar.tsx` + `Toolbar.module.css`), using
  `var(--token)` only. No hex, no rgb, no pixel value a token already names. The prototype's CSS ports
  to a module almost line for line, because it uses the same token names.
- **Tailwind utilities are allowed for layout glue** (flex, grid, gap, padding, overflow, truncation).
  Its theme is replaced by the tokens (`src/styles/tailwind-theme.css`), so every value a utility can
  produce is a token: `bg-panel`, `text-fg-3`, `border-line-1`, `text-ui`, `rounded-md`, `p-3` (12 px),
  `w1280:` (min-width 1280). Any other token: `max-w-(--measure)`. There is no default palette to reach
  for. Shadows, motion and z-index have no utilities: they belong to primitives. Never use `dark:`;
  tokens switch by themselves.
- **TypeScript** that needs a value (Web Animations, a chart canvas) reads it from the CSS through
  `src/theme/tokens.ts` (`timing("dur-4", "ease-glide")`, `readToken("accent")`), so nothing is
  restated. Durations read there already honour reduced motion.
- **To flip a subtree to the other mode** (the Appearance preview), set `data-scope="light"` or
  `"dark"` on it. Don't set `color-scheme` in a component: the production build polyfills
  `light-dark()` from `color-scheme` declarations in the global stylesheet only.

**Why this and not a component library or CSS-in-JS.** Feedback rule 16 makes speed a requirement:
CSS modules and custom properties cost nothing at runtime, need no dependency beyond Vite, and an
appearance change is one attribute write. Scoped class names let parallel builders work without
collisions. The prototype was written this way, so its craft (states, pseudo-elements, `linear()`
springs, container queries) carries over intact; long utility strings would hide it. Tailwind stays
because the plan names it and the M1.8 code uses it, but only as glue, on the tokens. Radix primitives
(also in the plan) are fine for behaviour (focus traps, menus, roving focus) as long as they're
unstyled and the look comes from our modules.

**Fonts.** Every font the app offers ships inside it (`src/fonts/`, about 2 MB, all under the SIL Open Font
License), so Mythra looks the same on every computer and never depends on what's installed. Nothing loads
from a CDN. Segoe UI, SF Pro and Consolas aren't offered: their licences forbid bundling. The list is
`src/theme/fonts.ts`; sources, versions and how to add one are in
[`THIRD_PARTY_FONTS.md`](../../../apps/web/src/fonts/THIRD_PARTY_FONTS.md). A document that can't load the
app's files (a visual's sandboxed frame) gets them as `data:` URLs from `embeddedFontFaces()` in
`src/theme/fontFaces.ts`.

## Waiting on round 3.2

A design agent is running round 3.2 now. It will fill these in, here and in the files that link to
this section:

- [ ] **Provider logos** (feedback rule 22, decision 0007): the real Claude and Codex marks, sizes,
  light and dark, where they appear (model chip, model menu, Agents panel rows, About this agent).
  Until then: a 14 px placeholder tile in `--text-3`, chosen from provider metadata, never a name check.
- [ ] **Visuals in the chat** (rule 23, M3.21): charts, diagrams, HTML pages and images as timeline items,
  the full-size view, view source. See screens.md › Visuals.
- [ ] **Settings screens** (rule 25, M3.22–M3.24): General (closing the window, generated titles),
  Appearance, Providers, Agent Relay, Keyboard, sub-agent guidance. See screens.md › Settings.
- [ ] **Inbox** as the final name and its sidebar row (rule 24). This system already uses "Inbox".
- [ ] **No machine grouping** in the sidebar (decision 0008 §5). layout.md already drops it.
