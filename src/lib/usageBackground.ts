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
  if (!persistTimer) return;
  clearTimeout(persistTimer);
  persist();
}
