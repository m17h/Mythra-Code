# @mythra/usage

Estimated costs for the Usage panel and spending limits (PLAN.md section 1, product.md §2.17,
lifecycle.md §4.4). Pure functions over usage records; the engine stores the records and calls these.

- `src/pricing-table.json`: USD per million tokens at the standard tier (input, output, cache read,
  short and long cache write), one row per model with `effectiveFrom`, `verifiedOn`, `estimate` and
  `sourceUrl`. Sources, read on 2026-12-19:
  - Claude: <https://platform.claude.com/docs/en/about-claude/pricing>
  - OpenAI/Codex: <https://developers.openai.com/api/docs/pricing>

  To update: re-read both pages, edit the rows (add a dated row rather than overwriting when a price
  changes), bump `tableDate`. Not modelled: long-context tiers (Claude Haiku 5.5 over 100K, OpenAI
  over 272K), fast/priority tiers, batch, regional and US-only multipliers. A model missing from the
  table is "unknown", never $0.
- `estimateRecord`, `turnTokens`: per-record cost; `estimated` for API-key and cloud billing,
  `equivalent` for subscriptions, `unknown` without a price. `turnTokens` turns cumulative reports
  into per-turn ones (CLAUDE-021, CODEX-018).
- `rollup`, `queryUsage`, `summarize`: group by provider, model, project, thread, local day or local
  month in a given IANA zone; rows never mix billing sources.
- `evaluateBudgets`, `reachedBudgetId`, `budgetEvent`, `budgetHeadroom`: only `apiKey` spend counts.
  The results feed core's `reduceBudget` (`spend` / `periodRolled`), the queue's `reachedBudgetId`
  (Q1b, Q7) and child launches. Budgets only gate new paid turns; nothing here stops a running one.

**Token convention adapters must follow:** `inputTokens` is uncached input only. OpenAI and Codex count
cached tokens inside `input_tokens`, so their adapter subtracts `cachedInputTokens`. Reasoning tokens
are already inside `outputTokens`. Cache writes (`cacheWriteTokens`, `cacheWriteLongTokens`) are
optional because provider-kit's `TokenUsage` doesn't carry them yet.
