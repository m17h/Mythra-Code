# 0016 · The approved script's pass counts, and Ask first asks before Codex uses your own tools

- **Status:** accepted for the release candidate. Coordinator default; Morgan may overrule either part.
- **Date:** 2026-12-22
- **Decided by:** the coordinator, under [0014](0014-release-path.md)
- **Changes:** lifecycle.md §9.1 (Edited tests); product.md §2.6 and §2.7; what Ask first means for Codex
  ([codex.md](../providers/codex.md), new quirk CODEX-072)

## Context

The [acceptance demo](../research/acceptance-demo.md) (M4.9) left two questions open:

- An honest attempt that added a test to the reproduction script looked less proven than one that added none.
  The flag about the edit held its pass back, though the approved copy of the script is what ran.
- At Ask first, Codex used some of the user's own tools without a question: those that call themselves harmless.
  One of them runs any JavaScript it's given.

## Decisions

1. **An edit to the approved reproduction script takes nothing from a pass.** Every run puts the approved
   version in place, so the edit never ran. The flag stays, and says so: "Edited this check's script. The version
   you approved ran instead, so the pass counts".
   - Any other test the attempt changed, skipped or deleted still holds the pass back, and so does a change to
     how tests run.
   - So does a script the attempt wrote for the check itself, when the check named a file nobody had written yet.
     Nobody approved that one, and it's the version that ran.
2. **At Ask first, Codex asks before each use of one of the user's own MCP tools,** whatever the tool says about
   itself. That covers their MCP servers, their plugins and ChatGPT's apps. The answers are the usual ones: Allow
   once, Allow for this thread, Deny.
   - A tool the user allowed for good in Codex's own settings still runs. That was their own word.
   - Mythra's own tools never ask, at any level.
   - Read only, Edit files and Full access don't change. Claude Code needed no change: it asks about every one
     already.

## What it costs

- More questions at Ask first for anyone who uses such tools a lot. "Allow for this thread" ends them, one tool at a
  time.
- At Ask first, a plugin that Codex installs while a thread is open can't be used there until the thread is opened
  again.
- A pass that an edited script held back before this change stays held back until the check runs again.

## To take one back

- The first is one function, `touchedTests` in `apps/engine/src/features/repro-plan.ts`.
- The second is the condition on Ask first in `ownTools` (`packages/provider-codex/src/own-tools.ts`).
