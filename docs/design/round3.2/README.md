# Round 3.2: real logos, visuals in the chat, Inbox, the new settings

A focused revision of [round 3.1](../round3.1/README.md), whose direction Morgan approved
([decision 0008](../../decisions/0008-ui-approved-scope-trims.md)). It covers rules 22 to 26 and
decisions [0007](../../decisions/0007-visuals-titles-and-closing.md) and 0008. Everything this README
doesn't mention is round 3.1's, unchanged. What changed:

- **Real logos.** The Claude Spark and the Codex mark appear wherever a model or provider shows:
  the model picker, Agents panel rows, a sub-agent's title, Usage, Settings and the title-model picker.
  They are the only two providers, so they are the only two logos.
- **Visuals in the chat.** An agent shows its work as a chart, an HTML page, a screenshot or a
  generated image. Each one sits in a frame at conversation width, with a title, a kind and a caption.
  One click grows it to full size, and Esc shrinks it back into its frame. Charts and pages have
  Source; images have Copy and Save. Each has a loading state and a blocked state.
- **Desk is now Inbox**, with a subtitle that says what lands there and an empty state that says what
  will. [ia.md §2](ia.md#2-inbox-not-desk) explains the name.
- **Settings.** General now holds "When I close the window" and Thread titles. A new Sub-agents section
  holds the guidance box. Closing the window with agents at work asks once: "12 agents are working.
  Stop them and quit?"
- **No machine grouping.** The sidebar and the Agents panel group by project only.
- **Four weak spots from 3.1 fixed:**
  - Done when now has one place to act;
  - Back and Alt+← go to the same place;
  - the Agents panel has arrow keys;
  - the drawer opens lower on short windows.
- **Clips play on a phone.** Every clip is an animated GIF as well as a WebM.

| Read | For |
| --- | --- |
| [ia.md](ia.md) | what changed and why: visuals, Inbox, where the settings sit, one kind of Back, one level of sub-agents |
| [critique.md](critique.md) | two critique loops judged from the full-size shots, rules 22–26, and what is still weak |
| [../round3.1/system.md](../round3.1/system.md) | tokens, components, motion; the additions are listed under "System additions" below |

## Open the prototype

Double-click `index.html`. It opens from disk in Chrome or Edge, with no build and no server.

- **Visuals:** the thread "Lighter pricing page with a new hero" (mythra-web, at the top) is Codex
  explaining its work with a chart, a page, a screenshot, a generated image and one blocked page.
  Click any of them; ← and → step through them, and Esc closes.
- **Settings:** Ctrl+, opens General. Try the window's own close button (top right) to see the
  quit question.
- **Agents panel keys:** Tab into the panel, then ↑ ↓ Home End and Enter.

## Shots

`shots/` holds every screen this revision added or changed, in light and dark (`-light`, `-dark`),
at 1280 × 800 and, where the layout differs, 1920 × 1080.

| Shot | What it shows |
| --- | --- |
| `a-visuals-1280`, `-1920` | Codex explains its work: a dumbbell chart of JavaScript per route, then an HTML explainer |
| `b-visuals-images-1280`, `-1920` | The screenshot it took of the new page, and the hero image it generated |
| `c-visual-blocked-1280`, `-1920` | A page that tried to load Chart.js from a CDN: blocked, with View source and a one-click fix |
| `d-visual-loading-1280` | A page still rendering: the frame keeps its size, with a skeleton and "Rendering the page…" |
| `e-full-chart-1280`, `-1920` | The chart at full size, with hover tips, the caption, where it came from, and "1 of 5" |
| `f-full-source-1280`, `-1920` | The page's source, highlighted, with Copy source |
| `g-full-html-1920` | The HTML page at full size, scaled up rather than reflowed |
| `h-full-screenshot-1280`, `-1920` | The screenshot at full size, with Copy, Save and its file path |
| `i-full-image-1280` | The generated image at full size, with the prompt as its caption |
| `j-inbox-1280`, `-1920` | Inbox: Needs you, Failed checks, Ready to review |
| `k-inbox-empty-1280` | Inbox with nothing waiting: what will land here, and what is running |
| `l-settings-general-1280`, `-1920` | Settings › General: When I close the window, Thread titles, Notifications |
| `m-title-model-1280` | The "Written by" picker: same provider as the thread (default), or a fixed model, with logos |
| `n-settings-subagents-1280` | Settings › Sub-agents, empty as it ships, with the example placeholder |
| `n-settings-subagents-1920` | The same with guidance written in |
| `o-quit-dialog-1280`, `-1920` | Closing the window with agents at work: "12 agents are working. Stop them and quit?" |
| `p-settings-providers-1280` | Providers and API keys with their logos |
| `q-agents-logos-1280` | The Agents panel with each agent's logo, and the model picker open |
| `q-agents-logos-1920` | The same at 1920, picker closed |
| `r-subagent-1280`, `-1920` | A Codex sub-agent's thread: the logo leads its title |
| `s-usage-1280` | Usage: plans and models with their logos |
| `t-asking-1280` | The thread's own agent asks you (the request card carries the Claude logo) |
| `u-done-when-1280` | Done when, with its actions on the lines themselves (Re-run, Sign off, +) |
| `v-details-1280` | About this thread: Done when is now a summary with Show |
| `w-drawer-800-1280` | The Run drawer at its new default height on an 800 px window |
| `x-agents-keys-1280` | Arrow keys in the Agents panel: the focused row |

## Motion

`motion/` has, for each clip, a WebM at real speed and 50 fps and an animated GIF that plays on a phone
(960 px wide, about 17 fps, all under 2 MB). It also has PNG contact sheets of the frames that matter.

| Clip | What moves |
| --- | --- |
| `01-visuals` | The chart grows out of its frame, Source and back, → to the page and the screenshot, Esc shrinks the screenshot back into its own frame |
| `02-settings-and-quit` | Settings opens over the thread, the close choice switches and back, Sub-agents, Esc; then the window's close button asks "Stop them and quit?", and Cancel |
| `03-agents-logos` | The Agents panel opens with its logos, ↓ ↓ ↓ ↓ End Home move through it, then the model picker |
| `04-subagent-and-back` | A row opens a sub-agent, the Back button returns; another row, and Alt+← returns to the same place |

## URLs and flags

Round 3.1's routes and flags all still work ([its README](../round3.1/README.md#urls-and-flags)). New
or changed:

| Route or flag | Values | Does |
| --- | --- | --- |
| `thread/hero` | | the visuals thread (mythra-web) |
| `inbox` | | the Inbox (was `desk`; `desk` still works) |
| `scroll` | a visual id: `js`, `flow`, `shot`, `art`, `lh` | scrolls that visual to the top of the conversation |
| `lb` | a visual id | opens it full size |
| `lbtab` | `preview`, `source` | which tab the full-size view shows |
| `vis` | `loading` | the HTML page is still rendering |
| `sec` | adds `general`, `subagents` | Settings opens on General when no section is given |
| `pop` | adds `title-model` | the thread-titles model picker |
| `titles`, `tmodel` | `0`; `auto`, `haiku`, `sonnet`, `mini`, `gpt` | thread titles off; who writes them |
| `close` | `quit`, `tray` | When I close the window |
| `dialog` | `quit` | the "Stop them and quit?" dialog |
| `guide` | `filled` | example sub-agent guidance (it ships empty) |
| `inbox` | `clear` | an empty Inbox |
| `pins` | `1` | shows Done when's line actions without hovering |
| `agfocus` | an agent id | focuses that row in the Agents panel |
| `demo` | adds `toast` | the "Saved to Downloads" toast |

## Provider logos

Both marks are the official files, kept untouched in `brand/`. `logos.js` copies their paths verbatim.

| Logo | Source | How it's used |
| --- | --- | --- |
| Claude Spark, Clay | Anthropic's press kit, <https://www.anthropic.com/press-kit> (its zip): `Claude logos/3 Claude Spark/SVG/Claude Spark - Clay.svg` → `brand/claude-spark-clay.svg` | Always in Clay, `#D97757` (`--logo-claude`), as the kit ships it; it reads on light and dark. Never recoloured, stretched or given effects. |
| Codex | OpenAI's brand page, <https://openai.com/brand/>, the Codex logos zip: the black Codex lockup → `brand/codex-lockup-black.svg`. The mark is the lockup's symbol, its first path, used without the wordmark. | One colour, the text ink: black on light as the kit ships it, white on dark. Never in a brand colour of ours. |

The OpenAI Blossom and the Anthropic symbol are not used: decision 0008 keeps the UI to the two
providers, and the API-key rows say "Claude API key" and "Codex API key". The UI picks a logo from the
provider the engine reports, never from a model's name. Logos appear only next to a model or provider
name, so they are `aria-hidden`.

## Stand-in assets

`assets/` holds the two images the visuals thread shows. They were drawn for this prototype, and neither
is a real screenshot or a real model's output:

- `hero-dawn.webp` stands in for the generated image;
- `pricing-after.webp` is a made-up Mythra pricing page, standing in for the screenshot.

## System additions

All of these are in `tokens.css` and `visuals.css`. Only transform and opacity animate, as before.

- **Tokens:**
  - `--logo-claude`;
  - `--viz-before` and `--viz-after`: one hue in two steps, per mode, for before/after charts;
  - `--viz-link`;
  - `--lb-bg` (the full-size view's backdrop: the app background, opaque);
  - `--z-lightbox`;
  - `--drawer-h` is now `clamp(176px, 45vh − 140px, 360px)`.
- **Components:**
  - the visual frame (`.vis`), with its loading and blocked states;
  - the full-size view (`.lb`), with a Preview/Source switch, a pager and a caption footer;
  - the alert dialog (`.dlg-box`);
  - the radio card (`.choice`);
  - the toast;
  - the model select with its logo;
  - the guidance textarea.
- **Motion:**
  - `lb`: the stage grows out of the inline frame (translate and scale from the frame's rectangle) and
    shrinks back into it. The inline frame hides while it is open, so the visual is never in two places.
  - `lb-swap`: a short cross-fade when stepping or switching tabs.
  - `dialog`: settles in from 96% scale with a fade.
  - `toast`: rises 12 px from the bottom edge.
- **Agent pages:**
  - run in `<iframe sandbox="allow-scripts">` with a strict CSP (`default-src 'none'`, no network);
  - get the theme as `--m-*` CSS variables, so a page Codex writes matches light and dark;
  - a page that reaches for the network shows the blocked state, never a broken frame.

## Files

Round 3.1's files, plus:

| File | Holds |
| --- | --- |
| `logos.js` | `MI.logo(name, size)`: the two provider marks as inline SVG |
| `brand/` | the official logo files, untouched |
| `assets/` | the stand-in screenshot and generated image |
| `data-visuals.js` | the visuals thread: its five visuals, the chart spec and the two pages |
| `views-visuals.js` | the visual frame, the chart renderer, the sandboxed frame, the full-size view |
| `visuals.css` | visuals, full-size view, dialog, toast, and the new settings controls |
| `tools/capture.mjs` | writes every shot: `node docs/design/round3.2/tools/capture.mjs [names…] [--out dir]` |
| `tools/motion.mjs` | records the clips: `node docs/design/round3.2/tools/motion.mjs [01 04 …] [--out dir] --gifenc <path>` |

**Tools:**

- The tools use `playwright-core` from the screenshot tool in `~/.claude/tools/screenshot` and this PC's
  Chrome.
- WebMs use the ffmpeg Playwright installs.
- GIFs use [gifenc](https://www.npmjs.com/package/gifenc), because that ffmpeg has no GIF encoder.
  Install it anywhere (`npm i gifenc` in a scratch folder) and pass `--gifenc <folder>/node_modules/gifenc/dist/gifenc.esm.js`
  (or set `GIFENC`). Without it the tool writes WebMs and contact sheets only.

The prototype is a design artefact, not the app's code. Nothing in `apps/` or `packages/` imports it.
