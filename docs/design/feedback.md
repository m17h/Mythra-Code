# Morgan's design feedback

This log records Morgan's reactions to the design work. Each reaction becomes a rule. Every design
agent reads this file first, and the rules here override everything else in `docs/design/`.

## Round 1 (2026-12-19): Alloy, Folio and Signal were all rejected

In Morgan's words: "None of these were carefully crafted… none of these even come close to the standards we
should be meeting and soon exceeding."

| Direction | Verdict |
|---|---|
| **Signal** | Visually "horrible beyond measure… pure AI slop in the worst form." Some functional ideas were fine (Desk, Receipt). |
| **Folio** | Visually "not bad", but Morgan isn't sold on the sidebar, and there were **two Run buttons**. |
| **Alloy** | Looks good visually. But the layout and navigation were "far below my expectations": the top tabs were ambiguous (tabs of what?), and the chat had almost no room once the terminal was open. |

## Rules

1. **Nothing that reads as AI slop.** Specifically, avoid:
   - generic SaaS-dashboard looks;
   - saturated navy or indigo sidebars;
   - big filled accent buttons used as the default emphasis;
   - cards nested in cards, everything in a rounded box, and decorative status pills everywhere;
   - all-caps micro-labels on every section;
   - accent colour sprayed over many elements.

   Restraint is the point. The accent colour marks the one thing that matters on a screen.
2. **Every element has one obvious home and a reason to be there.** No duplicates. In particular there is
   **exactly one Run control**.
3. **Navigation must be self-explanatory.** If someone could ask "tabs of what?", the design is wrong.
   Every navigation surface says what it navigates.
4. **The conversation is the main surface.** Opening Run output, the terminal or a sub-agent must never
   squeeze the chat into a strip. Panels have to earn their space: resizable, collapsible, or kept in a
   place that doesn't crush the chat.
5. **Craft is visible:**
   - a real type scale;
   - a consistent spacing grid;
   - aligned edges;
   - deliberate icon sizes;
   - quiet borders;
   - designed empty, hover, focus and loading states;
   - motion that means something.

   It should feel like a native, carefully made pro app, not a web template.
6. **Morgan liked Folio's composer and Folio's approval request best.** Start from those two components
   (see `docs/design/explorations/shots/folio-*.png`) and refine them. Don't reinvent them from zero.
7. **The reference is T3 Code,** which Morgan uses every day and calls "fantastic overall". Morgan has
   barely used Raycast and has never used Linear, Things, Arc or Zed, so don't design for them. Learn from
   T3 Code's workflow, then go beyond it: things about working with agents that nobody else is thinking
   about yet.
8. **Intuitive, fast, beautiful, and fun to use.** Fun means delight: snappy motion, satisfying moments
   (a run landing, checks going green), personality in the details. Never clutter.
9. **Appearance is customizable, as in T3 Code:** themes, an accent colour, fonts and density at minimum.
   The design system must be built on tokens so that's easy.
10. **Project setup and configuration are first-class surfaces, not buried settings:**
    - Creating a project is easy, and so is getting it set up the way the user wants: instructions,
      agents, checks, Run command and skills.
    - Managing project instructions (AGENTS.md, CLAUDE.md and their layers) is easy and visible.
    - It's easy to configure how agents work on a given project: default providers and models,
      permissions, which skills, sub-agent and follow-up policies.
11. **Function from round 1 that survives:** the Desk (what needs you), Receipts with evidence that Mythra
   collected, the managed-agents roster, pinned "Done when" criteria, and a queue. Their *form* starts over.

## Round 2 feedback (2026-12-19)

"Overall the designs are getting better but I still haven't seen the one that meets my standards yet, but
we're much closer now than we were before."

12. **Opus is the base.** Morgan probably likes Opus's round 2 direction more overall (thread strip, the
    Run control with its timer and Stop, the project page).
