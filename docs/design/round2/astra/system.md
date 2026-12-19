# Astra · desktop system

The reading column and the place you type share edges. Moving from reading to writing takes a small eye movement. The thread title, pinned goal, response, permission request, queue and composer belong to this column. The right edge carries time and actions. Navigation has its own quieter ground. A divider means the surfaces scroll separately or the information changes owner.

## Type

Use the OS interface face. Segoe UI Variable Text has open counters at Windows navigation sizes. San Francisco on macOS gives the same controls familiar metrics and shortcut symbols. No font fetch or simulated platform chrome. Use Cascadia Mono or SF Mono for commands, paths, hashes and code. Use tabular figures in the interface face for comparable figures, durations and estimates. Never uppercase section names.

| Role | Size / line | Weight |
| --- | --- | --- |
| Timing, shortcuts, supporting metadata | 12 / 16 | 400 or 500 |
| Secondary actions, code, table evidence | 13 / 20 | 400 or 600 |
| Navigator, controls, labels | 14 / 20 | 400 or 600 |
| Conversation, prompt, group title | 16 / 24 | 400 or 600 |
| Inspection title | 18 / 24 | 600 |
| Thread or page title | 26 / 32 | 650 |
| New project focus or estimated total | 32 / 40 | 650 |

## Geometry and depth

- Use a 4 px grid. Half steps optically center icon strokes, text in controls and borders. Siblings sit 8 px apart, related rows 12–16, blocks 24 and distinct sections 32. Tighten the blocks in short windows first.
- A 14 px disclosure lives inside a target of at least 24 px. Inline icons are 16, navigation and toolbar icons 18, larger subject symbols 20. The common SVG drawing grid is 24 units with rounded ends and optical stroke adjustment. A stop is solid. A command is outlined.
- Use 5 px corners on small hit areas, 8 on rows and buttons, 12 on the prompt bubble and permission surface, 16 on the composer. The circular send control ends the line. Never frame an ordinary list section.
- Use the hairline border for groups, edge for controls and outline for active boundaries. Low elevation is for pressable neutral controls. Lift separates the composer from scrollable content. Float is reserved for a temporary layer with a dismissal action.
- The theme pairs live in [tokens.css](tokens.css). Paper holds the conversation, base the navigator, sink the secondary view, surface the editing layer. Ink is high-contrast foreground, text supports it, muted and quiet are secondary. Use ink on the neutral key button. Orange belongs to an outstanding decision, a stale verdict or the signature on the empty thread. Green and red require measured evidence, explicit status or a destructive action. Blue denotes links or keyboard focus. Always include words or a different glyph with a state colour.

## Interaction grammar

Hover brightens the hit area in 90 ms. Press deepens it. A selected row stays filled between interactions. An independent 2 px focus outline follows keyboard navigation. Disabled controls lose contrast and interaction. Empty drafts keep the submit position with a disabled arrow. An empty queue or agent roster returns the space. An empty Desk explains what will appear there. An empty filter offers a way back. Loading keeps the final geometry and names the pending operation. Do not animate a timer into evidence.

Opening a secondary surface takes 160 ms, easing out from its edge. It preserves reading position. Menus dismiss on Escape or outside click and return focus. Reduced motion removes transitions. The retained Mythra mark is the single decorative exception. Its own SVG coordinates, gradients, mask, assembly timing, pointer tilt, visibility gating, idle and reduced-motion rules travel together. No other activity loops as decoration.

## Personalization and feedback

The app-level Appearance page previews the same tokens that drive every screen. Follow the system theme or pick light or dark. Change the decision accent independently of the brand gradient and measured evidence colours. Choose interface and code faces separately. Density changes navigator, list heights and section rhythm together, leaving input targets and the reading size intact. The local prototype stores only these preferences.

A state change may have a single 320 ms completion gesture. Draw a successful check, replace the approval with its short record, or settle a newly added row. Animate only the changed object and retain the status in text. Use zero duration under reduced motion. Never celebrate an agent's claim or a stale result.
