# Layout

## The app frame

```
┌ sidebar 256 ───────┬ toolbar 44 ─────────────────────────────────────────────────┬──────────────────────┐
│ ◆ Mythra Code    ⌕ │ ◧  project / Thread title ⌄   ⎇ branch ⌄  [● Running 4:13 ■ ⌄]  >_  ⋯  │  ⧉ Agents 10  ─ ▢ ✕ │
│ ✎ New thread       ├─────────────────────────────────────────────────────────────┼──────────────────────┤
│ ▤ Inbox          2 │                 conversation column, 720 of text, centred    │ Agents panel         │
│ ⊕ Add project      │                                                              │ 21% wide, 280–336    │
│                    │                                                              │ (only when shown)    │
│ ◆ mythra-code  + ⚙ │                                                              │                      │
│ ◌ Queue entries… 4m│                   queue row · composer                       │                      │
│ ◷ Update the q… 6m ├──────────────────────────────────────────────────────────────┤                      │
│                    │ drawer, only when asked: ● Run pnpm dev │ >_ Terminal │ + ⌄   │                      │
│ ◔ Usage   62% left │ output…                                                      │                      │
│ ⚙ Settings         │                                                              │                      │
└────────────────────┴──────────────────────────────────────────────────────────────┴──────────────────────┘
```