13. **Take Astra's dark-mode colours and Astra's left sidebar.** Astra's dark palette was better, and so
    was its sidebar: New thread, Desk and Add project at the top, then machine › project › thread.
14. **Powerful but intuitive, and intuitive comes from simplicity without giving up capability.** Every
    element must justify itself. Prefer progressive disclosure over showing everything at once; the
    power is one step away, never in the way.
15. **Beautiful motion on every transition:** opening and closing the sidebar, the right panel, Settings,
    menus, dialogs, the project page, and anything else that appears or disappears. Motion is quick,
    smooth and interruptible. It never delays the user, and it respects reduced-motion settings.
16. **The whole app has to be fast and efficient.** Animate only `transform` and `opacity`, no layout
    thrash, no heavy effects. Instant response to input matters more than decoration.

## Round 3 feedback (2026-12-19)

"I think overall the UI is getting there though."

17. **The user never approves anything for a sub-agent.** Sub-agents inherit the parent's access; their
    approvals and questions go to the parent agent (decisions/0006). No sub-agent approval cards, no
    sub-agent entries in "needs you", no "Write restart recovery tests wants to run a command" in the
    user's face. Picture someone running 10+ sub-agents at once.
18. **Nothing above the chat that the user can't read at a glance.** "There's a bit too much happening
    above the chat window and I can't make out what any of it is supposed to mean or why we need it." The
    Done when / Agents / Follow-up strip goes. Whatever survives must explain itself in plain words, or
    live where it happened (in the conversation) or one click away.
19. **No mystery panel.** "What is the purpose of this huge sidebar on the right? In one screenshot I see
    a sub-agent thread which we shouldn't be showing there and in another it's a terminal? I just don't
    get it." A panel must have one obvious purpose, a clear label, and appear only because the user asked
    for it. Sub-agents are threads: they open in the main area like any thread, not in a side panel.
20. **Sub-agent threads open in the main chat window, with an easy way back.** "Users should be able to
    look at sub agent threads if they want but it should be displayed in the main chat window with an
    easy button to go back to the parent thread." One obvious "back to <parent>" control, always visible
    while viewing a sub-agent (and the keyboard equivalent), and the parent's place is kept on return.
21. **A sub-agents window you can hide and bring back.** "This also means we need a nice persistent
    window that can be hidden and reopened easily that displays all currently active sub agents and users
    can easily click on any one of them to see their thread." One clearly labelled place (for example
    "Agents") listing every active sub-agent: name, provider and model, what it's doing now, how long it
    has run, and its state. It stays where the user left it (open or hidden, across threads and
    restarts), toggles with one button and a shortcut, and shows a count while hidden. Clicking a row
    opens that sub-agent's thread in the main window (rule 20). It is for watching and jumping, never for
    approving (rule 17), and it must stay readable with 10+ sub-agents. This is the one panel that earns a
    permanent spot; it must not reintroduce the mystery panel of rule 19.

## Round 3.1 feedback (2026-12-19)

22. **Real provider logos.** "For the icon next to models, we should be showing the real logos of Claude
    and Codex." Use the official Claude and OpenAI/Codex marks wherever a model or provider appears.
23. **Agents can show their work visually.** "We should be able to render really nice graphs and html/css
    stuff that models produce to explain or visually display the work they did and we should be able to
    display images if models generate images or want to show screenshots they took." Charts, diagrams,
    HTML pages and images are first-class timeline items: beautiful inline, one click to full size
    (decisions/0007).
24. **Names must explain themselves.** "What is desk in the left sidebar?" If Morgan has to ask what a
    sidebar item is, its name is wrong. "Desk" becomes a plain name for "things waiting on you".
25. **Settings Morgan asked for:** generated thread titles with a chosen model, and what closing the
    window does (default: quit completely) (decisions/0007).
26. **Clips must play on the phone.** T3 Code mobile doesn't play webm. Every motion clip also ships as an
    animated GIF (or MP4) that plays there.
