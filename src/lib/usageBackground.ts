import { loadStored, storeValue } from "./storage";

/**
 * Dated usage of Mythra's background helpers (thread titles, run and check
 * discovery, preference learning), kept for the Usage page.
 *
 * Those helpers run Claude with `--no-session-persistence`, Codex with
 * `--ephemeral`, or OpenRouter / LM Studio over HTTP, so no transcript or
 * rollout ever holds their usage and the usage index can't see it. Mythra's
 * dated history can't supply it either: it files helper tokens in the same
 * (day, provider, model) bucket as chat tokens, which the index already
 * counts. So each accepted helper execution is also written here, in the
 * index's 15-minute UTC buckets, and the page adds exactly these rows.
 *
 * Recording began with this store; helper usage from before it can't be told
 * apart from chat usage and is not shown.
 */
export const USAGE_BACKGROUND_KEY = "kiwi.usageBackground";

const BUCKET_MS = 900_000;
const MAX_ROWS = 10_000;
const PERSIST_DELAY_MS = 1_000;

export interface BackgroundUsageRow {
  /** Epoch ms: start of the 15-minute UTC bucket. */
  at: number;
  provider: string;
  model: string;
  /** Normalized service tier, or "" when none was reported or requested. */
  tier: string;
  uncachedInput: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
  reasoningOutput: number;
  requests: number;
}

type PersistedRow = [at: number, provider: string, model: string, tier: string, uncached: number, cacheRead: number, cacheWrite5m: number, cacheWrite1h: number, output: number, reasoning: number, requests: number];
interface PersistedBackgroundUsage { schemaVersion: 1; rows: PersistedRow[] }

const listeners = new Set<() => void>();
let rows: Map<string, BackgroundUsageRow> | null = null;
let revision = 0;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

const count = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const rowKey = (row: Pick<BackgroundUsageRow, "at" | "provider" | "model" | "tier">) => `${row.at}\0${row.provider}\0${row.model}\0${row.tier}`;

function parse(raw: unknown): Map<string, BackgroundUsageRow> {
  const result = new Map<string, BackgroundUsageRow>();
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Partial<PersistedBackgroundUsage> : null;
  if (value?.schemaVersion !== 1 || !Array.isArray(value.rows)) return result;
  for (const entry of value.rows.slice(-MAX_ROWS)) {
    if (!Array.isArray(entry) || entry.length !== 11) continue;
    const [at, provider, model, tier, ...numbers] = entry as unknown[];
    const parsed = numbers.map(count);
    if (count(at) === null || (at as number) % BUCKET_MS !== 0 || typeof provider !== "string" || !provider || provider.length > 80
      || typeof model !== "string" || model.length > 200 || typeof tier !== "string" || tier.length > 32 || parsed.includes(null)) continue;
    const [uncachedInput, cacheRead, cacheWrite5m, cacheWrite1h, output, reasoningOutput, requests] = parsed as number[];
    const row: BackgroundUsageRow = { at: at as number, provider, model, tier, uncachedInput, cacheRead, cacheWrite5m, cacheWrite1h, output, reasoningOutput, requests };
    const key = rowKey(row);
    const existing = result.get(key);
    result.set(key, existing ? add(existing, row) : row);
  }
  return result;
}

function add(target: BackgroundUsageRow, source: BackgroundUsageRow): BackgroundUsageRow {
  target.uncachedInput += source.uncachedInput;
  target.cacheRead += source.cacheRead;
  target.cacheWrite5m += source.cacheWrite5m;
  target.cacheWrite1h += source.cacheWrite1h;
  target.output += source.output;
  target.reasoningOutput += source.reasoningOutput;
  target.requests += source.requests;
  return target;
}

function state(): Map<string, BackgroundUsageRow> {
  rows ??= parse(loadStored<unknown>(USAGE_BACKGROUND_KEY, null));
  return rows;
}

function persist(): void {
  persistTimer = null;
  const current = state();
  const ordered = [...current.values()].sort((left, right) => left.at - right.at);
  // Oldest buckets go first once the cap is reached.
  for (const row of ordered.slice(0, Math.max(0, ordered.length - MAX_ROWS))) current.delete(rowKey(row));
  storeValue<PersistedBackgroundUsage>(USAGE_BACKGROUND_KEY, {
    schemaVersion: 1,
    rows: ordered.slice(-MAX_ROWS).map((row) => [row.at, row.provider, row.model, row.tier, row.uncachedInput, row.cacheRead,
      row.cacheWrite5m, row.cacheWrite1h, row.output, row.reasoningOutput, row.requests]),
  });
}

/** Adds one accepted helper execution. Token counts are the parts the helper
 * reported; unreported parts stay zero rather than being guessed. */
export function recordBackgroundUsageRow(entry: Omit<BackgroundUsageRow, "at" | "requests"> & { at?: number }): void {
  const at = Math.floor((entry.at ?? Date.now()) / BUCKET_MS) * BUCKET_MS;
  const row: BackgroundUsageRow = {
    ...entry, at, provider: entry.provider.slice(0, 80), model: entry.model.trim().slice(0, 200), tier: entry.tier.slice(0, 32), requests: 1,
  };
  const current = state();
  const key = rowKey(row);
  const existing = current.get(key);
  current.set(key, existing ? add(existing, row) : row);
  revision += 1;
  if (!persistTimer) persistTimer = setTimeout(persist, PERSIST_DELAY_MS);
  for (const listener of listeners) listener();
}

