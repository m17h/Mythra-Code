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

## Usage history (`history`, M3.35, decisions/0012)

All AI usage on the computer, not only Mythra's turns: Claude Code's session logs and Codex's
rollouts, read-only, plus the Mythra turns they don't hold, priced with the table above. Exported as
the `history` namespace.

- **Worker-loadable** (Node built-ins and relative imports only, so the bundled engine can run them
  as `usage-worker.mjs`): `events.ts`, `claude-log.ts` (CLAUDE-078), `codex-log.ts` (CODEX-065,
  OPENROUTER-010), `lines.ts`, `scan-file.ts`, `discover.ts`, `worker.ts`. A scan reads a file from
  its cursor (byte offset, checked by a hash of the 64 bytes before it, else from the start) and
  returns rows of counts, model, provider, time, folder and session, keyed by a 53-bit hash of the
  request's own id; copies of one request merge by taking each count's largest value. A half-written
  last line is left for the next scan. `.jsonl.zst` archives are stream-decompressed and read whole.
- `range.ts`: presets (today, 7/30/90 days, this and last month, this year, all time) or any
  from–to in the user's time zone, grouped by day, week (from Monday) or month; at most 1,500 groups.
- `report.ts`: `buildHistory` prices each group by the model's entry on the group's first day
  (OpenRouter's routed models by their maker's entry, `:free` ones at nothing), keeps unpriced
  tokens out of the estimate (`unpricedTokens`, never $0), and adds up providers, models (aliases
  and dated ids under the table's id) and projects (a checkout with its worktrees).
- Measured on the development PC (i9-14900KF, NVMe, 2026-12-21): a first full scan of 1,912 logs
  (19.0 GB, 2.5 GB of it zstd archives) took 6.0 s in six workers, and 10.5 s through the engine
  with the store writes, for 244,122 requests (about 119K Claude Code, 125K Codex). Later scans
  read only what grew.

The engine side (`apps/engine/src/features/usage-history*.ts`) owns the worker pool, the index in
the store (migration 11) and the query; nothing here writes anywhere.
