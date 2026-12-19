# Screen review · Astra

I use the installed shot.mjs through capture.mjs, with no server. Each pass replaces the previous PNGs in shots. The initial layout pass and each interaction pass cover both themes at 1440 × 900, plus the two additional thread sizes in both themes. I inspect the images as pairs, then return to full size for problem areas. measure.js reports overflow independently of visual review.

## Initial layout review · 34 images

- The Desk glyph disappeared in both themes. An unscoped page selector padded the SVG too. The collapsed toolbar then had a mysterious “2”. Scope page styles and give the collapsed destination its name.
- At 1280 the final group collided with the navigator footer and five thread names elided for want of just a few pixels. Even at 1440 there was 13 px of pointless scroll. Recover this from indents, vertical gaps and metadata. Keep the reading size.
- The 1920 thread had a large break before the queue. Keep the composer at the bottom for muscle memory, but let the roster and conversation breathe at this size. The expanded follow-up cut off the approval at 1440. Shorten the prompt's orphan line and tighten the expansion.
- The child showed the same approval button twice side by side. Move the active decision to the child and leave an attributed locator in the parent while both are visible. The parent also used the wrong provider glyph. Output and terminal retained the full transcript, but the loose “2” and repeated branch need to go.
- Desk indented a child under an unrelated independent thread. Group managed work with its real parent even when the parent has an open approval. Distinguish follow-ups from child names. The selected row needs a more coherent edge.
- Direct Receipt entry said Gecko Studio above Mythra Code. Never rely on the previous selection for a deep link. The tree change arrow occupied a line of its own and a selection check looked like evidence. Use a radio and keep hashes together.
- New thread is calm in both themes. The mark sits a little far from its project. The app name, icon and gray tones are too flat. Settings, Usage and setup repeat labels across two levels. Give the page header a purpose and make the project setup path more obvious. The appearance preview needs a real split miniature. Instruction roles are repeated on two sections. Separate file editing from behavior.
- The initial render was a geometry pass. Interaction behavior is checked after wiring the controls.

## Interaction pass 1 · 40 images

All 18 views in both themes, plus the running thread at 1280 and 1920 in both themes. This includes each of the four setup steps, project settings on each of its two main sections, the expanded follow-up and the independent thread.

- New and running threads read cleanly across sizes. The full names now fit at 1280. The navigator still asks the eye to distinguish four identical folders with identical settings glyphs. Give each of the four projects a quiet, recognizable outline. Make the machine boundaries clearer. Keep the small gear visible for discoverability.
- The running agent's state is implicit. Its Work log shows counts and time, but there is no named activity. Add it. The column stays at 820 px for both Run output and Terminal at 1440. Both repeat the checkout immediately beside the thread header. Replace the repeated metadata with the actual working path. Keep the output title still while changing tools.
- The right-hand child now owns the sole decision. The compact child composer loses too many affordances. Keep a disclosure even on small pickers. Make the open child visible in the roster. The new thread and child still need a clear distinction between the current agent and a change for the next turn.
- Desk says “both machines” twice. Its header also says “Across projects” without helping anyone. Use the space for keyboard guidance. The Receipt's inline hashes and selection marker are now unambiguous. Name the file that invalidated B. Rechecking should leave the removed-test risk intact.
- The independent target is too empty to explain why someone would check back. Show the exact obligation and evidence of a real scenario in the target, then show the delivered result in the origin. Avoid implying all triggers fire on the same event.
- Setup step three has 19 px of excess scroll in both themes. Shorten fixed heading space and use the entered project name after step one. The project editor can use its spare space for longer files. The System theme thumbnail is muddy because of blend inversion. Compose it from the real light and dark samples instead. Usage's API budget belongs with API costs. Settings needs a stronger title than “Application”.
- Clicked through the Desk approval, output, shell, child steering and promotion, quick search, stale recheck, Keep, new thread, setup, preset, appearance and usage grouping with Playwright. These are fixture transitions.

## Interaction pass 2 · 40 images