/** Every recorded bucket, in no particular order. */
export function backgroundUsageRows(): Iterable<BackgroundUsageRow> {
  return state().values();
}

export function backgroundUsageRevision(): number { return revision; }

export function subscribeBackgroundUsageRows(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Writes a pending change now (before the app exits). */
export function flushBackgroundUsageRows(): void {
  if (receiptTimer) {
    clearTimeout(receiptTimer);
    persistReceipts();
  }
  if (!persistTimer) return;
  clearTimeout(persistTimer);
  persist();
}

// ---------------------------------------------------------------------------
// OpenRouter charges

/**
 * What OpenRouter said each response cost (`usage.cost`), dated in the same
 * 15-minute UTC buckets, so the Usage page can show the charge instead of an
 * estimate. Two sources, kept apart because they pair with different rows:
 * - "chat": receipts from Mythra's OpenRouter relay. They carry no model, so
 *   the page pairs them with Mythra's OpenRouter rows in the usage index by
 *   time alone.
 * - "helper": background helpers that call OpenRouter directly. They use the
 *   same bucket, model and tier as the helper's `kiwi.usageBackground` row.
 * Dating began with this store; earlier receipts survive only as the ledger's
 * undated all-time total.
 */
export const USAGE_RECEIPTS_KEY = "kiwi.usageReceipts";

export interface OpenRouterReceiptRow {
  /** Epoch ms: start of the 15-minute UTC bucket. */
  at: number;
  source: "chat" | "helper";
  /** Empty for relay receipts, which don't name the model. */
  model: string;
  tier: string;
  /** USD OpenRouter reported for these requests. */
  cost: number;
  requests: number;
}

type PersistedReceipt = [at: number, source: "chat" | "helper", model: string, tier: string, cost: number, requests: number];
interface PersistedReceipts { schemaVersion: 1; rows: PersistedReceipt[] }

const receiptListeners = new Set<() => void>();
let receipts: Map<string, OpenRouterReceiptRow> | null = null;
let receiptRevision = 0;
let receiptTimer: ReturnType<typeof setTimeout> | null = null;
const receiptKey = (row: Pick<OpenRouterReceiptRow, "at" | "source" | "model" | "tier">) => `${row.at}\0${row.source}\0${row.model}\0${row.tier}`;

function parseReceipts(raw: unknown): Map<string, OpenRouterReceiptRow> {
  const result = new Map<string, OpenRouterReceiptRow>();
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Partial<PersistedReceipts> : null;
  if (value?.schemaVersion !== 1 || !Array.isArray(value.rows)) return result;
  for (const entry of value.rows.slice(-MAX_ROWS)) {
    if (!Array.isArray(entry) || entry.length !== 6) continue;
    const [at, source, model, tier, cost, requests] = entry as unknown[];
    if (count(at) === null || (at as number) % BUCKET_MS !== 0 || (source !== "chat" && source !== "helper")
      || typeof model !== "string" || model.length > 200 || typeof tier !== "string" || tier.length > 32
      || count(cost) === null || count(requests) === null || !(requests as number)) continue;
    const row: OpenRouterReceiptRow = { at: at as number, source, model, tier, cost: cost as number, requests: requests as number };
    const key = receiptKey(row);
    const existing = result.get(key);
    if (existing) { existing.cost += row.cost; existing.requests += row.requests; } else result.set(key, row);
  }
  return result;
}

function receiptState(): Map<string, OpenRouterReceiptRow> {
  receipts ??= parseReceipts(loadStored<unknown>(USAGE_RECEIPTS_KEY, null));
  return receipts;
}

function persistReceipts(): void {
  receiptTimer = null;
  const current = receiptState();
  const ordered = [...current.values()].sort((left, right) => left.at - right.at);
  for (const row of ordered.slice(0, Math.max(0, ordered.length - MAX_ROWS))) current.delete(receiptKey(row));
  storeValue<PersistedReceipts>(USAGE_RECEIPTS_KEY, {
    schemaVersion: 1,
    rows: ordered.slice(-MAX_ROWS).map((row) => [row.at, row.source, row.model, row.tier, row.cost, row.requests]),
  });
}

/** Adds one response's OpenRouter charge. Callers deduplicate receipts. */
export function recordOpenRouterReceipt(entry: { at?: number; source: "chat" | "helper"; model?: string; tier?: string; cost: number }): void {
  if (!Number.isFinite(entry.cost) || entry.cost < 0) return;
  const row: OpenRouterReceiptRow = {
    at: Math.floor((entry.at ?? Date.now()) / BUCKET_MS) * BUCKET_MS, source: entry.source,
    model: (entry.model ?? "").trim().slice(0, 200), tier: (entry.tier ?? "").slice(0, 32), cost: entry.cost, requests: 1,
  };
  const current = receiptState();
  const key = receiptKey(row);
  const existing = current.get(key);
  if (existing) { existing.cost += row.cost; existing.requests += 1; } else current.set(key, row);
  receiptRevision += 1;
  if (!receiptTimer) receiptTimer = setTimeout(persistReceipts, PERSIST_DELAY_MS);
  for (const listener of receiptListeners) listener();
}

/** Every dated OpenRouter receipt bucket, in no particular order. */
export function openRouterReceiptRows(): Iterable<OpenRouterReceiptRow> {
  return receiptState().values();
}

export function openRouterReceiptsRevision(): number { return receiptRevision; }

export function subscribeOpenRouterReceipts(listener: () => void): () => void {
  receiptListeners.add(listener);
  return () => { receiptListeners.delete(listener); };
}
