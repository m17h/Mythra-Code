import type { Provider } from "../types";
import { claudeCanonicalModel, pricingForModel, pricingForServiceTier, withClaudeHourCacheRate, type ModelPricing } from "./usageLedger";
import type { BackgroundUsageRow } from "./usageBackground";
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
 * - Cursor has no transcript here, so its dated `kiwi.usageHistory` day
 *   buckets are added (helpers included; its background rows are skipped).
 *   Other history buckets mix chat and helper tokens and are left out, as is
 *   "unknown"-provider history and undated legacy ledger totals.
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
}

// ---------------------------------------------------------------------------
// Labels

const PROVIDER_ALIASES: Record<string, string> = {
  anthropic: "claude", "claude-code": "claude",
  lmstudio_openkiwi: "lmstudio", "openkiwi-lmstudio": "lmstudio", "lm-studio": "lmstudio",
};
const PROVIDER_LABELS: Record<string, string> = {
  claude: "Claude", openai: "OpenAI", openrouter: "OpenRouter", lmstudio: "LM Studio", cursor: "Cursor",
  ollama: "Ollama", azure: "Azure OpenAI", oss: "Local (oss)", unknown: "Unknown provider",
};
/** Fixed series slot per provider, so colour follows the entity, never its rank. */
const PROVIDER_ORDER = ["claude", "openai", "openrouter", "cursor", "lmstudio"];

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
  const index = PROVIDER_ORDER.indexOf(provider);
  return index < 0 ? 6 : index + 1;
}

export function compareProviders(left: string, right: string): number {
  return providerSlot(left) - providerSlot(right) || left.localeCompare(right);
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

export type RateKind = "automatic" | "matched" | "custom" | "local" | "none";

export interface ResolvedRate {
  /** Override key for this model and tier (`priceKey`). */
  key: string;
  kind: RateKind;
  pricing?: ModelPricing;
  /** Set when the rate is another id's (an alias or a vendor-prefixed name). */
  matchedModel?: string;
  /** Why there is no rate. */
  reason?: string;
}

const normalizedTier = normalizedPriceTier;

const KNOWN_PRICING_PROVIDERS = new Set<Provider>(["openai", "claude", "openrouter", "cursor"]);

/** Where a model's rate can be looked up: its own provider's exact id first,
 * then the vendor its id names (OpenRouter's `anthropic/claude-…`, an unknown
 * Codex provider serving `gpt-…`). A variant suffix (OpenRouter's `:free`,
 * `:nitro`, `:floor`, `:online`, …) changes what a request costs, and none is
 * known to bill at the base model's rate, so a variant is priced only by its
 * own exact rate and otherwise stays unpriced. */
function candidates(provider: string, model: string): Array<{ provider: Provider; model: string }> {
  const list: Array<{ provider: Provider; model: string }> = [];
  if (KNOWN_PRICING_PROVIDERS.has(provider as Provider)) list.push({ provider: provider as Provider, model });
  const [vendor, name] = model.includes("/") ? [model.slice(0, model.indexOf("/")).toLowerCase(), model.slice(model.indexOf("/") + 1)] : ["", model];
  if (name.includes(":")) return list;
  if (vendor === "anthropic" || /^claude-/.test(name)) list.push({ provider: "claude", model: claudeCanonicalModel(name.replace(/(\d)\.(\d)/g, "$1-$2")) });
  if (vendor === "openai" || /^(gpt-|o\d)/.test(name)) list.push({ provider: "openai", model: name });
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
  if (!model) return { key, kind: "none", reason: "Model not reported" };
  if (model === "unattributed" || model === "<synthetic>") return { key, kind: "none", reason: "Model not attributable" };
  if (provider === "cursor" && model.trim().toLowerCase() === "auto") return { key, kind: "none", reason: "Auto doesn’t report which model served it" };
  const options = candidates(provider, model);
  for (const [index, candidate] of options.entries()) {
    const pricing = lookup(candidate.provider, candidate.model, tier);
    if (pricing) return { key, kind: index === 0 && candidate.model === model && candidate.provider === provider ? "automatic" : "matched", pricing, ...(index > 0 || candidate.model !== model ? { matchedModel: candidate.model } : {}) };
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
}

export function emptyAmounts(): UsageAmounts {
  return {
    uncachedInput: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0, reasoningOutput: 0, total: 0, requests: 0, sessionHours: 0,
    cost: 0, inputCost: 0, cacheReadCost: 0, cacheWriteCost: 0, outputCost: 0, pricedTokens: 0, unpricedTokens: 0, cacheSavings: 0,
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

function amountsFor(row: UsageSourceRow, pricing: ModelPricing | undefined): UsageAmounts {
  const cacheWrite = row.cacheWrite5m + row.cacheWrite1h;
  const total = row.uncachedInput + row.cacheRead + cacheWrite + row.output;
  const amounts: UsageAmounts = {
    ...emptyAmounts(), uncachedInput: row.uncachedInput, cacheRead: row.cacheRead, cacheWrite, cacheWrite1h: row.cacheWrite1h,
    output: row.output, reasoningOutput: Math.min(row.output, row.reasoningOutput), total, requests: row.requests, sessionHours: row.sessions,
  };
  if (!pricing) {
    amounts.unpricedTokens = total;
    return amounts;
  }
  const input = pricing.inputPerMillion;
  const read = pricing.cachedInputPerMillion ?? input;
  const write = pricing.cacheWriteInputPerMillion ?? input;
  const hour = pricing.cacheWrite1hInputPerMillion ?? write;
  amounts.inputCost = row.uncachedInput * input / 1e6;
  amounts.cacheReadCost = row.cacheRead * read / 1e6;
  amounts.cacheWriteCost = (row.cacheWrite5m * write + row.cacheWrite1h * hour) / 1e6;
  amounts.outputCost = row.output * pricing.outputPerMillion / 1e6;
  amounts.cost = amounts.inputCost + amounts.cacheReadCost + amounts.cacheWriteCost + amounts.outputCost;
  amounts.cacheSavings = Math.max(0, row.cacheRead * (input - read) / 1e6);
  amounts.pricedTokens = total;
  return amounts;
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
    });
  }
  return result;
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
