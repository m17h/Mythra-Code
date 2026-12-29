# Decisions

One file per decision, numbered in the order they're recorded: `NNNN-short-slug.md`. A record says
what was decided, who decided it and when, why, and what it rules out. Records aren't edited after the
fact; a later record supersedes an earlier one and says so at the top.

Record a decision here when:

- Morgan signs off on something outside [PLAN.md](../rebuild/PLAN.md) (the feature budget rule);
- a spike or item settles a choice the plan left open;
- a tooling or convention choice would surprise the next agent.

| # | Decision | Date |
| --- | --- | --- |
| 0001 | [Engine stack go/no-go](0001-engine-stack.md) (M0.10) | accepted: GO, TypeScript on Node 24 |
| 0002 | [Plan decisions agreed with Morgan](0002-plan-decisions.md) (PLAN.md section 9) | 2026-12-19 |
| 0003 | [Repo toolchain and checks](0003-toolchain.md) (M0.1) | 2026-12-19 |
| 0004 | [Project agent settings and instruction sync](0004-project-agent-config.md) (M3.17, M3.18) | 2026-12-19 |
| 0005 | [Engine feature wiring choices](0005-engine-feature-wiring.md) (feature ports) | 2026-12-19 |
| 0006 | [Sub-agent approvals go to the parent agent, never to Morgan](0006-subagent-approvals-go-to-the-parent.md) | 2026-12-19 |
| 0007 | [Visuals and images in the chat, generated titles, closing the window](0007-visuals-titles-and-closing.md) | 2026-12-19 |
| 0008 | [Round 3.1 UI approved; T3-style sub-agents; Claude and Codex only; phone later; Inbox](0008-ui-approved-scope-trims.md) | 2026-12-19 |
| 0009 | [Codex's Ask first works like Claude's: no sandbox, and what you allow can act anywhere](0009-codex-ask-first-like-claude.md) | 2026-12-20 |
| 0010 | [What 2.0 keeps from 1.x: OpenRouter and Cursor, chats, Land, Undo this turn, automatic import, bulk cleanup](0010-parity-review-providers-chats-cleanup.md) | 2026-12-20 |
| 0011 | [No 1.x import; Claude and Codex can bill to the user's own API key](0011-no-1x-import-api-key-billing.md) | 2026-12-21 |
| 0012 | [Usage history: all of the user's AI usage, any date range, estimated API cost](0012-usage-history.md) | 2026-12-21 |
| 0013 | [More than one Claude or Codex account, switched by the user](0013-multiple-accounts.md) | 2026-12-21 |
| 0014 | [The release path: build everything now, Morgan tests once, the Mac comes last](0014-release-path.md) | 2026-12-21 |
| 0015 | [App updates: a check one second after opening, and a button in Settings](0015-app-updates.md) | 2026-12-21 |
| 0016 | [The approved script's pass counts, and Ask first asks before Codex uses your own tools](0016-approved-script-counts-ask-first-asks.md) | 2026-12-22 |
| 0017 | [Seven changes from Morgan's first look at the dev build](0017-dev-build-findings-round-1.md) (M7.8 F1–F7) | 2026-12-22 |
| 0018 | [A project's default access level, and what a repository may not ask for](0018-project-default-access.md) | 2026-12-22 |
| 0019 | [Sixteen changes from Morgan's second look at the dev build](0019-dev-build-findings-round-2.md) | 2026-12-22 |
| 0020 | [Eight follow-ups from the bug hunts, and idle provider processes](0020-bug-hunt-follow-ups.md) | 2026-12-23 |
| 0021 | [Scrolling, long threads, the Run button and first frames](0021-threads-run-and-first-frames.md) | 2026-12-23 |
| 0022 | [Agents across threads, the Inbox, and the macOS floor](0022-agents-across-threads-and-the-inbox.md) | 2026-12-24 |
| 0023 | [Anonymous usage counts](0023-anonymous-usage-counts.md) | 2026-12-26 |
| 0024 | [Usage counts for everyone, and signing in again from the app](0024-always-on-counts-and-sign-in-again.md) | 2026-12-29 |
| 0025 | [The sidebar's usage follows the thread or stays put, with OpenRouter and Cursor in it](0025-sidebar-usage-follows-or-stays.md) | 2026-12-29 |

Open questions still waiting on Morgan (D6 Windows signing, D7 remote access, D8 data location,
D9 Git history) are tracked in PLAN.md section 9 until they're decided.