- No geometry probe reported overflow at the requested sizes. The narrower setup content and revised heading rhythm fit all four steps. Both project views and the new split theme sample now have distinct shapes in light and dark. The step buttons still imply completion after jumping over an unvisited step. Record visited steps only.
- The running and expanded follow-up views fit at 1440. The aligned output and terminal surfaces preserve an 820 px text column there. Additional split measurements gave 770 px at 1280 and 880 at 1920. At 1620, when the rail reappears, the column drops to 700. Cap the default panel width at the transition. On a wide but short 1920 × 900 window the large-spacing media query added 41 px of scroll. Base vertical rhythm on height, too.
- Child approval placement is now right. A keyboard jump from the parent should land on the request description, never on the affirmative button. Keep the child's own model choices intact. The new-thread, running and child composers need an unambiguous way to steer by mouse while typing. An empty message should stay as quiet as it is.
- The project glyphs improve scanning. The Desk could use stronger section headings. On Usage two auto margins maroon the limits action in the middle. Pair it with the grouping control. The Settings inspection list would benefit from a direct explanation of how a skill is invoked. The independent target now explains the check in concrete frame numbers. Make its return path equally explicit.
- Running a command in another project must never show Gecko's example server. Use a separate simulated result for other checkouts. Keep the local URL on the canonical example. Preserve a child or top-level draft through a panel switch.
- I tested keyboard Desk navigation, a child decision and automatic advance, a timed follow-up and a return to its launcher. Also tested the panel opening across the rail breakpoint. The state was preserved.

## Interaction pass 3 · 40 images, then 8 additional states

- Compared every theme pair again. Opening output preserves the full 820 px reading width at 1440 and 1620, and 880 px at 1920. At 1280 it keeps 791 px. No measured content overflow on the canonical views. The approval and the queue stay visible together. The 1920 × 900 stress case now fits too.
- The quiet new-thread state remains intact. Tested typing and steering in both panes at 1280, 1440 and 1920. At 440 and 518 px, the child pickers occupy a separate line from Steer and Queue when writing. The resulting height change is preferable to truncated choices. Keep the composer at the same bottom edge.
- The empty and filled composer states made an animation bug easier to catch. The drawer repeated its entrance on unrelated state changes and the new-thread mark would reassemble on a model change. Limit both to entry. Match the independent thread's age to the launch order. Keep shell histories per thread.
- I reviewed a keyboard-focused palette result, a typed child message, a delivered result and the expanded Desk approval in both themes. The notification covered the model picker after delivery, the Desk selection behind the dialog was on the wrong request, and the dialog repeated the approval frame. Removed the delivery toast in favor of the inline result, updated selection before opening, and flattened the modal into one surface. Recaptured and inspected those four images.
- Clicked through all five Receipt actions and confirmed the handoff to A2. Checked keyboard advance from both Desk requests, the independent target, per-project output, both composer actions, settings isolation, preset selection, role changes, theme, density and Usage grouping. No real checkout, provider or device was involved.

## Remaining weaknesses

- The simulator is a finite story. Folder selection, trust, shell, process output, dictation, prices, checks, provider sessions and timed wakes use local examples. The server URL is a real link, but this file starts no server. Only appearance preferences survive reload. An existing paid launch has a details view. The approval demo exercises browser installation, not every paid-launch policy.
- Real volume still matters. This sample has two active children and a short queue. Long histories, concurrent remote decisions, six-child rosters, held sends and mixed billing need live engine testing. The queue preview joins additional text on one line. This is insufficient for production reordering and lease changes.
- The desktop navigator retracts while inspecting on smaller displays. Reaching another thread then takes a shortcut or a click. The value of retaining the full reading width should be checked with Morgan during rapid switching.
- Reviewed on Windows Chrome at 1×. No macOS webview, high-DPI accessibility zoom, assistive technology or provider latency validation. Chrome can reserve some desktop shortcuts. The matching clickable controls remain accessible.
- The typography and palette intentionally leave most of the identity to layout, the mark and project glyphs. The open question is whether that feels personal enough in everyday use. This is a design candidate pending Morgan's choice.
