# 0002 · Plan decisions agreed with Morgan

- **Decided by:** Morgan, 2026-12-19
- **Source:** [PLAN.md section 9](../rebuild/PLAN.md#9-decisions-for-morgan). If the plan and this
  record disagree, the plan wins and this record gets a superseding entry.

## Decided

| ID | Decision | Consequence |
| --- | --- | --- |
| D1 | Agents run with Morgan's own Claude and Codex setup, with an **Isolated** switch per provider. Skills, CLAUDE.md/AGENTS.md, MCP servers and hooks load the way they do in the CLIs. | Claude runs with `settingSources: user, project, local`; Codex with the user's `CODEX_HOME`. Explicit injection only for layers a provider can't discover. A fixture proves every skill is visible exactly once. |
| D2 | The UI starts from scratch. Only the logo, the app icon and the animated new-thread logo carry over. | Nobody opens or ports the 1.x UI. `legacy/design/` is history. Design goes through M0.12 explorations and M0.13 rules. |
| D3 | Managed sub-agents across all providers are in 2.0 and in Alpha 1, modeled on T3 Code's orchestration. | M3.11–M3.12. Children inherit the parent's permission ceiling; Stop cascades; cost source shown before a paid launch. |
| D4 | Tests come back, as long as they're worthwhile and never block a release. | Each test guards a real bug or quirk; suite under 90 s; flaky tests deleted same day; release scripts run no tests. |
| D5 | Spending limits stay, off by default and only for API-key billing. The Usage panel with estimated API costs is in 2.0. | M3.14–M3.15. Warn at 80%, pause new paid turns at the limit. |
| — | Run button and voice input are in 2.0. | M2.13, M3.9, M3.10. Voice uses Morgan's OpenAI or OpenRouter key, the one secret Mythra stores (OS keychain). |
| — | Automations and schedules are deferred to right after 2.0, not cut. | The background engine leaves room for them. |
| — | The optional user terminal panel is in, with clickable links. | M3.13. Same link detection in Run output. |
| — | Release dates are Morgan's call. | The plan has a re-scope review (M2.14) but no dates. |
| — | Build hygiene: a shared Cargo target, pnpm, clean scripts, worktrees removed after merge. | `scripts/cargo-env.mjs`, `pnpm clean`, `pnpm clean:deep` (M0.1). |
| — | Alpha 1 is Windows only; Mac testing comes later. | Mac-tagged items (M0.9, M3.8, ...) wait. Code stays portable. |

## Still open (assumed until Morgan decides)

- **D6** Windows code signing (Azure Trusted Signing or alternatives). The coordinator owes a write-up.
- **D7** Tailscale for the phone; SSH or Tailscale between desktops. Assumed yes.
- **D8** Data at `~/.mythra/code`. Assumed yes.
- **D9** Keep 1.x Git history reachable under the new `main`, no force push. Assumed yes.
