# Round 3.1: sub-agents without approvals, nothing above the chat, no mystery panel

A focused revision of [round 3](../round3/README.md) after Morgan's rules 17 to 21 and decision 0006.
The sidebar, colours, type, composer, Desk, Receipt, project page, Settings, Appearance and motion
system are round 3's. What changed:

- **Sub-agents never ask you.** Their thread's agent answers them. The thread keeps a calm record of the
  agents it started and of the requests its agent answered for them.
- **The strip above the chat is gone.** Done when and the follow-up sit under the message that set
  them; their details and actions are one click away, on the thread's title.
- **A sub-agent opens in the main window**, with **← Back to <thread>** always in view (Esc, Alt+←).
- **Agents** is the one panel on the right: every sub-agent at work, grouped by thread, open or hidden
  as you left it, with a live count on its button.
- **Run and Terminal** are a drawer under the conversation, only when you ask.

| Read | For |
| --- | --- |
| [ia.md](ia.md) | what was removed or moved and why, the Agents panel, the drawer-or-right-panel decision, one home per element |
| [system.md](system.md) | tokens, components, motion, performance rules, accessibility |
| [critique.md](critique.md) | three critique-and-revise loops against rules 1–21, and what is still weak |
| [tokens.css](tokens.css) | every value; the prototype's CSS uses nothing else |

## Open the prototype

Double-click `index.html`. It opens from disk in Chrome or Edge, with no build and no server, and
everything is clickable.

- **Start here:** the thread "Queue entries survive an engine restart" has twelve agents. Click one in
  the Agents panel, look around, then press Esc to come back.
- **Try the keys:** Ctrl+Shift+A (Agents), Ctrl+J (Run and Terminal), Ctrl+`, F5, Alt+←, Ctrl+K.
- **Watch it finish:** open `index.html#/thread/queue?phase=asking`, press **Allow once**, and watch
  the agents finish and fold away.

## Shots

`shots/` holds the screens this revision changed, in light and dark, at the two sizes Morgan judges at:
1280 × 800 and 1920 × 1080. The screens it didn't change are in [`../round3/shots/`](../round3/shots/).

| Shot | What it shows |
| --- | --- |
| `a-thread-agents-1280`, `-1920` | A running thread with twelve agents, the Agents panel open |
| `b-agents-hidden-1280`, `-1920` | The same with Agents hidden: the button's live count |
| `c-subagent-1280`, `-1920` | A sub-agent's thread in the main window, with the back button |
| `d-run-1280`, `-1920` | Run output in the drawer |
| `e-terminal-1280`, `-1920` | Two terminals in the drawer |
| `f-record-1280` | The agents record unfolded: every agent, and the requests Opus answered |
| `g-details-1280` | About this thread, from the title |
| `h-finished-1920` | Every agent done: the panel's finished agents unfolded |
| `i-asking-1280` | The thread's own agent asks you; its agents never do |
| `j-desk-1280` | The Desk: only what a thread's own agent asks |
| `k-new-thread-1920` | New thread |
| `l-landed-1280` | The run landed |
| `m-empty-1280` | No projects yet: the Agents panel's empty state |
| `n-narrow-1024` | 1024 × 700: the sidebar steps aside for Agents |
| `x-run-terminal-drawer-vs-right-1280` | The drawer against a right panel, side by side (ia.md §8) |

## Motion

`motion/` has one WebM per clip at real speed and 50 fps (recorded with the page slowed down, then
resampled; `tools/motion.mjs` explains how), and PNG contact sheets of the frames that matter.

| Clip | What moves |
| --- | --- |
| `01-agents-panel` | Agents opens from its button and hides with Ctrl+Shift+A; the conversation re-centres with it |
| `02-agent-and-back` | A row in the panel opens its agent, Back returns to the thread; a row in the record opens another, Esc returns |
| `03-run-and-terminal` | The Run control opens its output in the drawer, the terminal tab, Ctrl+J hides it |
| `04-agents-finish` | Allow once: the agents finish and fold away in the panel |

## URLs and flags

Every screen is a URL, so every shot can be reproduced:
`index.html#/<route>?<flag>=<value>&…`.

**Routes:**

- `thread/<id>`: one of `queue`, `docs`, `tray`, `briefing`, `renames`, `bench`, `digest`, `pricing`,
  `flash`. `thread/dedupe` opens its Receipt.
- `agent/<id>`: a sub-agent. Of `queue`: `tests`, `migrate`, `order`, `crash`, `stale`, `load`,
  `notes`, `audit`, `relay`, `plans`, `shutdown`, `tray`. Of `briefing`: `turns`, `rules`, `sizes`.
  Of `pricing`: `rivals`.
- `new`, `desk`, `receipt`, `usage`.

**Flags:**

| Flag | Values | Does |
| --- | --- | --- |
| `agents` | `1`, `0` | shows or hides the Agents panel (otherwise as you left it) |
| `drawer` | `run`, `term` | opens Run or a terminal in the drawer |
| `terms` | `2` | two terminal tabs |
| `rec` | `1` | unfolds the agents record in the thread |
| `fin` | a thread id | unfolds that group's finished agents in the panel |
| `layer` | `settings`, `project`, `setup` | opens a layer |
| `sec` | a section id (`appearance`, `agents`, …) | the layer's section |
| `step` | `0`–`4` | the setup step |
| `sel` | `global`, `project`, `core` | the instruction layer shown in the editor |
| `pop` | `details`, `run-menu`, `model`, `access`, `checkout`, `thread-menu`, `agent-menu`, … | opens a menu or sheet |
| `palette`, `pq` | `1`, a query | opens Ctrl+K with that query |
| `phase` | `running`, `asking`, `allowed`, `done`, `checks`, `landed` | where the demo thread is |
| `demo` | `arrive`, `land` (with `wait=<ms>`) | plays the request arriving, or the landing |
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
| `views-shell.js`, `views-thread.js`, `views-agents.js`, `views-pages.js`, `views-config.js` | the screens, as HTML strings |
| `app.js` | state, render loop, actions, keyboard, the scripted demo |
| `tools/capture.mjs` | writes every shot: `node docs/design/round3.1/tools/capture.mjs [names…] [--out dir]` |
| `tools/motion.mjs` | records the clips: `node docs/design/round3.1/tools/motion.mjs [01 04 …] [--out dir]` |

The tools use `playwright-core` from the screenshot tool in `~/.claude/tools/screenshot`, this PC's
Chrome, and the ffmpeg that Playwright installs. They are for regenerating the shots and clips, and
are not part of the app.

The prototype is a design artefact, not the app's code. Nothing in `apps/` or `packages/` imports it.
