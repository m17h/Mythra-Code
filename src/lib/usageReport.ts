import type { Provider } from "../types";
import { claudeCanonicalModel, pricingForModel, pricingForServiceTier, withClaudeHourCacheRate, type ModelPricing } from "./usageLedger";
import type { BackgroundUsageRow, OpenRouterReceiptRow } from "./usageBackground";
import type { UsageBucket } from "./usageHistory";
import type { UsageIndexRow } from "./usageIndex";
import { normalizedPriceTier, priceKey, type UsagePriceOverride, type UsagePriceOverrides } from "./usagePriceOverrides";

export { priceKey };

/**
 * The Usage page's report model: pure functions over 15-minute index rows
 * (every Claude Code transcript and Codex rollout on this device) plus the
 * Mythra usage no transcript holds.
 *
 * Merge rule (what keeps anything from counting twice):
 * - Claude chat: every Claude Code turn, Mythra's chats included (Mythra
 *   spawns them with entrypoint `sdk-ts` and session persistence on), is in a
 *   transcript, so Claude chat usage comes only from the index.
 * - Codex-backed chat: Mythra runs OpenAI, OpenRouter and LM Studio chats
 *   through Codex with its private CODEX_HOME, whose rollouts the index reads
 *   (client "mythra"), so those come only from the index.
 * - Mythra's background helpers (thread titles, run/check discovery,
 *   preference learning) run with `--no-session-persistence`, `--ephemeral`
 *   or over HTTP and leave no transcript. They are recorded separately in
 *   `kiwi.usageBackground` (since that store began) and added from there.
 *   That includes OpenRouter and LM Studio helpers, which call those APIs
 *   directly rather than through Codex.
 * - Cursor has no transcript here, so its dated `kiwi.usageHistory` day
 *   buckets are added (helpers included; its background rows are skipped).
 *   Other history buckets mix chat and helper tokens and are left out, as is
 *   "unknown"-provider history and undated legacy ledger totals.
 * - OpenRouter's own charges replace the estimate for the requests they
 *   paid for. A helper's charge is stored on its own background row. Relay
 *   (chat) charges (`kiwi.usageReceipts`) are paired with Mythra's OpenRouter
 *   index rows by time (`withOpenRouterCharges`). Charges never add tokens; a
 *   charge with no matching request is shown on its own.
 */

/** The provider ids the index covers; `usageHistory` adds only the rest. */
export const HISTORY_ONLY_PROVIDERS: ReadonlySet<string> = new Set(["cursor"]);

export type UsageReportGrain = "hour" | "day" | "week" | "month";

/** One aggregated row ready to price: an index or background 15-minute bucket, or a history day. */
export interface UsageSourceRow {
  /** Epoch ms: start of the 15-minute UTC bucket (index, background) or of the local day (history). */
  at: number;
  provider: string;
  model: string;
  client: string;
  tier: string;
  uncachedInput: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
  reasoningOutput: number;
  requests: number;
  sessions: number;
  /** USD OpenRouter reported for `billedRequests` of this row's requests. */
  billedCost?: number;
  billedRequests?: number;
  /** Some requests in this row's 15 minutes had no charge, so which of them
   * the charges paid for is unknown and the cost is approximate. */
  approximate?: boolean;
  /** Mythra OpenRouter requests dated before relay charges were kept. */
  chargesNotKept?: boolean;
}

// ---------------------------------------------------------------------------
// Labels

const PROVIDER_ALIASES: Record<string, string> = {
  anthropic: "claude", "claude-code": "claude",
  lmstudio_openkiwi: "lmstudio", "openkiwi-lmstudio": "lmstudio", "lm-studio": "lmstudio",
};
const PROVIDER_LABELS: Record<string, string> = {
  claude: "Claude", openai: "OpenAI", openrouter: "OpenRouter", lmstudio: "LM Studio", cursor: "Cursor",
  openai_custom: "OpenAI Experimental",
  ollama: "Ollama", azure: "Azure OpenAI", oss: "Local (oss)", unknown: "Unknown provider",
};
/** Listing order for providers in tables, legends and stacks. */
const PROVIDER_ORDER = ["claude", "openai", "openai_custom", "openrouter", "cursor", "lmstudio"];
/** Fixed series slot per provider, so colour follows the entity, never its
 * rank: Claude takes the theme's orange series (--chart-2), OpenAI its blue
 * (--chart-1). */
const PROVIDER_SLOTS: Record<string, number> = { claude: 2, openai: 1, openrouter: 3, cursor: 4, lmstudio: 5, openai_custom: 6 };

export function normalizeProvider(provider: string): string {
  const value = provider.trim().toLowerCase();
  if (!value) return "unknown";
  return PROVIDER_ALIASES[value] ?? (value.startsWith("lmstudio") ? "lmstudio" : value);
}

export function providerLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider.replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** 1-based chart slot (1–6); everything past the known five shares slot 6. */
export function providerSlot(provider: string): number {
  return PROVIDER_SLOTS[provider] ?? 6;
}

export function compareProviders(left: string, right: string): number {
  const rank = (provider: string) => { const index = PROVIDER_ORDER.indexOf(provider); return index < 0 ? PROVIDER_ORDER.length : index; };
  return rank(left) - rank(right) || left.localeCompare(right);
}

