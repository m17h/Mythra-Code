import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/**
 * Typed client for the on-disk usage index (`src-tauri/src/usage_index.rs`).
 * The backend reads every Claude Code transcript and Codex rollout on this
 * device, dedupes API responses and aggregates them to 15-minute UTC buckets
 * (every real time-zone offset is a multiple of 15 minutes, so each bucket
 * falls wholly inside one local hour, day, week and month). Outside the
 * desktop app (a plain browser, the dev preview) every call resolves to an
 * empty, idle result instead of throwing.
 */

export const USAGE_INDEX_PROGRESS_EVENT = "usage-index-progress";

export type UsageIndexState = "scanning" | "idle" | "error";

export interface UsageIndexSource {
  id: "claude" | "codex" | "mythra-codex" | string;
  path: string;
  files: number;
  present: boolean;
}

export interface UsageIndexStatus {
  state: UsageIndexState;
  filesDone: number;
  filesTotal: number;
  /** Epoch ms of the last finished scan. */
  lastScanAt: number | null;
  earliestAt: number | null;
  latestAt: number | null;
  records: number;
  skippedFiles: number;
  sources: UsageIndexSource[];
  error?: string;
}

export interface UsageIndexProgress {
  state: UsageIndexState;
  filesDone: number;
  filesTotal: number;
  recordsAdded: number;
  error?: string;
}

/** One 15-minute UTC bucket of one provider/model/client/tier. `hour` is the
 * bucket's start (epoch ms; the name predates 15-minute buckets). Token fields are disjoint:
 * uncachedInput + cacheRead + cacheWrite5m + cacheWrite1h + output = total.
 * `reasoningOutput` is already inside `output` (informational only). */
export interface UsageIndexRow {
  hour: number;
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

export const EMPTY_USAGE_INDEX_STATUS: UsageIndexStatus = {
  state: "idle", filesDone: 0, filesTotal: 0, lastScanAt: null, earliestAt: null, latestAt: null,
  records: 0, skippedFiles: 0, sources: [],
};

const finite = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
const nullableTime = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
const text = (value: unknown, max = 200): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
const state = (value: unknown): UsageIndexState => (value === "scanning" || value === "error" ? value : "idle");

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function parseUsageIndexStatus(raw: unknown): UsageIndexStatus {
  const value = object(raw);
  if (!value) return EMPTY_USAGE_INDEX_STATUS;
  const sources = Array.isArray(value.sources) ? value.sources.flatMap((entry) => {
    const source = object(entry);
    return source ? [{ id: text(source.id, 40), path: text(source.path, 1000), files: finite(source.files), present: source.present === true }] : [];
  }) : [];
  const error = text(value.error, 600);
  return {
    state: state(value.state), filesDone: finite(value.filesDone), filesTotal: finite(value.filesTotal),
    lastScanAt: nullableTime(value.lastScanAt), earliestAt: nullableTime(value.earliestAt), latestAt: nullableTime(value.latestAt),
    records: finite(value.records), skippedFiles: finite(value.skippedFiles), sources, ...(error ? { error } : {}),
  };
}

export function parseUsageIndexProgress(raw: unknown): UsageIndexProgress | null {
  const value = object(raw);
  if (!value) return null;
  const error = text(value.error, 600);
  return { state: state(value.state), filesDone: finite(value.filesDone), filesTotal: finite(value.filesTotal), recordsAdded: finite(value.recordsAdded), ...(error ? { error } : {}) };
}

export function parseUsageIndexRows(raw: unknown): UsageIndexRow[] {
  if (!Array.isArray(raw)) return [];
  const rows: UsageIndexRow[] = [];
  for (const entry of raw) {
    const value = object(entry);
    if (!value || typeof value.hour !== "number" || !Number.isFinite(value.hour)) continue;
    rows.push({
      hour: value.hour, provider: text(value.provider, 80).toLowerCase() || "unknown", model: text(value.model, 160),
      client: text(value.client, 120), tier: text(value.tier, 32).toLowerCase(),
      uncachedInput: finite(value.uncachedInput), cacheRead: finite(value.cacheRead), cacheWrite5m: finite(value.cacheWrite5m),
      cacheWrite1h: finite(value.cacheWrite1h), output: finite(value.output), reasoningOutput: finite(value.reasoningOutput),
      requests: finite(value.requests), sessions: finite(value.sessions),
    });
  }
  return rows;
}

/** Start (or continue) an incremental scan in the background. */
export async function scanUsageIndex(): Promise<UsageIndexStatus> {
  if (!isTauri()) return EMPTY_USAGE_INDEX_STATUS;
  return parseUsageIndexStatus(await invoke("usage_index_scan"));
}

export async function usageIndexStatus(): Promise<UsageIndexStatus> {
  if (!isTauri()) return EMPTY_USAGE_INDEX_STATUS;
  return parseUsageIndexStatus(await invoke("usage_index_status"));
}

/** Bucket width the page asks for. Local periods are only exact when buckets
 * are 15 minutes: a whole hour can straddle a half-hour time zone's midnight. */
export const USAGE_INDEX_BUCKET_MS = 900_000;

/** 15-minute rows between two instants (epoch ms); null means unbounded. */
export async function queryUsageIndex(fromMs: number | null, toMs: number | null): Promise<UsageIndexRow[]> {
  if (!isTauri()) return [];
  return parseUsageIndexRows(await invoke("usage_index_query", { fromMs, toMs, bucketMs: USAGE_INDEX_BUCKET_MS }));
}

/** Drop the index and scan everything again. */
export async function rebuildUsageIndex(): Promise<UsageIndexStatus> {
  if (!isTauri()) return EMPTY_USAGE_INDEX_STATUS;
  return parseUsageIndexStatus(await invoke("usage_index_rebuild"));
}

export async function onUsageIndexProgress(handler: (progress: UsageIndexProgress) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => undefined;
  return listen<unknown>(USAGE_INDEX_PROGRESS_EVENT, (event) => {
    const progress = parseUsageIndexProgress(event.payload);
    if (progress) handler(progress);
  });
}
