# Rules: a checklist for builders

Morgan's 26 rules from [`../feedback.md`](../feedback.md), turned into checks. Go through it with your
screen open in light and dark at 1280 × 800 and 1920 × 1080 before you hand back. If a check fails, fix
the screen; if a rule seems wrong, raise it, don't work around it. `feedback.md` wins over this page.

| # | Do | Don't |
| --- | --- | --- |
| 1 | Keep it quiet: hairlines, translucent fills, three greys of text. Use the accent only for what needs you, one thing per screen. Primary buttons are ink (`--key`) | No SaaS-dashboard look, navy/indigo sidebars, filled accent buttons as default emphasis, cards in cards, everything boxed, decorative status pills, all-caps labels, accent sprayed around |
| 2 | Give every element one home ([ia.md §13](../round3.1/ia.md#13-one-home-per-element)); other places open the home | No duplicates. One Run control, only in the thread's toolbar. The drawer's Run tab shows output and starts nothing |
| 3 | Make every navigation surface say what it navigates: "Agents", "Run pnpm dev", "Terminal PowerShell", "← Back to <thread>" | No "tabs of what?", no unlabelled icon groups, no "Tab 1" |
| 4 | Keep the conversation at least 520 px wide: the sidebar steps aside first, the drawer takes height, the Agents panel overlays under 800 px. Every panel is resizable and hideable | Never squeeze the chat into a strip. No second right-side panel |
| 5 | Use the type scale, the 4 px grid, aligned edges (one glyph column), deliberate icon sizes (12/14/16), quiet borders, and design the empty, hover, focus, loading and error states | No ad-hoc sizes or colours, no centred loading spinner, no line cut through its letters at a scroll edge (fade it) |
| 6 | Build the composer and the request card from Folio's lineage as specified in screens.md | Don't redesign them from zero |
| 7 | Learn from T3 Code's workflow (bottom drawer, Ctrl+J) and go beyond it | Don't design for Linear, Raycast, Arc, Zed or Things |
| 8 | Add delight in the details: a run landing, checks going green, agents folding away, the row you return to glowing | No clutter in the name of fun; nothing that slows input |
| 9 | Build on tokens so themes, accent, fonts, text size and density all work (tokens.md) | No hard-coded colour, size or font in a component |
| 10 | Treat project setup and configuration as first-class surfaces (the project page, Add project) | Don't bury instructions, agents, checks, Run or skills in Settings |
| 11 | Keep the Inbox, Receipts with evidence, the managed-agents roster (the Agents panel), pinned Done-when, and the queue | Don't drop them for a simpler screen |
| 12 | Start from Opus's round 2 direction: the Run control with timer and Stop, the project page | Don't bring back its thread strip (rule 18) |
| 13 | Use Astra's dark palette (in tokens.css) and Astra's sidebar order: New thread, Inbox, Add project, then project › thread | Don't retint dark mode by eye; don't group by machine (decision 0008) |
| 14 | Simplify without losing power: progressive disclosure, details one click away (the title opens About this thread) | Don't show everything at once; don't hide power more than one step away |
| 15 | Animate every open and close as motion.md says: sidebar, Agents, drawer, Settings, menus, dialogs, layers, push and pop. Quick, interruptible, reduced-motion aware | No surface that pops in or vanishes without motion; no animation that delays the user |
| 16 | Animate only `transform` and `opacity`; FLIP what reflows; virtualize what grows; update text nodes for timers | No animated width/height/top/left/colour/shadow/blur, no layout thrash, no backdrop blur on large surfaces |
| 17 | Route sub-agent approvals and questions to the parent agent; show only the calm record of what it answered | No sub-agent approval cards, no sub-agent entries in the Inbox, its count, the sidebar dots or the tray |
| 18 | Put nothing between the toolbar and the conversation. Done when and follow-ups hang under the message that set them | No strip of chips above the chat |
| 19 | Give each panel one purpose and a clear label, shown only when asked | No mystery panel that shows a terminal one moment and an agent the next |
| 20 | Open a sub-agent in the main window with "← Back to <thread>" always visible, Esc and Alt+← too, and the parent's scroll kept | Never open a sub-agent in a side panel |
| 21 | Keep one Agents panel, for the thread you're in: each of its active sub-agents with name, provider and model, what it's doing, how long, state; toggled by its button and Ctrl+Shift+A, remembered, with a count while hidden; readable at 10+ agents | No approving from it, no accent in it |
| 22 | Show the real Claude and Codex logos wherever a model or provider appears, chosen from provider metadata (round 3.2 supplies them) | No generic glyphs for providers, no checks on provider names |
| 23 | Render agents' charts, diagrams, HTML pages and images as timeline items, inline and full size (round 3.2) | Don't make visuals a link out or a download only |
| 24 | Name things so nobody asks what they are: "Inbox", not "Desk" | No clever names that need explaining |
| 25 | Include the settings Morgan asked for: generated titles with a chosen model, what closing the window does (default quit), sub-agent guidance | Don't add settings the plan doesn't list without sign-off |
| 26 | Ship every motion clip as an animated GIF or MP4 too, so it plays on the phone | Don't ship webm alone |

## Before you hand back

- [ ] Light and dark, at 1280 × 800 and 1920 × 1080, as screenshots of the real app (AGENTS.md).
- [ ] Every state designed: empty, loading, error, engine away, focus, disabled.
- [ ] Keyboard: everything reachable, focus visible, Esc closes the top thing, focus returns where it was.
- [ ] Reduced motion: nothing travels, nothing loops but a pulse.
- [ ] Every value is a token; no hex, rgb or stray px in your CSS module.
- [ ] Status never by colour alone: a glyph, a word and a colour.
- [ ] The UI shows only what the engine reports, never a state inferred from a timer.