/**
 * Apps are told apart by the Claude entrypoint or the Codex originator the
 * transcript recorded. Mythra's Claude turns use `sdk-ts` (set where
 * lib.rs spawns Claude); its Codex turns come from its private CODEX_HOME,
 * which the index reports as "mythra".
 */
const CLIENTS: Record<string, { id: string; label: string }> = {
  mythra: { id: "mythra", label: "Mythra" },
  "mythra-code": { id: "mythra", label: "Mythra" },
  openkiwi: { id: "mythra", label: "Mythra" },
  "sdk-ts": { id: "mythra", label: "Mythra" },
  "t3-code": { id: "t3-code", label: "T3 Code" },
  "t3 code": { id: "t3-code", label: "T3 Code" },
  cli: { id: "claude-cli", label: "Claude Code (terminal)" },
  "sdk-cli": { id: "claude-sdk", label: "Claude Agent SDK" },
  "sdk-py": { id: "claude-sdk-py", label: "Claude Agent SDK (Python)" },
  "claude-vscode": { id: "claude-vscode", label: "Claude Code (VS Code)" },
  "claude-desktop": { id: "claude-desktop", label: "Claude Desktop" },
  "codex desktop": { id: "codex-desktop", label: "Codex Desktop" },
  codex_cli_rs: { id: "codex-cli", label: "Codex CLI" },
  codex_exec: { id: "codex-exec", label: "Codex exec" },
  codex_vscode: { id: "codex-vscode", label: "Codex (VS Code)" },
};

export function normalizeClient(client: string): { id: string; label: string } {
  const value = client.trim();
  if (!value) return { id: "unknown", label: "Unknown app" };
  return CLIENTS[value.toLowerCase()] ?? { id: `raw:${value.toLowerCase()}`, label: value };
}

export function tierLabel(tier: string): string {
  if (!tier || tier === "standard") return "Standard";
  if (tier === "fast") return "Fast / Priority";
  return tier.charAt(0).toUpperCase() + tier.slice(1);
}

