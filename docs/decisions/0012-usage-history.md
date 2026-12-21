# 0012 · Usage history: all of the user's AI usage, any date range, estimated API cost

- **Status:** accepted
- **Date:** 2026-12-21
- **Decided by:** Morgan
- **Changes:** PLAN.md section 1 (the Usage panel) and M3.35 added; an exception to two AGENTS.md rules,
  scoped below

## Context

The Usage panel (M3.14) shows what Mythra's own threads used. Morgan wants the full picture, as 1.x had:
"Make sure that our usage panel in settings also shows a full history of users AI usage across all of
these providers except LM Studio and have it estimate token spend by API pricing across all providers.
Look at how Mythra Code did it before and also look at how T3 Code does it. Although unlike T3, I'd like
to offer more customization for date ranges like going beyond the last 99 days or doing custom ranges
and things like that. Still want the nice graphs and visuals though and I want to see estimated API costs
but also token usage for input and output and all that stuff."

## Decisions

1. **The Usage panel covers the user's whole AI usage** for Claude, Codex, OpenRouter and Cursor, not only
   Mythra's threads: sessions the user ran in the providers' own CLIs and apps count too, where the
   provider leaves a usage record on this computer (or, for OpenRouter, reports it through its API).
   A provider that keeps no record says so instead of showing zero. LM Studio is out.
2. **Every token kind is shown:** input, output, cache reads, cache writes and reasoning, where the
   provider reports them, with an **estimated API cost** from the pricing table for all of it, whatever
   the user's actual billing (subscription use is priced as if it were billed by the API, and labelled
   an estimate).
3. **Any date range:** presets beyond T3 Code's (for example 7, 30 and 90 days, this month, last month,
   this year, all time) plus a custom from–to range, with grouping by day, week or month. Graphs and
   breakdowns by provider, model and project.
4. **Two scoped exceptions to AGENTS.md, for this item only:**
   - **Provider-native history may be read for usage numbers.** Mythra reads the providers' local session
     logs read-only to count tokens. It never draws threads or messages from them; the rule that
     provider history is used only for resume still holds for everything else.
   - **1.x and T3 Code may be studied for how they collect and price usage** (data sources, parsing,
     de-duplication, pricing). The panel's look still comes from 2.0's own design, not from either app.
5. **Reading stays cheap and private.** Logs are indexed incrementally in Mythra's own store, the scan runs
   off the UI path, nothing leaves the computer except OpenRouter's own usage API with the user's key, and
   no message content is stored, only counts, models, times and folders.
