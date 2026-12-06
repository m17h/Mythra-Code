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
 *
 * A helper that calls OpenRouter directly gets the charge (`usage.cost`) in
 * the same response as its tokens, so a charged execution is kept in its own
 * row with that charge (`cost`), apart from executions with no charge. Each
 * charge then covers exactly the tokens it paid for.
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
  /** USD OpenRouter charged for every request in this row; null when none
   * of them reported a charge (those are estimated). Rows never mix the two. */
  cost: number | null;
}

/** Unbilled rows have 11 entries; billed rows add the charge as a 12th. */
type PersistedRow = [at: number, provider: string, model: string, tier: string, uncached: number, cacheRead: number, cacheWrite5m: number, cacheWrite1h: number, output: number, reasoning: number, requests: number, cost?: number];
interface PersistedBackgroundUsage { schemaVersion: 1; rows: PersistedRow[] }

const listeners = new Set<() => void>();
let rows: Map<string, BackgroundUsageRow> | null = null;
let revision = 0;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

const count = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const rowKey = (row: Pick<BackgroundUsageRow, "at" | "provider" | "model" | "tier" | "cost">) => `${row.at}\0${row.provider}\0${row.model}\0${row.tier}\0${row.cost === null ? "" : "billed"}`;

function parse(raw: unknown): Map<string, BackgroundUsageRow> {
  const result = new Map<string, BackgroundUsageRow>();
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Partial<PersistedBackgroundUsage> : null;
  if (value?.schemaVersion !== 1 || !Array.isArray(value.rows)) return result;
  for (const entry of value.rows.slice(-MAX_ROWS)) {
    if (!Array.isArray(entry) || (entry.length !== 11 && entry.length !== 12)) continue;
    const [at, provider, model, tier, ...numbers] = entry as unknown[];
    const parsed = numbers.map(count);
    if (count(at) === null || (at as number) % BUCKET_MS !== 0 || typeof provider !== "string" || !provider || provider.length > 80
      || typeof model !== "string" || model.length > 200 || typeof tier !== "string" || tier.length > 32 || parsed.includes(null)) continue;
    const [uncachedInput, cacheRead, cacheWrite5m, cacheWrite1h, output, reasoningOutput, requests, cost] = parsed as number[];
    const row: BackgroundUsageRow = { at: at as number, provider, model, tier, uncachedInput, cacheRead, cacheWrite5m, cacheWrite1h, output, reasoningOutput, requests, cost: cost ?? null };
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
  if (target.cost !== null && source.cost !== null) target.cost += source.cost;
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
    rows: ordered.slice(-MAX_ROWS).map((row): PersistedRow => {
      const entry: PersistedRow = [row.at, row.provider, row.model, row.tier, row.uncachedInput, row.cacheRead,
        row.cacheWrite5m, row.cacheWrite1h, row.output, row.reasoningOutput, row.requests];
      if (row.cost !== null) entry.push(row.cost);
      return entry;
    }),
  });
}

/** Adds one accepted helper execution. Token counts are the parts the helper
 * reported; unreported parts stay zero rather than being guessed. `cost` is
 * OpenRouter's charge for it, when one was reported (with or without tokens). */
