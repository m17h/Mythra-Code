# 0007: Visuals and images in the chat, generated thread titles, and what closing the window does

- Status: accepted
- Decided by: Morgan, 2026-12-19
- Adds to the plan: M3.21, M3.22 and M3.23. Changes PLAN.md §2 (closing the window).

## What Morgan said

"In settings we should allow title generation for thread titles and let the user choose which model is
responsible for it. Also in the chat window, we should be able to render really nice graphs and html/css
stuff that models produce to explain or visually display the work they did and we should be able to
display images if models generate images or want to show screenshots they took for the user."

"Closing behavior should be determined by the user in settings. By default, closing the window should
close the app completely."

"For the icon next to models, we should be showing the real logos of Claude and Codex."

## Decision

1. **Visuals in the chat (M3.21).** Agents can show the user rich output inside the conversation:
   - **Charts, diagrams and HTML/CSS pages.** An agent shows one through a `/mcp` tool
     (`mythra_show`, always loaded, with a title plus HTML, SVG, Mermaid or a chart spec), or by writing a
     fenced `html`, `svg` or `mermaid` block in its reply. Either way it becomes a timeline item with a
     title, an inline preview, a full-size view, and "view source".
   - **Images.** Pictures an agent generates, screenshots it takes, and images it reads or attaches (from
     provider tool results or a file path inside the checkout) appear inline, open full size, and can be
     saved.
   - **Safety.** Agent HTML runs in a sandboxed frame with no access to the app, the engine, its token or
     the user's files, and no network (a strict content security policy; scripts run only inside the
     frame). Image paths must resolve inside the thread's checkout or the engine's own attachment store.
     Visuals are stored by the engine with the turn, so they survive reloads and show on every client.
     Size limits keep one turn from flooding the store.
2. **Generated thread titles (M3.22).** On by default. After the first message, the engine asks a small,
   fast model for a short title. Settings let the user turn it off or choose the provider and model that
   writes titles. By default it uses the thread's own provider's smallest model, through the user's own
   setup like any other call. The first-message title shows at once and is replaced when the generated
   one arrives. A failure keeps the first-message title, and a title the user edited is never
   overwritten.
3. **Closing the window (M3.23).** A setting, "When I close the window": **Quit Mythra Code**
   (default) or **Keep running in the tray**.
   - **Quit** closes the app and the engine. If agents are still working, one dialog says so and offers
     "Stop them and quit" or "Cancel". Stopped runs show as interrupted next time, as after any stop.
   - **Keep running in the tray** is the previous behaviour, which phone access needs.
4. **Real provider logos.** Wherever a model or provider is shown, the UI uses the real Claude and Codex
   (OpenAI) logos, taken from the official brand assets, not generic glyphs. The UI still reads
   capabilities, not provider names; the logo is chosen from provider metadata the engine reports.
