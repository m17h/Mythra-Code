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