export function modelDisplayName(model: string): string {
  if (!model) return "Model not reported";
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(model);
  if (claude) return `Claude ${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  const gpt = /^gpt-([\d.]+)(?:-([a-z]+))?$/.exec(model);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2][0].toUpperCase()}${gpt[2].slice(1)}` : ""}`;
  if (model === "auto") return "Auto";
  return model;
}

// ---------------------------------------------------------------------------
// Pricing

export type RateKind = "automatic" | "matched" | "custom" | "local" | "free" | "none";

export interface ResolvedRate {
  /** Override key for this model and tier (`priceKey`). */
  key: string;
  kind: RateKind;
  pricing?: ModelPricing;
  /** Set when the rate is another id's (an alias or a vendor-prefixed name). */
  matchedModel?: string;
  /** How a borrowed rate stands in: OpenRouter's rate for the base model of a
   * variant (`:nitro`, `:online` …), or the vendor's direct (first-party)
   * rate for a model OpenRouter or another gateway served. Both are estimates. */
  fallback?: "variant-base" | "first-party";
  /** Why there is no rate. */
  reason?: string;
}

const normalizedTier = normalizedPriceTier;

const KNOWN_PRICING_PROVIDERS = new Set<Provider>(["openai", "claude", "openrouter", "cursor"]);

/** OpenRouter's `author/slug:variant`. */
const OPENROUTER_VARIANT = /^([^\s/:]+\/[^\s:]+):([a-z0-9][a-z0-9-]*)$/i;

type Candidate = { provider: Provider; model: string; fallback?: ResolvedRate["fallback"] };

/** Where a model's rate can be looked up, closest first: its own provider's
 * exact id; for an OpenRouter variant (`:nitro`, `:floor`, `:online` …),
 * OpenRouter's own rate for the base slug; then the vendor its id names at
 * that vendor's direct rate (OpenRouter's `anthropic/claude-…`, an unknown
 * Codex provider serving `gpt-…`). A variant can cost more than its base
 * (`:online` adds web search), so those are estimates. `:free` is handled by
 * the caller. Colon ids from other providers (a local `qwen3:30b`) are only
 * priced exactly. */
function candidates(provider: string, model: string): Candidate[] {
  const list: Candidate[] = [];
  if (KNOWN_PRICING_PROVIDERS.has(provider as Provider)) list.push({ provider: provider as Provider, model });
  const variant = provider === "openrouter" ? OPENROUTER_VARIANT.exec(model) : null;
  const base = variant ? variant[1] : model;
  const [vendor, name] = base.includes("/") ? [base.slice(0, base.indexOf("/")).toLowerCase(), base.slice(base.indexOf("/") + 1)] : ["", base];
  if (name.includes(":")) return list;
  if (variant) list.push({ provider: "openrouter", model: base, fallback: "variant-base" });
  const direct = (target: Provider, id: string) => list.push({ provider: target, model: id, ...(target !== provider ? { fallback: "first-party" as const } : {}) });
  if (vendor === "anthropic" || /^claude-/.test(name)) direct("claude", claudeCanonicalModel(name.replace(/(\d)\.(\d)/g, "$1-$2")));
  if (vendor === "openai" || /^(gpt-|o\d)/.test(name)) direct("openai", name);
  return list;
}

function lookup(provider: Provider, model: string, tier: string): ModelPricing | undefined {
  if (provider === "claude") model = claudeCanonicalModel(model);
  const pricing = tier === "standard" ? pricingForModel(provider, model) : pricingForServiceTier(provider, model, tier);
  return provider === "claude" ? withClaudeHourCacheRate(pricing) : pricing;
}

function overridePricing(override: UsagePriceOverride, provider: string): ModelPricing {
  return {
    inputPerMillion: override.input, outputPerMillion: override.output,
    ...(override.cacheRead !== undefined ? { cachedInputPerMillion: override.cacheRead } : {}),
    ...(override.cacheWrite !== undefined ? { cacheWriteInputPerMillion: override.cacheWrite } : {}),
    // Claude bills 1-hour writes at twice input; a custom price keeps that rule.
    ...(provider === "claude" ? { cacheWrite1hInputPerMillion: override.input * 2 } : {}),
    source: provider === "claude" ? "Anthropic" : "OpenAI", asOf: "custom",
  };
}

/**
 * The closest known rate for a model: a custom price, then the model's own
 * current rate (official page, catalog or bundled), then the rate of the id
 * it names. Past usage is priced at today's rate, so every cost on the page
 * is an estimate. A non-standard tier needs its own rate; with none it stays
 * unpriced rather than being guessed from a multiplier.
 */
export function resolveRate(provider: string, model: string, rawTier: string, overrides: UsagePriceOverrides): ResolvedRate {
  const tier = normalizedTier(rawTier);
  const key = priceKey(provider, model, tier);
  const custom = overrides.get(key);
  if (custom) return { key, kind: "custom", pricing: overridePricing(custom, provider) };
  if (provider === "lmstudio") return { key, kind: "local", pricing: { inputPerMillion: 0, outputPerMillion: 0, source: "OpenAI", asOf: "local" } };
  // The endpoint sets its own price, so a familiar model name never borrows OpenAI's rate.
  if (provider === "openai_custom") return { key, kind: "none", reason: "OpenAI Experimental doesn’t publish its prices" };
  if (!model) return { key, kind: "none", reason: "Model not reported" };
  if (model === "unattributed" || model === "<synthetic>") return { key, kind: "none", reason: "Model not attributable" };
  if (provider === "cursor" && model.trim().toLowerCase() === "auto") return { key, kind: "none", reason: "Auto doesn’t report which model served it" };
  const options = candidates(provider, model);
  const exact = options[0]?.provider === provider && options[0].model === model ? lookup(options[0].provider, model, tier) : undefined;
  if (exact) return { key, kind: "automatic", pricing: exact };
  // OpenRouter's free variants bill nothing, listed or not.
  if (provider === "openrouter" && OPENROUTER_VARIANT.exec(model)?.[2].toLowerCase() === "free") {
    return { key, kind: "free", pricing: { inputPerMillion: 0, outputPerMillion: 0, cachedInputPerMillion: 0, cacheWriteInputPerMillion: 0, source: "OpenRouter", asOf: "free" } };
  }
  for (const candidate of options) {
    const pricing = lookup(candidate.provider, candidate.model, tier);
    if (pricing) return { key, kind: "matched", pricing, matchedModel: candidate.model, ...(candidate.fallback ? { fallback: candidate.fallback } : {}) };
  }
  if (tier !== "standard" && options.some((candidate) => lookup(candidate.provider, candidate.model, "standard"))) {
    return { key, kind: "none", reason: `No ${tierLabel(tier)} rate published for this model` };
  }
  return { key, kind: "none", reason: "No published rate for this model" };
}

// ---------------------------------------------------------------------------
// Amounts

export interface UsageAmounts {
  uncachedInput: number;
  cacheRead: number;
  /** All cache writes; `cacheWrite1h` is the 1-hour part of it. */
  cacheWrite: number;
  cacheWrite1h: number;
  output: number;
  reasoningOutput: number;
  total: number;
  requests: number;
  /** Sum of per-hour distinct sessions: a session active across three hours counts three times. */
  sessionHours: number;
  cost: number;
  inputCost: number;
  cacheReadCost: number;
  cacheWriteCost: number;
  outputCost: number;
  pricedTokens: number;
  unpricedTokens: number;
  /** What cache reads saved against the uncached input rate. */
  cacheSavings: number;
  /** The part of `cost` OpenRouter reported, for `billedRequests` requests. */
  billedCost: number;
  billedRequests: number;
  /** The part of `cost` that combines charges and estimates for requests
   * that can't be told apart (see `UsageSourceRow.approximate`). */
  approximateCost: number;
  /** Mythra OpenRouter requests with no charge because they predate the
   * charges Mythra keeps; they show estimates. */
  chargesNotKeptRequests: number;
}

export function emptyAmounts(): UsageAmounts {
  return {
    uncachedInput: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0, reasoningOutput: 0, total: 0, requests: 0, sessionHours: 0,
    cost: 0, inputCost: 0, cacheReadCost: 0, cacheWriteCost: 0, outputCost: 0, pricedTokens: 0, unpricedTokens: 0, cacheSavings: 0,
    billedCost: 0, billedRequests: 0, approximateCost: 0, chargesNotKeptRequests: 0,
  };
}

const AMOUNT_KEYS = Object.keys(emptyAmounts()) as Array<keyof UsageAmounts>;

export function addAmounts(target: UsageAmounts, source: UsageAmounts): UsageAmounts {
  for (const key of AMOUNT_KEYS) target[key] += source[key];
  return target;
}

export function inputTokens(amounts: UsageAmounts): number {
  return amounts.uncachedInput + amounts.cacheRead + amounts.cacheWrite;
}

export function cacheHitRate(amounts: UsageAmounts): number | null {
  const input = inputTokens(amounts);
  return input > 0 ? amounts.cacheRead / input : null;
}

/** Tokens priced at `pricing`, except for requests OpenRouter billed: those
 * take its charge. When every request in the row was billed the cost is the
 * charges alone. When only some were, which ones is unknown (a row is a
 * 15-minute total), so the charges are taken to stand for the billed
 * requests' share of the estimate and the estimate adds only what it exceeds
 * them by: an accurate estimate then gives the right total whichever requests
 * were billed, and the cost is never below the charges. A charge with no
 * tokens (a response whose usage never reached a log) is cost only. */
function amountsFor(row: UsageSourceRow, pricing: ModelPricing | undefined): UsageAmounts {
  const cacheWrite = row.cacheWrite5m + row.cacheWrite1h;
  const total = row.uncachedInput + row.cacheRead + cacheWrite + row.output;
  const amounts: UsageAmounts = {
    ...emptyAmounts(), uncachedInput: row.uncachedInput, cacheRead: row.cacheRead, cacheWrite, cacheWrite1h: row.cacheWrite1h,
    output: row.output, reasoningOutput: Math.min(row.output, row.reasoningOutput), total, requests: row.requests, sessionHours: row.sessions,
  };
  const billedRequests = Math.max(0, Math.min(row.requests, row.billedRequests ?? 0));
  const covered = row.requests > 0 ? billedRequests / row.requests : 0;
  amounts.billedRequests = billedRequests;
  amounts.billedCost = billedRequests > 0 ? Math.max(0, row.billedCost ?? 0) : 0;
  if (row.chargesNotKept) amounts.chargesNotKeptRequests = row.requests - billedRequests;
  const partial = covered > 0 && covered < 1 - 1e-9;
  if (!pricing) {
    amounts.cost = amounts.billedCost;
    amounts.pricedTokens = total * covered;
    amounts.unpricedTokens = total - amounts.pricedTokens;
    if (row.approximate && partial) amounts.approximateCost = amounts.cost;
    return amounts;
  }
  const input = pricing.inputPerMillion;
  const read = pricing.cachedInputPerMillion ?? input;
  const write = pricing.cacheWriteInputPerMillion ?? input;
  const hour = pricing.cacheWrite1hInputPerMillion ?? write;
  const inputCost = row.uncachedInput * input / 1e6;
  const cacheReadCost = row.cacheRead * read / 1e6;
  const cacheWriteCost = (row.cacheWrite5m * write + row.cacheWrite1h * hour) / 1e6;
  const outputCost = row.output * pricing.outputPerMillion / 1e6;
  const estimate = inputCost + cacheReadCost + cacheWriteCost + outputCost;
  // The share of the estimate left for requests without a charge.
  const estimated = !(covered > 0) ? 1 : !partial || estimate <= 0 ? 0 : Math.max(0, estimate - amounts.billedCost) / estimate;
  amounts.inputCost = estimated * inputCost;
  amounts.cacheReadCost = estimated * cacheReadCost;
  amounts.cacheWriteCost = estimated * cacheWriteCost;
  amounts.outputCost = estimated * outputCost;
  amounts.cost = amounts.inputCost + amounts.cacheReadCost + amounts.cacheWriteCost + amounts.outputCost + amounts.billedCost;
  amounts.cacheSavings = Math.max(0, row.cacheRead * (input - read) / 1e6);
  amounts.pricedTokens = total;
  if (row.approximate && partial) amounts.approximateCost = amounts.cost;
  return amounts;
}

/** The token estimate alone, for sharing charges between rows. */
function estimateFor(row: UsageSourceRow, pricing: ModelPricing): number {
  const input = pricing.inputPerMillion;
  const write = pricing.cacheWriteInputPerMillion ?? input;
  return (row.uncachedInput * input + row.cacheRead * (pricing.cachedInputPerMillion ?? input)
    + row.cacheWrite5m * write + row.cacheWrite1h * (pricing.cacheWrite1hInputPerMillion ?? write) + row.output * pricing.outputPerMillion) / 1e6;
}

// ---------------------------------------------------------------------------
// Source rows

export function indexSourceRows(rows: UsageIndexRow[]): UsageSourceRow[] {
  return rows.map((row) => ({
    at: row.hour, provider: normalizeProvider(row.provider), model: row.model, client: row.client, tier: row.tier,
    uncachedInput: row.uncachedInput, cacheRead: row.cacheRead, cacheWrite5m: row.cacheWrite5m, cacheWrite1h: row.cacheWrite1h,
    output: row.output, reasoningOutput: row.reasoningOutput, requests: row.requests, sessions: row.sessions,
  }));
}

function dayStart(day: string): number {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date).getTime();
}

/** Mythra's own dated history, only for providers no transcript covers. */
export function historySourceRows(buckets: Iterable<UsageBucket>, fromMs: number | null, toMs: number | null): UsageSourceRow[] {
  const rows: UsageSourceRow[] = [];
  for (const bucket of buckets) {
    if (!HISTORY_ONLY_PROVIDERS.has(bucket.provider)) continue;
    const at = dayStart(bucket.day);
    if ((fromMs !== null && at < fromMs) || (toMs !== null && at >= toMs)) continue;
    const hour = Math.min(bucket.cacheWriteTokens, bucket.cacheWrite1hTokens);
    rows.push({
      at, provider: bucket.provider, model: bucket.model, client: "mythra", tier: bucket.serviceTiers?.[0]?.tier ?? "",
      uncachedInput: bucket.uncachedInputTokens, cacheRead: bucket.cacheReadTokens, cacheWrite5m: bucket.cacheWriteTokens - hour, cacheWrite1h: hour,
      output: bucket.outputTokens, reasoningOutput: bucket.reasoningOutputTokens, requests: bucket.turns, sessions: 0,
    });
  }
  return rows;
}

/** Mythra's background-helper buckets: usage no transcript holds. Providers
 * whose whole history is already added (Cursor) are skipped. */
export function backgroundSourceRows(rows: Iterable<BackgroundUsageRow>, fromMs: number | null, toMs: number | null): UsageSourceRow[] {
  const result: UsageSourceRow[] = [];
  for (const row of rows) {
    const provider = normalizeProvider(row.provider);
    if (HISTORY_ONLY_PROVIDERS.has(provider)) continue;
    if ((fromMs !== null && row.at < fromMs) || (toMs !== null && row.at >= toMs)) continue;
    result.push({
      at: row.at, provider, model: row.model, client: "mythra", tier: row.tier,
      uncachedInput: row.uncachedInput, cacheRead: row.cacheRead, cacheWrite5m: row.cacheWrite5m, cacheWrite1h: row.cacheWrite1h,
      output: row.output, reasoningOutput: row.reasoningOutput, requests: row.requests, sessions: 0,
      // A helper's charge is on its own row, so it covers every request there.
      ...(row.cost !== null ? { billedCost: row.cost, billedRequests: row.requests } : {}),
    });
  }
  return result;
}

const BUCKET_MS = 900_000;

/** How far past a range the index is read so relay charges pair the same
 * way whatever the range (see `withOpenRouterCharges`). */
export const CHARGE_PAIRING_MARGIN_MS = 2 * BUCKET_MS;

/**
 * Pairs the charges OpenRouter reported through Mythra's relay with the
 * requests they paid for, so those requests show the charge instead of an
 * estimate and nothing counts twice. Relay charges name no model, and their
 * response id isn't in the index, so they pair with Mythra's OpenRouter
 * index rows by 15-minute bucket, one charge per request:
 *
 * 1. Each bucket's charges pair with its own requests.
 * 2. A charge is timed when the relay sees it and the request when Codex
 *    logs it, just after, so a charge left over may pair with a request in
 *    the next bucket, or failing that the previous one. Buckets are visited
 *    in time order, so each pairing depends only on the buckets two either
 *    side of it: `rows` must cover the range widened by
 *    `CHARGE_PAIRING_MARGIN_MS` each way, and pairing near a range's edge is
 *    then the same whatever the range. A charge counts at its request's time.
 * 3. Within a bucket the charges are shared between its rows (models) in
 *    proportion to their estimates, or their requests when one has no rate.
 *    The bucket's total is exact when every request in it was billed; when
 *    only some were, it is approximate (`amountsFor`) and marked so.
 * 4. A charge with no request left to pair (its usage never reached a log)
 *    is added as a cost-only row. A request with no charge keeps its
 *    estimate; one dated before `keptFrom` is marked, because its charge, if
 *    any, is no longer kept.
 *
 * Returns the rows inside [fromMs, toMs) only.
 */
export function withOpenRouterCharges(rows: UsageSourceRow[], receipts: Iterable<OpenRouterReceiptRow>, options: {
  fromMs: number | null; toMs: number | null; keptFrom: number | null; pricingOf: (row: UsageSourceRow) => ModelPricing | undefined;
}): UsageSourceRow[] {
  const { fromMs, toMs, keptFrom } = options;
  const inRange = (at: number) => (fromMs === null || at >= fromMs) && (toMs === null || at < toMs);
  const slots = new Map<number, { indices: number[]; requests: number; open: number; billedRequests: number; billedCost: number }>();
  rows.forEach((row, index) => {
    if (row.provider !== "openrouter" || !(row.requests > 0) || normalizeClient(row.client).id !== "mythra") return;
    let slot = slots.get(row.at);
    if (!slot) { slot = { indices: [], requests: 0, open: 0, billedRequests: 0, billedCost: 0 }; slots.set(row.at, slot); }
    slot.indices.push(index);
    slot.requests += row.requests;
    slot.open += row.requests;
  });
  const low = fromMs === null ? null : fromMs - CHARGE_PAIRING_MARGIN_MS;
  const high = toMs === null ? null : toMs + CHARGE_PAIRING_MARGIN_MS;
  const pending: Array<OpenRouterReceiptRow & { open: number }> = [];
  for (const receipt of receipts) {
    if (!(receipt.requests > 0) || (low !== null && receipt.at < low) || (high !== null && receipt.at >= high)) continue;
    pending.push({ ...receipt, open: receipt.requests });
  }
  pending.sort((left, right) => left.at - right.at);
  const pair = (item: OpenRouterReceiptRow & { open: number }, at: number) => {
    const slot = slots.get(at);
    const count = slot ? Math.min(item.open, slot.open) : 0;
    if (!slot || count <= 0) return;
    slot.open -= count;
    item.open -= count;
    slot.billedRequests += count;
    // Charges within one bucket are indistinguishable, so each is the average.
    slot.billedCost += item.cost * count / item.requests;
  };
  for (const item of pending) pair(item, item.at);
  for (const item of pending) {
    if (item.open) pair(item, item.at + BUCKET_MS);
    if (item.open) pair(item, item.at - BUCKET_MS);
  }
  const result = rows.slice();
  for (const [at, slot] of slots) {
    if (!inRange(at)) continue;
    const partial = slot.billedRequests > 0 && slot.billedRequests < slot.requests;
    const notKept = keptFrom !== null && at < keptFrom;
    if (!slot.billedRequests && !notKept) continue;
    const estimates = slot.indices.map((index) => { const pricing = options.pricingOf(rows[index]); return pricing ? estimateFor(rows[index], pricing) : null; });
    const weights = estimates.every((value) => value !== null) && estimates.reduce<number>((sum, value) => sum + value!, 0) > 0
      ? estimates as number[] : slot.indices.map((index) => rows[index].requests);
    const weightTotal = weights.reduce((sum, value) => sum + value, 0);
    slot.indices.forEach((index, position) => {
      const row = rows[index];
      const requestShare = row.requests / slot.requests;
      result[index] = {
        ...row, billedRequests: slot.billedRequests * requestShare, billedCost: weightTotal > 0 ? slot.billedCost * weights[position] / weightTotal : 0,
        ...(partial ? { approximate: true } : {}), ...(notKept ? { chargesNotKept: true } : {}),
      };
    });
  }
  for (const item of pending) {
    if (item.open <= 0 || !inRange(item.at)) continue;
    result.push({
      at: item.at, provider: "openrouter", model: "", client: "mythra", tier: "",
      uncachedInput: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0, reasoningOutput: 0,
      requests: item.open, sessions: 0, billedCost: item.cost * item.open / item.requests, billedRequests: item.open,
    });
  }
  return fromMs === null && toMs === null ? result : result.filter((row) => inRange(row.at));
}

/** A source row with its rate and amounts, computed once per data/pricing change. */
export interface PricedRow {
  at: number;
  provider: string;
  model: string;
  clientId: string;
  tier: string;
  rate: ResolvedRate;
  amounts: UsageAmounts;
}

export interface ClientInfo { id: string; label: string; raw: Set<string> }

export interface PricedRows {
  rows: PricedRow[];
  clients: Map<string, ClientInfo>;
  rates: Map<string, ResolvedRate>;
  earliest: number | null;
  latest: number | null;
}

export function priceRows(source: UsageSourceRow[], overrides: UsagePriceOverrides): PricedRows {
  const rates = new Map<string, ResolvedRate>();
  const clients = new Map<string, ClientInfo>();
  const rows: PricedRow[] = [];
  let earliest: number | null = null;
  let latest: number | null = null;
  for (const row of source) {
    const tier = normalizedTier(row.tier);
    const rateKey = priceKey(row.provider, row.model, tier);
    let rate = rates.get(rateKey);
    if (!rate) {
      rate = resolveRate(row.provider, row.model, tier, overrides);
      rates.set(rateKey, rate);
    }
    const client = normalizeClient(row.client);
    const info = clients.get(client.id);
    if (info) info.raw.add(row.client);
    else clients.set(client.id, { ...client, raw: new Set([row.client]) });
    const amounts = amountsFor(row, rate.pricing);
    if (!amounts.total && !amounts.requests) continue;
    rows.push({ at: row.at, provider: row.provider, model: row.model, clientId: client.id, tier, rate, amounts });
    if (earliest === null || row.at < earliest) earliest = row.at;
    if (latest === null || row.at > latest) latest = row.at;
  }
  return { rows, clients, rates, earliest, latest };
}

// ---------------------------------------------------------------------------
// Periods

const HOUR_MS = 3_600_000;

/**
 * Start of the local period containing `at`. Hours are found from the epoch
 * and the offset in force at that instant, not by rebuilding a wall-clock
 * time: when clocks fall back, the repeated hour is two periods with distinct
 * starts instead of one wall time that resolves to the first of them.
 */
export function periodStart(at: number, grain: UsageReportGrain): number {
  const date = new Date(at);
  if (grain === "hour") {
    const offset = -date.getTimezoneOffset() * 60_000;
    return Math.floor((at + offset) / HOUR_MS) * HOUR_MS - offset;
  }
  if (grain === "day") return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  if (grain === "week") {
    const weekday = (date.getDay() + 6) % 7;
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() - weekday).getTime();
  }
  return new Date(date.getFullYear(), date.getMonth(), 1).getTime();
}

export function nextPeriod(start: number, grain: UsageReportGrain): number {
  const date = new Date(start);
  if (grain === "hour") {
    const next = periodStart(start + HOUR_MS, "hour");
    return next > start ? next : start + HOUR_MS;
  }
  if (grain === "day") return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
  if (grain === "week") return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 7).getTime();
  return new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime();
}

/** How many periods a span would chart at a grain (capped work). */
export function periodCount(from: number, to: number, grain: UsageReportGrain, cap = 5_000): number {
  let count = 0;
  for (let at = periodStart(from, grain); at < to && count <= cap; at = nextPeriod(at, grain)) count += 1;
  return count;
}

export const MAX_CHART_PERIODS = 400;

/** The finest grain that still charts the span in a readable number of columns. */
export function autoGrain(from: number, to: number): UsageReportGrain {
  const days = (to - from) / 86_400_000;
  if (days <= 2) return "hour";
  if (days <= 62) return "day";
  if (days <= 400) return "week";
  return "month";
}

// ---------------------------------------------------------------------------
// Report

export interface UsageFilters { provider: string | null; client: string | null }

export interface ReportPeriod {
  start: number;
  end: number;
  amounts: UsageAmounts;
  byProvider: Map<string, UsageAmounts>;
}

export interface ReportGroup { id: string; label: string; amounts: UsageAmounts }

export interface ReportModel {
  provider: string;
  model: string;
  tier: string;
  rate: ResolvedRate;
  amounts: UsageAmounts;
}

export interface UnpricedEntry { provider: string; model: string; tier: string; reason: string; tokens: number; requests: number; key: string }

export interface UsageReport {
  totals: UsageAmounts;
  periods: ReportPeriod[];
  providers: ReportGroup[];
  clients: ReportGroup[];
  tiers: ReportGroup[];
  models: ReportModel[];
  unpriced: UnpricedEntry[];
  /** Usage priced at a matched or custom rate, for the estimate note. */
  matchedTokens: number;
  customTokens: number;
  /** Filter choices from the whole range, ignoring the current filters. */
  providerOptions: ReportGroup[];
  clientOptions: ReportGroup[];
}

function group<K>(map: Map<K, UsageAmounts>, key: K): UsageAmounts {
  let amounts = map.get(key);
  if (!amounts) { amounts = emptyAmounts(); map.set(key, amounts); }
  return amounts;
}

/**
 * The chart's period grid: every period at `grain` from the one containing
 * `from` up to the one containing `to - 1`, or none when there would be more
 * than the chart can show. `bounds` is what the grid depends on, so callers
 * can key work to the grid rather than to a clock that moves every minute.
 */
export function periodGrid(from: number, to: number, grain: UsageReportGrain): { first: number; end: number; starts: number[] } {
  const starts: number[] = [];
  let start = periodStart(from, grain);
  const first = start;
  while (start < to) {
    if (starts.length >= MAX_CHART_PERIODS) return { first, end: first, starts: [] };
    starts.push(start);
    start = nextPeriod(start, grain);
  }
  return { first, end: start, starts };
}

/** Sums for one set of priced rows. Built once per rows, filters and period
 * grid, then merged with other sets without touching their rows again. */
export interface UsageAggregate {
  totals: UsageAmounts;
  byProvider: Map<string, UsageAmounts>;
  byClient: Map<string, UsageAmounts>;
  byTier: Map<string, UsageAmounts>;
  byModel: Map<string, ReportModel>;
  optionProviders: Map<string, UsageAmounts>;
  optionClients: Map<string, UsageAmounts>;
  /** Keyed by period start; only periods with usage. */
  periods: Map<number, { amounts: UsageAmounts; byProvider: Map<string, UsageAmounts> }>;
  matchedTokens: number;
  customTokens: number;
  clients: Map<string, ClientInfo>;
}

/** A single pass over priced rows fills every section. */
export function aggregateUsage(priced: PricedRows, options: { filters: UsageFilters; grain: UsageReportGrain; grid: { first: number; end: number; starts: number[] } }): UsageAggregate {
  const { filters, grain, grid } = options;
  const result: UsageAggregate = {
    totals: emptyAmounts(), byProvider: new Map(), byClient: new Map(), byTier: new Map(), byModel: new Map(),
    optionProviders: new Map(), optionClients: new Map(), periods: new Map(), matchedTokens: 0, customTokens: 0, clients: priced.clients,
  };
  const charted = grid.starts.length > 0;
  // Period keys repeat for every row in a bucket; cache the last lookup.
  let lastAt = Number.NaN;
  let lastStart: number | null = null;
  for (const row of priced.rows) {
    addAmounts(group(result.optionProviders, row.provider), row.amounts);
    addAmounts(group(result.optionClients, row.clientId), row.amounts);
    if (filters.provider && row.provider !== filters.provider) continue;
    if (filters.client && row.clientId !== filters.client) continue;
    addAmounts(result.totals, row.amounts);
    addAmounts(group(result.byProvider, row.provider), row.amounts);
    addAmounts(group(result.byClient, row.clientId), row.amounts);
    addAmounts(group(result.byTier, row.tier), row.amounts);
    let model = result.byModel.get(row.rate.key);
    if (!model) { model = { provider: row.provider, model: row.model, tier: row.tier, rate: row.rate, amounts: emptyAmounts() }; result.byModel.set(row.rate.key, model); }
    addAmounts(model.amounts, row.amounts);
    if (row.rate.kind === "matched") result.matchedTokens += row.amounts.pricedTokens;
    if (row.rate.kind === "custom") result.customTokens += row.amounts.pricedTokens;
    if (!charted) continue;
    if (row.at !== lastAt) {
      lastAt = row.at;
      lastStart = row.at >= grid.first && row.at < grid.end ? periodStart(row.at, grain) : null;
    }
    if (lastStart === null) continue;
    let period = result.periods.get(lastStart);
    if (!period) { period = { amounts: emptyAmounts(), byProvider: new Map() }; result.periods.set(lastStart, period); }
    addAmounts(period.amounts, row.amounts);
    addAmounts(group(period.byProvider, row.provider), row.amounts);
  }
  return result;
}

function mergeGroups<K>(target: Map<K, UsageAmounts>, source: Map<K, UsageAmounts>): void {
  for (const [key, amounts] of source) addAmounts(group(target, key), amounts);
}

/** Combines aggregates into the report. Inputs are left unchanged, so a
 * memoized aggregate of the index can be reused with fresh history. */
export function finishUsageReport(parts: UsageAggregate[], grid: { starts: number[] }, grain: UsageReportGrain): UsageReport {
  const totals = emptyAmounts();
  const byProvider = new Map<string, UsageAmounts>();
  const byClient = new Map<string, UsageAmounts>();
  const byTier = new Map<string, UsageAmounts>();
  const byModel = new Map<string, ReportModel>();
  const optionProviders = new Map<string, UsageAmounts>();
  const optionClients = new Map<string, UsageAmounts>();
  const labels = new Map<string, string>();
  let matchedTokens = 0;
  let customTokens = 0;
  const periods: ReportPeriod[] = grid.starts.map((start) => ({ start, end: nextPeriod(start, grain), amounts: emptyAmounts(), byProvider: new Map() }));
  const periodIndex = new Map(periods.map((period) => [period.start, period]));
  for (const part of parts) {
    addAmounts(totals, part.totals);
    mergeGroups(byProvider, part.byProvider);
    mergeGroups(byClient, part.byClient);
    mergeGroups(byTier, part.byTier);
    mergeGroups(optionProviders, part.optionProviders);
    mergeGroups(optionClients, part.optionClients);
    for (const [key, model] of part.byModel) {
      const existing = byModel.get(key);
      if (existing) addAmounts(existing.amounts, model.amounts);
      else byModel.set(key, { ...model, amounts: addAmounts(emptyAmounts(), model.amounts) });
    }
    for (const [start, source] of part.periods) {
      const period = periodIndex.get(start);
      if (!period) continue;
      addAmounts(period.amounts, source.amounts);
      mergeGroups(period.byProvider, source.byProvider);
    }
    for (const [id, info] of part.clients) if (!labels.has(id)) labels.set(id, info.label);
    matchedTokens += part.matchedTokens;
    customTokens += part.customTokens;
  }
  const clientLabel = (id: string) => labels.get(id) ?? id;
  const byCost = (left: { amounts: UsageAmounts }, right: { amounts: UsageAmounts }) => right.amounts.cost - left.amounts.cost || right.amounts.total - left.amounts.total;
  const models = [...byModel.values()].sort(byCost);
  return {
    totals, periods,
    providers: [...byProvider].map(([id, amounts]) => ({ id, label: providerLabel(id), amounts })).sort((a, b) => compareProviders(a.id, b.id)),
    clients: [...byClient].map(([id, amounts]) => ({ id, label: clientLabel(id), amounts })).sort(byCost),
    tiers: [...byTier].map(([id, amounts]) => ({ id, label: tierLabel(id), amounts })).sort(byCost),
    models,
    unpriced: models.filter((model) => model.amounts.unpricedTokens > 0).map((model) => ({
      provider: model.provider, model: model.model, tier: model.tier, key: model.rate.key,
      reason: model.rate.reason ?? "No published rate", tokens: model.amounts.unpricedTokens, requests: model.amounts.requests,
    })),
    matchedTokens, customTokens,
    providerOptions: [...optionProviders].map(([id, amounts]) => ({ id, label: providerLabel(id), amounts })).sort((a, b) => compareProviders(a.id, b.id)),
    clientOptions: [...optionClients].map(([id, amounts]) => ({ id, label: clientLabel(id), amounts })).sort(byCost),
  };
}

/** Earliest and latest row across priced sets. */
export function pricedSpan(parts: PricedRows[]): { earliest: number | null; latest: number | null } {
  let earliest: number | null = null;
  let latest: number | null = null;
  for (const part of parts) {
    if (part.earliest !== null && (earliest === null || part.earliest < earliest)) earliest = part.earliest;
    if (part.latest !== null && (latest === null || part.latest > latest)) latest = part.latest;
  }
  return { earliest, latest };
}