export function recordBackgroundUsageRow(entry: Omit<BackgroundUsageRow, "at" | "requests" | "cost"> & { at?: number; cost?: number | null }): void {
  const at = Math.floor((entry.at ?? Date.now()) / BUCKET_MS) * BUCKET_MS;
  const cost = typeof entry.cost === "number" && Number.isFinite(entry.cost) && entry.cost >= 0 ? entry.cost : null;
  const row: BackgroundUsageRow = {
    ...entry, at, provider: entry.provider.slice(0, 80), model: entry.model.trim().slice(0, 200), tier: entry.tier.slice(0, 32), requests: 1, cost,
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
// OpenRouter charges for chat

/**
 * What OpenRouter said each chat response cost (`usage.cost`), as Mythra's
 * OpenRouter relay saw it, dated in the usage index's 15-minute UTC buckets
 * so the Usage page can show the charge instead of an estimate. The relay's
 * receipt names no model, and its response id is not in the usage index, so
 * the page pairs these charges with Mythra's OpenRouter index rows by time
 * (`withOpenRouterCharges`). Helper charges live on their own helper rows.
 *
 * Charges are kept from `keptFrom`: the store's start (earlier charges
 * survive only as the ledger's undated all-time total), moved forward past
 * any buckets dropped once the store is full. The page names that date for
 * requests older than it instead of silently showing estimates.
 */
export const USAGE_RECEIPTS_KEY = "kiwi.usageReceipts";

export interface OpenRouterReceiptRow {
  /** Epoch ms: start of the 15-minute UTC bucket. */
  at: number;
  /** USD OpenRouter reported for these requests. */
  cost: number;
  requests: number;
}

type PersistedReceipt = [at: number, cost: number, requests: number];
interface PersistedReceipts { schemaVersion: 2; keptFrom: number; rows: PersistedReceipt[] }
interface ReceiptState { rows: Map<number, OpenRouterReceiptRow>; keptFrom: number }

const receiptListeners = new Set<() => void>();
let receipts: ReceiptState | null = null;
let receiptRevision = 0;
let receiptTimer: ReturnType<typeof setTimeout> | null = null;
const bucketOf = (at: number) => Math.floor(at / BUCKET_MS) * BUCKET_MS;

function parseReceipts(raw: unknown, now: number): ReceiptState {
  const rows = new Map<number, OpenRouterReceiptRow>();
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  const keep = (at: unknown, cost: unknown, requests: unknown) => {
    if (count(at) === null || (at as number) % BUCKET_MS !== 0 || count(cost) === null || count(requests) === null || !(requests as number)) return;
    const existing = rows.get(at as number);
    if (existing) { existing.cost += cost as number; existing.requests += requests as number; }
    else rows.set(at as number, { at: at as number, cost: cost as number, requests: requests as number });
  };
  if (value?.schemaVersion === 2 && Array.isArray(value.rows)) {
    for (const entry of value.rows.slice(-MAX_ROWS)) if (Array.isArray(entry) && entry.length === 3) keep(entry[0], entry[1], entry[2]);
    const keptFrom = count(value.keptFrom);
    const earliest = Math.min(...rows.keys());
    return { rows, keptFrom: keptFrom !== null ? keptFrom : rows.size ? earliest : bucketOf(now) };
  }
  // Development builds stored relay ("chat") and helper rows together.
  if (value?.schemaVersion === 1 && Array.isArray(value.rows)) {
    for (const entry of value.rows.slice(-MAX_ROWS)) if (Array.isArray(entry) && entry.length === 6 && entry[1] === "chat") keep(entry[0], entry[4], entry[5]);
  }
  return { rows, keptFrom: rows.size ? Math.min(...rows.keys()) : bucketOf(now) };
}

function receiptState(): ReceiptState {
  receipts ??= parseReceipts(loadStored<unknown>(USAGE_RECEIPTS_KEY, null), Date.now());
  return receipts;
}

function persistReceipts(): void {
  receiptTimer = null;
  const current = receiptState();
  const ordered = [...current.rows.values()].sort((left, right) => left.at - right.at);
  // Oldest buckets go first once the cap is reached; their requests fall
  // before `keptFrom`, which the page discloses.
  const dropped = ordered.slice(0, Math.max(0, ordered.length - MAX_ROWS));
  for (const row of dropped) {
    current.rows.delete(row.at);
    current.keptFrom = Math.max(current.keptFrom, row.at + BUCKET_MS);
  }
  if (dropped.length) {
    receiptRevision += 1;
    for (const listener of receiptListeners) listener();
  }
  storeValue<PersistedReceipts>(USAGE_RECEIPTS_KEY, {
    schemaVersion: 2, keptFrom: current.keptFrom,
    rows: ordered.slice(-MAX_ROWS).map((row) => [row.at, row.cost, row.requests]),
  });
}

/** Adds one relay response's OpenRouter charge. Callers deduplicate receipts. */
export function recordOpenRouterReceipt(entry: { at?: number; cost: number }): void {
  if (!Number.isFinite(entry.cost) || entry.cost < 0) return;
  const at = bucketOf(entry.at ?? Date.now());
  const current = receiptState();
  const existing = current.rows.get(at);
  if (existing) { existing.cost += entry.cost; existing.requests += 1; } else current.rows.set(at, { at, cost: entry.cost, requests: 1 });
  current.keptFrom = Math.min(current.keptFrom, at);
  receiptRevision += 1;
  if (!receiptTimer) receiptTimer = setTimeout(persistReceipts, PERSIST_DELAY_MS);
  for (const listener of receiptListeners) listener();
}

/** Every dated relay charge bucket, in no particular order. */
export function openRouterReceiptRows(): Iterable<OpenRouterReceiptRow> {
  return receiptState().rows.values();
}

/** Start of the time relay charges are kept for (epoch ms, bucket-aligned). */
export function openRouterReceiptsKeptFrom(): number {
  return receiptState().keptFrom;
}

export function openRouterReceiptsRevision(): number { return receiptRevision; }

export function subscribeOpenRouterReceipts(listener: () => void): () => void {
  receiptListeners.add(listener);
  return () => { receiptListeners.delete(listener); };
}
