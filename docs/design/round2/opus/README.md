# Mythra Code 2.0, round 2: Opus

| File | What it is |
| --- | --- |
| [ia.md](ia.md) | Information architecture: where every element lives and why, with ASCII wireframes |
| [tokens.css](tokens.css) | The design tokens. Every colour, size, radius and duration on every screen comes from here |
| [system.md](system.md) | How the tokens are used: type, colour roles, glyphs, components, motion, appearance |
| [index.html](index.html) | The clickable prototype. Open it straight from disk; there is no build step |
| [critique.md](critique.md) | Three critique rounds and a final pass against `docs/design/feedback.md`, and the remaining weaknesses |
| [shots/](shots/) | Every screen in light and dark at 1440 × 900; the running thread also at 1280 × 800 and 1920 × 1080 |

## Screens

Open `index.html`, then use the sidebar, `Ctrl+K`, or go straight to a route by adding it to the URL.

| Screen | Route | Shots |
| --- | --- | --- |
| (a) New thread | `#/new` | `a-new-thread-*` |
| (b) Running thread: agent roster, approval, queued follow-up | `#/thread` | `b-thread-*` |
| (c) Run output with the localhost link | `#/thread/run` | `c-run-output-*` |
| (d) Terminal | `#/thread/terminal` | `d-terminal-*` |
| (e) Sub-agent child thread, and the peek | `#/child/tests`, `#/thread/peek/audit` | `e-*` |
| (f) Desk | `#/desk` | `f-desk-*` |
| (g) Receipt: two attempts, one stale | `#/receipt` (after Keep: `#/receipt?b=fresh&kept=1`) | `g-*` |
| (h) Providers, Agent Relay and "What this agent sees" | `#/settings/providers`, `#/settings/relay` | `h-*` |
| (i) Usage with estimated costs | `#/usage` | `i-usage-*` |
| (j) New project setup, five steps | `#/setup/folder` … `#/setup/skills` | `j-*` |
| (k) Project: instructions manager, agent configuration | `#/project/mc/instructions`, `#/project/mc/agents` | `k-*` |
| (l) Appearance | `#/settings/appearance` | `l-appearance-*` |
| (m) Follow-ups | `#/launched` (lands after about 4 s), `#/launched?docs=landed`, `#/thread?docs=landed`, `#/desk` | `m-*` |
| States appendix: hover, focus, empty, loading, error, stale | `#/states` | `x-states-*` |

Useful flags, added after the route with `?` and joined with `&`:

- `mode=light|dark`, `theme=mythra|stone|slate|contrast`, `accent=orange|amber|teal|blue|violet|magenta|graphite`,
  `density=compact|default|roomy`, `text=13…16`, `motion=full|reduced`
- `palette=1` opens the command palette; `run=running` starts Run; `strip=open` unfolds the task strip
- `answered=tests` answers the request; `b=fresh` shows B after its checks re-ran; `kept=1` shows the Receipt
  after Keep

Appearance choices made in the prototype are saved in local storage. Reset them in Settings › Appearance.

The prototype runs on fixed data. Most buttons that would reach the engine do nothing; critique.md lists the
flows that do work.