- **Sidebar** (`--sidebar-w` 256, resizable 220–360, `--bg-app`): brand row (◆ Mythra Code, ⌕ opens
  Ctrl+K), New thread, Inbox, Add project, then **project › thread** (no machine grouping), then
  **Chats** (M3.27: its label with a **+** for New chat, then the chats as thread rows; empty, one
  `--text-3` line, "For questions that don't need a project"), Usage (with a plan limit at its end, screens.md) and
  Settings at the foot. A sub-agent you are viewing nests under its thread (the only nested row). While a
  project's plan is on screen, a **Plan** row stands above its threads (M5.2), so the sidebar says where you are. **Edit**
  (M3.30, quiet `--fs-meta` text at the end of the Projects label) swaps the nav for **Select all** ·
  **Cancel** and the foot for a count over a full-width **Remove N** key button until it's done or Esc;
  every row becomes a checkbox in front of its glyph, and the Chats label selects all chats.
  Exactly one row is current: the page's, or the covering layer's (Settings, Add project, the project whose settings
  are open). The list's rows fade over 16 px at its bottom edge, and at its top once scrolled. A folded project stands for the thread on screen inside it.
  A setting puts what waits for the user on top of the list ([screens.md](screens.md#the-sidebar-as-your-inbox)).
- **Toolbar** (`--toolbar-h` 44): spans the conversation *and* the Agents panel, so showing the panel
  moves no button. In order: sidebar toggle · crumb (project / **title ⌄**) · checkout chip · Run
  control · terminal · ⋯ · hairline · **Agents** with its count. Its right end leaves `--caption-zone`
  (138) free for the caption buttons. The toolbar is the window's drag region; controls in it aren't.
  Nothing sits between it and the conversation (rule 18).
- **Conversation**: `--bg-content`. Its column is `--measure` (720) of text plus 24 px gutters, centred
  in whatever width the main area has; it never gets narrower than `--conv-min` (520). It scrolls under
  the toolbar with a 16 px top fade; the composer sits at the bottom with a 24 px fade above it.
- **Drawer** (Run and Terminal, `--drawer-h`: 32% of the window's height, 200–360; resizable from 160 px
  to 70% of the main area; `--bg-panel`): under the conversation, exactly as wide as it (not under the
  sidebar or the panel). It takes height, never width; the composer rides up with it.
- **Agents panel** (`--agents-w`: 21% of the window, 280–336; resizable 260–420; `--bg-panel`, hairline on
  its left): docked on the right, full height under the toolbar. It is the one right-side panel.
- **Layers** (Settings, a project, Add project) cover the main area, the panel included, never the
  sidebar. Header: ← Back (Esc), title, actions; a 200 px section list (`--nav-w`); content at most
  `--form-max` (720).
- **Pages** (Inbox, Usage) are centred at `--page-max` (960); a Receipt at `--receipt-max` (1080); a
  project's Plan at `--board-max` (1240).

## Sizes at the reference windows

| | 1024 × 700 | 1280 × 800 | 1920 × 1080 |
| --- | --- | --- | --- |
| Sidebar | steps aside while Agents is open | 256 | 256 |
| Agents panel | 280 | 280 | 336 |
| Main area, Agents open | 744 | 744 | 1328 |
| Main area, Agents hidden | 768 | 1024 | 1664 |
| Conversation column | 724 | 724 | 768 |
| Drawer, default height | 224 | 256 | 346 |
| New-thread mark | 88 | 120 | 152 |

Morgan judges at 1280 × 800 and 1920 × 1080; 1024 × 700 is the narrow reference (shot `n-narrow-1024`).

## Breakpoints

The frame isn't driven by fixed breakpoints but by one rule: **the conversation keeps 520 px.**

1. If sidebar + 520 + Agents (when open) is wider than the window, the **sidebar steps aside**
   (closed, not destroyed). Its toggle brings it back as a **peek** over the content (`--z-sidebar-peek`,
   `--shadow-3`), closed by an outside click or Esc. At 1024 with Agents open this is what happens.
2. If 520 + Agents is wider than the window (**below 800 px**), the **Agents panel lies over** the
   conversation with `--shadow-3` instead of pushing it, and clicking a row closes it so the agent's
   thread is in view.
3. While a layer (Settings, a project) is open the sidebar steps aside for it too, below sidebar +
   `--layer-min` (560): with the sidebar at 256, under 816 px. The same toggle, in the layer's header, peeks it.
4. The drawer never takes width.

**Docked is a choice, a peek is for the moment.** Showing or hiding the sidebar where it has room is
remembered, for every window it fits in. A peek never changes that choice, and it ends when the sidebar
gets room, so narrowing a window always leaves the sidebar closed, whether or not it was peeked before.

Compute these from the live widths (sidebar and panel are resizable), not from media queries. The
fixed breakpoints (`w800`, `w1024`, `w1280`, `w1920`) are for things inside a surface:

| Width of… | At or below | Change |
| --- | --- | --- |
| toolbar | 1100 px, sidebar open | the crumb's project name and slash give way (the sidebar shows the project); the checkout label shortens to 140 px. The branch keeps its words |
| request card content | 560 px | the command's folder moves under the command |
| Plan page | 840 px | With agents and Done share the second column |
| Plan page | 560 px | one column, scrolled as one |
| window height | 760 px | the new-thread mark is 88 px |
| window | 1700 × 1000 and up | the new-thread mark is 152 px |

Use container queries (`@container`) for the first four: they depend on the surface, not the window.

## Resizing

Every edge is draggable: sidebar 220–360, Agents 260–420, drawer 160 to 70%. The grab area is 9 px
centred on the edge; after 120 ms of hover a 1 px `--focus` line shows where it is. While dragging,
nothing animates. Widths and the drawer's height are remembered globally; whether the drawer is open, and
on which tab, is remembered per thread; whether Agents is open is remembered globally, across restarts.
The Agents panel starts hidden on first run (its button's count says when agents are at work).

## Platform

- **Windows** (Alpha 1): the app draws the caption buttons in `--caption-zone` (46 px each, red close
  hover). Every header leaves that zone free.
- **macOS**: traffic lights sit in the sidebar's brand row, which is inset 84 px (`--lights-zone`). With the
  sidebar hidden, whatever header is at the top left leaves that zone free: the toolbar, a project's layers,
  Settings, the full-size viewer. In full screen macOS takes the lights away, and the zone with them. Everything
  else is the same. Use path APIs and keep platform differences behind one small module.
- Keycaps and shortcuts show Ctrl on Windows, ⌘ on macOS.
