# Round 3: the direction

Opus's round 2 direction, with Astra's dark colours and Astra's sidebar, simplified, given a motion
system, and built to be fast.

| Read | For |
| --- | --- |
| [ia.md](ia.md) | what changed from round 2 and why, the simplification audit, where everything lives |
| [system.md](system.md) | tokens, components, motion, performance rules, accessibility |
| [critique.md](critique.md) | three critique-and-revise loops against rules 1–16, and what is still weak |
| [tokens.css](tokens.css) | every value; the prototype's CSS uses nothing else |

## Open the prototype

Double-click `index.html`. It opens from disk in Chrome or Edge, with no build and no server, and
everything is clickable.

- **Start here:** the thread "Queue entries survive an engine restart" is waiting for an approval.
  Press **Allow once** and watch the run land.
- **Try the keys:** Ctrl+K, Ctrl+B, Ctrl+\\, Ctrl+`, F5, Ctrl+1, then J and Ctrl+Enter on the Desk.
- **Change the look:** Settings (Ctrl+,) › Appearance. Your choices are kept in this browser.

## Shots

`shots/` holds every screen in light and dark, 1440 × 900 unless the name says otherwise.

| Shot | What it shows |
| --- | --- |
| `a-new-thread` | New thread |
| `b-thread` | A running thread: sub-agents, the strip, an approval |
| `b-thread-1280`, `b-thread-1920` | The same at 1280 × 800 and 1920 × 1080 |
| `c-run` | Run output in the panel |
| `d-terminal` | Two terminals in the panel |
| `e-subagent` | A sub-agent open in the panel, asking there |
| `f-desk` | The Desk |
| `g-receipt` | A Receipt with three attempts: one stale, one still running |
| `h-project-instructions`, `h-project-agents` | The project page |
| `i-setup` | Add project, step 3 |
| `j-settings-appearance` | Settings › Appearance |
| `k-usage` | Usage |
| `l-palette` | The Ctrl+K palette |
| `m-empty`, `m-loading`, `m-error` | Empty (no projects), loading, engine away |
| `n-landed` | The run landed: checks passed, ready to review |
| `o-strip-sheet` | The strip's Agents sheet |
| `p-narrow` | 1024 × 700: the sidebar steps aside |

## Motion

`motion/` has one WebM per clip, recorded in real time at 50 fps, and a PNG contact sheet of the frames
that matter. Each sheet shows frames with their times after the input.

| Clip | What moves |
| --- | --- |
| `01-sidebar` | Sidebar closes and opens, then a project folds and unfolds |
| `02-panel` | Run output opens, switches to the terminal, then to a sub-agent, and closes |
| `03-settings` | Settings opens, changes section, accent and mode, and closes with Esc |
| `04-approval` | An approval arrives, then is answered |
| `05-landing` | After Allow: agents finish, a queued message is sent, checks go green, the run lands |
| `06-new-thread` | New thread: the mark assembles, a message is typed and sent |
| `07-palette-and-menus` | Ctrl+K, search, Esc, the Run menu, the model menu |
| `08-desk` | A Desk request answered in place; the list closes the gap |
| `09-project` | The project page opens, a layer is picked, Agents, back |

## URLs and flags

Every screen is a URL, so every shot can be reproduced:
`index.html#/<route>?<flag>=<value>&…`.

**Routes:**

- `thread/<id>`: one of `queue`, `docs`, `tray`, `briefing`, `renames`, `bench`, `digest`, `pricing`,
  `flash`. `thread/dedupe` opens its Receipt.
- `new`, `desk`, `receipt`, `usage`.

**Flags:**

| Flag | Values | Does |
| --- | --- | --- |
| `panel` | `run`, `term`, `agent:tests`, `agent:audit` | opens the panel on that |
| `terms` | `2` | two terminal tabs |
| `layer` | `settings`, `project`, `setup` | opens a layer |
| `sec` | a section id (`appearance`, `agents`, …) | the layer's section |
| `step` | `0`–`4` | the setup step |
| `sel` | `global`, `project`, `core` | the instruction layer shown in the editor |
| `pop` | `run-menu`, `model`, `access`, `checkout`, `strip-done`, `strip-agents`, `strip-follow`, … | opens a menu or sheet |
| `palette`, `pq` | `1`, a query | opens Ctrl+K with that query |
| `phase` | `pre`, `asking`, `allowed`, `done`, `checks`, `landed` | where the demo thread is |
| `demo` | `arrive`, `land` (with `wait=<ms>`) | plays the approval arriving, or the landing |
| `run` | `idle`, `starting`, `running`, `exited` | the Run control's state |
| `states` | `empty`, `loading`, `error` | empty, loading and engine-away states |
| `log`, `details` | `1` | opens the work log, or the request's Details |
| `desksel`, `rsel` | a number; `A`, `B`, `C` | the Desk selection; the chosen attempt |
| `sidebar` | `0` | starts with the sidebar closed |
| `os` | `mac` | macOS window chrome |
| `mode`, `theme`, `accent`, `density`, `text`, `font`, `code`, `motion` | as in Settings › Appearance | overrides appearance for this load |
| `still` | `1` | no motion at all (for screenshots) |
| `slow` | a number | slows the demo's timers and clock (for recording) |

## Files

| File | Holds |
| --- | --- |
| `index.html` | the page: loads the CSS and scripts, resolves appearance before the first paint |
| `tokens.css` | every token |
| `base.css`, `shell.css`, `thread.css`, `pages.css`, `motion.css` | styles by area |
| `core.js` | keyed DOM morph, enter and exit motion, FLIP with ride/room/gap, popover placement, tooltips |
| `icons.js`, `data.js` | the icon set; the made-up projects, threads and agents |
| `views-shell.js`, `views-thread.js`, `views-pages.js`, `views-config.js` | the screens, as HTML strings |
| `app.js` | state, render loop, actions, keyboard, the scripted demo |
| `tools/capture.mjs` | writes every shot: `node docs/design/round3/tools/capture.mjs [names…] [--out dir]` |
| `tools/motion.mjs` | records the clips: `node docs/design/round3/tools/motion.mjs [01 04 …] [--out dir]` |

The tools use `playwright-core` from the screenshot tool in `~/.claude/tools/screenshot`, this PC's
Chrome, and the ffmpeg that Playwright installs. They are for regenerating the shots and clips, and
are not part of the app.

The prototype is a design artefact, not the app's code. Nothing in `apps/` or `packages/` imports it.
