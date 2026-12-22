# Docs

Using the app? Read the [user guide](guide/README.md). Changing it? Setup and commands are in
[development.md](development.md).

| Folder | What lives there | Who changes it |
| --- | --- | --- |
| [`guide/`](guide/README.md) | The user guide: short pages in plain language, with the names the app shows. | Whoever changes what users see. |
| [`releases/`](releases/README.md) | Release notes, one file per version. They go out word for word on GitHub and in 1.x's update notice. | Whoever prepares a release. |
| [`rebuild/`](rebuild/) | The plan ([PLAN.md](rebuild/PLAN.md)), the brief, the planners' proposals and reviews, and the coordinator's [build log](rebuild/PROGRESS.md). | The coordinator. Tick plan boxes in the change that does the work. |
| [`spec/`](spec/) | What 2.0 does, precisely: `product.md` (tasks, attempts, receipts, Desk), `protocol.md`, `lifecycle.md`, `subagents.md`, `followups.md`. | The item that owns the spec; later items fix it when it's wrong. |
| [`providers/`](providers/) | Provider quirk registries, one file per provider or area. Each quirk has an ID such as `CODEX-001`, which code cites as `// quirk: CODEX-001`. | Anyone who finds or retires a quirk. `pnpm check` validates it. |
| [`operations/`](operations/) | Doing things with a finished build: [releasing](operations/releasing.md) and the [update drill](operations/update-drill.md). | Whoever changes the scripts they describe. |
| [`research/`](research/) | Background studies, such as the T3 Code audit and the acceptance demo. Inputs, not requirements. | The item that did the research. |
| [`design/`](design/) | The UI system: tokens, primitives and rules (M0.13), plus `explorations/` from M0.12. | The design items, and Morgan's reactions to screenshots. |
| [`decisions/`](decisions/README.md) | Numbered decision records: what was decided, by whom, and why. | Whoever records a decision; Morgan's sign-off for anything outside the plan. |
| [`glossary.md`](glossary.md) | The words the plan, specs and code share. | Anyone, when a term is unclear or overloaded. |

Start with [AGENTS.md](../AGENTS.md), then [PLAN.md](rebuild/PLAN.md). `legacy/design/` holds the 1.x
UI rules as history only; it is not a requirement.
