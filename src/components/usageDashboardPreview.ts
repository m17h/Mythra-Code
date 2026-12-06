import type { TokenUsageView } from "./StudioDock";
import type { UsagePageLimit } from "../lib/providerUsage";
import type { UsageIndexProgress, UsageIndexRow, UsageIndexStatus } from "../lib/usageIndex";
import type { BackgroundUsageRow, OpenRouterReceiptRow } from "../lib/usageBackground";
import { pricingForModel, type UsageAmounts, type UsageProvider } from "../lib/usageLedger";
import { addUsageToAmounts, emptyComponentAmounts, localDayKey, shiftDayKey, type UsageBucket, type UsageComponentAmounts } from "../lib/usageHistory";
import { combineUsageDetail, componentCost, summarizeUsageBuckets, type UsageDetail, type UsageRange } from "../lib/usageSummary";

/** What the dashboard reads. The live source is the device ledger. */
export interface UsageDashboardSource {
  detail: (range: UsageRange | null) => UsageDetail;
  reported: () => { cost: number; requests: number };
  /** Set only on synthetic data, so the page can say so. */
  preview?: boolean;
}

type Row = [daysAgo: number, provider: UsageProvider, model: string, input: number, cacheRead: number, cacheWrite: number, output: number, turns: number];
const ROWS: Row[] = [
  [3, "cursor", "auto", 900_000, 0, 0, 60_000, 6],
  [2, "claude", "claude-sonnet-5", 1_600_000, 1_200_000, 90_000, 70_000, 9],
  [16, "openrouter", "vendor/preview-model", 400_000, 0, 0, 40_000, 5],
];
// Five weeks of the two models people compare most, with a weekly rhythm,
// so the trend, week grouping and Compare view have something to show.
for (let daysAgo = 0; daysAgo < 35; daysAgo += 1) {
  const weekday = (35 - daysAgo) % 7;
  if (weekday === 5) continue;
  const load = 0.6 + ((daysAgo * 37) % 11) / 10;
  const scale = (value: number) => Math.round(value * load);
  if (daysAgo % 3 !== 1) ROWS.push([daysAgo, "claude", "claude-opus-5-5", scale(2_600_000), scale(2_100_000), scale(180_000), scale(120_000), Math.max(1, Math.round(9 * load))]);
  if (daysAgo % 4 !== 2) ROWS.push([daysAgo, "openai", "gpt-5.6-sol", scale(2_000_000), scale(1_400_000), scale(100_000), scale(150_000), Math.max(1, Math.round(11 * load))]);
}

/** Usage recorded before dated tracking began, known only as all-time
 * provider totals; "unknown" is usage that never had a provider label. */
const LEGACY: Array<[provider: UsageProvider, input: number, cacheRead: number, output: number, cost: number | null]> = [
  ["openai", 3_000_000, 2_200_000, 250_000, 9.4],
  ["claude", 1_800_000, 1_400_000, 130_000, 4.8],
  ["unknown", 200_000, 0, 20_000, null],
];

function ledgerAmounts(amounts: UsageComponentAmounts): UsageAmounts {
  return {
    inputTokens: amounts.uncachedInputTokens + amounts.cacheReadTokens + amounts.cacheWriteTokens,
    cachedInputTokens: amounts.cacheReadTokens, cacheWriteInputTokens: amounts.cacheWriteTokens,
    outputTokens: amounts.outputTokens, reasoningOutputTokens: amounts.reasoningOutputTokens, totalTokens: amounts.totalTokens,
    estimatedCost: componentCost(amounts), pricedTokens: amounts.pricedTokens, unpricedTokens: amounts.unpricedTokens,
  };
}

function addAmounts(target: UsageAmounts, source: UsageAmounts): UsageAmounts {
  // A caller can carry a provider label alongside these amounts. Iterating
  // its runtime keys would concatenate `undefined` onto that label and make
  // the preview show a second, unnamed provider row.
  for (const key of [
    "inputTokens", "cachedInputTokens", "cacheWriteInputTokens", "outputTokens", "reasoningOutputTokens",
    "totalTokens", "estimatedCost", "pricedTokens", "unpricedTokens",
  ] as const) target[key] += source[key];
  return target;
}

/**
 * Synthetic, in-memory usage for demonstrating the dashboard in a development
 * build. Nothing here reads or writes the usage ledger or history; costs use
 * the same rate lookup and component split as real recording.
 */
export function previewUsageSource(now = Date.now()): UsageDashboardSource {
  const today = localDayKey(now);
  const buckets: UsageBucket[] = ROWS.map(([daysAgo, provider, model, input, cacheRead, cacheWrite, output, turns]) => {
    const usage: TokenUsageView = {
      inputTokens: input, cachedInputTokens: cacheRead, cacheWriteInputTokens: cacheWrite, outputTokens: output,
      reasoningOutputTokens: Math.round(output * 0.3), totalTokens: input + output, contextWindow: null,
    };
    const pricing = provider === "cursor" || provider === "unknown" ? undefined : pricingForModel(provider, model);
    const bucket = { day: shiftDayKey(today, -daysAgo), provider, model, ...emptyComponentAmounts() };
    addUsageToAmounts(bucket, usage, pricing);
    bucket.turns = turns;
    bucket.modelTurns = turns;
    return bucket;
  });
  const startedDay = shiftDayKey(today, -35);
  return {
    preview: true,
    reported: () => ({ cost: 0.42, requests: 5 }),
    detail: (range) => {
      const summary = summarizeUsageBuckets(buckets, range, startedDay);
      if (range) return combineUsageDetail(summary, null);
      const providers = summary.providers.map((provider) => ({ provider: provider.provider, ...ledgerAmounts(provider) }));
      for (const [provider, input, cacheRead, output, cost] of LEGACY) {
        const legacy: UsageAmounts = {
          inputTokens: input, cachedInputTokens: cacheRead, cacheWriteInputTokens: 0, outputTokens: output, reasoningOutputTokens: 0,
          totalTokens: input + output, estimatedCost: cost ?? 0, pricedTokens: cost === null ? 0 : input + output, unpricedTokens: cost === null ? input + output : 0,
        };
        const existing = providers.find((item) => item.provider === provider);
        if (existing) addAmounts(existing, legacy);
        else providers.push({ provider, ...legacy });
      }
      const totals = providers.reduce((sum, item) => addAmounts(sum, item), ledgerAmounts(emptyComponentAmounts()));
      return combineUsageDetail(summary, { totals: { ...totals, threads: 0 }, providers });
    },
  };
}

// ---------------------------------------------------------------------------
// Usage page preview: synthetic index rows (every app on the device), a few
// Cursor history days, scan status and plan limits. Development builds only.

/** What the Usage page reads; the live source is the on-disk usage index. */
export interface UsagePageSource {
  preview?: boolean;
  scan: () => Promise<UsageIndexStatus>;
  status: () => Promise<UsageIndexStatus>;
  query: (fromMs: number | null, toMs: number | null) => Promise<UsageIndexRow[]>;
  rebuild: () => Promise<UsageIndexStatus>;
  onProgress: (handler: (progress: UsageIndexProgress) => void) => Promise<() => void>;
  /** Dated Mythra history (only history-only providers are used). */
  history: () => Iterable<UsageBucket>;
  /** Mythra's background-helper buckets, which no transcript holds. */
  background: () => Iterable<BackgroundUsageRow>;
  /** OpenRouter's reported charges for chat, dated (relay receipts). */
  receipts: () => Iterable<OpenRouterReceiptRow>;
  /** Start of the time relay charges are kept for; null when not tracked. */
  receiptsKeptFrom: () => number | null;
  /** All-time OpenRouter charges, including ones recorded before dating. */
  reported: () => { cost: number; requests: number };
  /** Preview plan limits; the live page takes them from the app. */
  limits?: UsagePageLimit[];
}

/** Deterministic noise in [0, 1). */
function noise(seed: number): number {
  const value = Math.sin(seed * 12.9898 + 78.233) * 43_758.5453;
  return value - Math.floor(value);
}

type Mix = [provider: string, model: string, client: string, tier: string, weight: number, perRequest: [uncached: number, read: number, write: number, output: number], hourShare: number];

/** 15-minute UTC buckets, as the index returns them: each hour's usage for a
 * mix lands in one of its four quarters. */
function previewRows(now: number): UsageIndexRow[] {
  const rows: UsageIndexRow[] = [];
  const hourMs = 3_600_000;
  const quarterMs = 900_000;
  const endHour = Math.floor(now / hourMs) * hourMs;
  const days = 240;
  for (let at = endHour - days * 24 * hourMs; at <= endHour; at += hourMs) {
    const date = new Date(at);
    const localHour = date.getHours();
    const weekday = date.getDay();
    if (localHour < 8 || localHour > 23) continue;
    const daysAgo = Math.floor((endHour - at) / (24 * hourMs));
    const seed = at / hourMs;
    // Quiet weekends, a busy stretch a few weeks back, slow growth over time.
    const activity = (weekday === 0 || weekday === 6 ? 0.35 : 1) * (0.55 + 0.45 * Math.sin(daysAgo / 11)) * (1.25 - daysAgo / days);
    if (noise(seed) > activity + 0.15) continue;
    const older = daysAgo > 140;
    const mixes: Mix[] = [
      ["claude", older ? "claude-opus-4-8" : "claude-opus-5-5", "t3-code", "", 22, [2_400, 58_000, 4_200, 1_300], 0.85],
      ["claude", older ? "claude-opus-4-8" : "claude-opus-5-5", "sdk-ts", "", 14, [2_000, 52_000, 3_800, 1_100], 0.6],
      ["claude", "claude-opus-5-5", "t3-code", "fast", 6, [2_000, 50_000, 3_000, 1_000], older ? 0 : 0.16],
      ["claude", "claude-sonnet-5", "sdk-cli", "", 10, [1_800, 30_000, 2_600, 900], 0.3],
      ["claude", "claude-haiku-4-5", "cli", "", 8, [1_200, 9_000, 800, 300], 0.22],
      ["openai", "gpt-5.6-sol", "Codex Desktop", "", 16, [3_200, 46_000, 0, 1_600], 0.55],
      ["openai", "gpt-5.6-sol", "Codex Desktop", "priority", 6, [3_000, 40_000, 0, 1_400], older ? 0 : 0.14],
      ["openai", "gpt-5.6-terra", "codex_cli_rs", "", 9, [2_600, 30_000, 0, 1_200], 0.25],
      ["openai", "gpt-5.6-sol", "mythra", "", 10, [2_800, 42_000, 0, 1_500], 0.4],
      ["openrouter", "anthropic/claude-sonnet-5", "mythra", "", 6, [2_000, 20_000, 1_500, 900], 0.12],
      ["openrouter", "moonshotai/kimi-k3", "mythra", "", 5, [4_000, 8_000, 0, 1_100], daysAgo < 60 ? 0.1 : 0],
      ["lmstudio_openkiwi", "qwen3-coder-30b", "mythra", "", 6, [5_000, 0, 0, 900], 0.05],
    ];
    mixes.forEach(([provider, model, client, tier, weight, [uncached, read, write, output], share], index) => {
      if (noise(seed * 7 + index * 131) > share) return;
      const requests = Math.max(1, Math.round(weight * activity * (0.4 + noise(seed + index))));
      const scale = (value: number) => Math.round(value * requests * (0.7 + 0.6 * noise(seed * 3 + index)));
      const writes = scale(write);
      const hourWrites = provider === "claude" && client === "t3-code" ? Math.round(writes * 0.4) : 0;
      const out = scale(output);
      const quarter = Math.min(3, Math.floor(noise(seed * 5 + index * 17) * 4));
      if (at + quarter * quarterMs > now) return;
      rows.push({
        hour: at + quarter * quarterMs, provider, model, client, tier, uncachedInput: scale(uncached), cacheRead: scale(read), cacheWrite5m: writes - hourWrites, cacheWrite1h: hourWrites,
        output: out, reasoningOutput: provider === "openai" ? Math.round(out * 0.45) : 0, requests, sessions: Math.max(1, Math.round(requests / 9)),
      });
    });
  }
  return rows.sort((left, right) => left.hour - right.hour);
}

/** A few thread-title and run-discovery calls per active day. */
function previewBackground(now: number): BackgroundUsageRow[] {
  const rows: BackgroundUsageRow[] = [];
  const dayMs = 86_400_000;
  for (let daysAgo = 0; daysAgo < 120; daysAgo += 1) {
    if (noise(daysAgo * 3.1) > 0.7) continue;
    const at = Math.floor((now - daysAgo * dayMs - noise(daysAgo) * 8 * 3_600_000) / 900_000) * 900_000;
    const requests = 2 + Math.floor(noise(daysAgo * 1.7) * 6);
    rows.push({ at, provider: "claude", model: "claude-haiku-4-5", tier: "", uncachedInput: 1_400 * requests, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0,
      output: 40 * requests, reasoningOutput: 0, requests, cost: null });
    if (daysAgo % 9 === 0) rows.push({ at, provider: "openai", model: "gpt-5.6-luna", tier: "", uncachedInput: 38_000, cacheRead: 120_000, cacheWrite5m: 0, cacheWrite1h: 0,
      output: 2_400, reasoningOutput: 1_100, requests: 1, cost: null });
  }
  return rows;
}

function previewCursorHistory(now: number): UsageBucket[] {
  const today = localDayKey(now);
  const buckets: UsageBucket[] = [];
  for (let daysAgo = 1; daysAgo < 50; daysAgo += 3) {
    const bucket: UsageBucket = { day: shiftDayKey(today, -daysAgo), provider: "cursor", model: daysAgo % 2 ? "auto" : "gpt-5.6-sol", ...emptyComponentAmounts() };
    const input = Math.round(400_000 + noise(daysAgo) * 900_000);
    bucket.uncachedInputTokens = input;
    bucket.outputTokens = Math.round(input * 0.06);
    bucket.totalTokens = bucket.uncachedInputTokens + bucket.outputTokens;
    bucket.turns = 3 + (daysAgo % 5);
    buckets.push(bucket);
  }
  return buckets;
}

function previewLimits(now: number): UsagePageSource["limits"] {
  const window = (label: string, used: number, resetInMs: number) => ({
    label, percent: 100 - used, percentLabel: `${100 - used}% left`, usedPercent: used, resetsAt: Math.round((now + resetInMs) / 1000),
    resetLabel: new Date(now + resetInMs).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }),
  });
  return [
    { provider: "claude", view: { label: "Claude subscription", summary: "", planLabel: "Max plan", updatedAt: now - 120_000,
      windows: [window("5h", 64, 2 * 3_600_000 + 10 * 60_000), window("Weekly", 31, 4 * 86_400_000), window("Weekly Opus", 12, 4 * 86_400_000)] } },
    { provider: "openai", view: { label: "OpenAI subscription", summary: "", updatedAt: now - 300_000,
      windows: [window("5h", 18, 4 * 3_600_000), window("Weekly", 58, 2 * 86_400_000 + 5 * 3_600_000)] } },
    { provider: "openrouter", view: { label: "OpenRouter credits", summary: "$37.42 credits left" } },
  ];
}

/** Charges for most recent Kimi requests (a few cents each), with one in the
 * neighbouring bucket and one with no logged request, as the relay sees them. */
function previewReceipts(rows: UsageIndexRow[]): OpenRouterReceiptRow[] {
  const receipts: OpenRouterReceiptRow[] = [];
  const kimi = rows.filter((row) => row.model === "moonshotai/kimi-k3");
  kimi.slice(-40).forEach((row, index) => {
    const requests = index % 5 === 0 ? Math.max(1, row.requests - 1) : row.requests;
    receipts.push({ at: row.hour + (index % 7 === 0 ? 900_000 : 0), cost: requests * 0.021, requests });
  });
  const last = kimi.at(-1);
  if (last) receipts.push({ at: last.hour - 3 * 3_600_000, cost: 0.034, requests: 1 });
  return receipts;
}

export function previewUsagePageSource(now = Date.now()): UsagePageSource {
  const rows = previewRows(now);
  const history = previewCursorHistory(now);
  const background = previewBackground(now);
  const receipts = previewReceipts(rows);
  const files = 1_634;
  let status: UsageIndexStatus = {
    state: "idle", filesDone: files, filesTotal: files, lastScanAt: now - 4 * 60_000,
    earliestAt: rows[0]?.hour ?? null, latestAt: rows.at(-1)?.hour ?? null, records: rows.reduce((sum, row) => sum + row.requests, 0), skippedFiles: 3,
    sources: [
      { id: "claude", path: "~/.claude/projects", files: 1_012, present: true },
      { id: "codex", path: "~/.codex/sessions", files: 516, present: true },
      { id: "mythra-codex", path: "~/Library/Application Support/com.kiwi.harness/codex-home/sessions", files: 106, present: true },
    ],
  };
  const listeners = new Set<(progress: UsageIndexProgress) => void>();
  // Rebuild plays a short fake scan so the scanning state can be reviewed.
  const simulateScan = () => {
    let done = 0;
    status = { ...status, state: "scanning", filesDone: 0 };
    const timer = window.setInterval(() => {
      done = Math.min(files, done + 97);
      const finished = done >= files;
      status = { ...status, state: finished ? "idle" : "scanning", filesDone: done, ...(finished ? { lastScanAt: Date.now() } : {}) };
      for (const listener of listeners) listener({ state: status.state, filesDone: done, filesTotal: files, recordsAdded: finished ? 0 : 40 });
      if (finished) window.clearInterval(timer);
    }, 450);
    return Promise.resolve(status);
  };
  return {
    preview: true,
    scan: () => Promise.resolve(status),
    status: () => Promise.resolve(status),
    query: (fromMs, toMs) => Promise.resolve(rows.filter((row) => (fromMs === null || row.hour >= fromMs) && (toMs === null || row.hour < toMs))),
    rebuild: simulateScan,
    onProgress: (handler) => { listeners.add(handler); return Promise.resolve(() => { listeners.delete(handler); }); },
    history: () => history,
    background: () => background,
    receipts: () => receipts,
    receiptsKeptFrom: () => null,
    // Dated charges plus some captured before dating began.
    reported: () => receipts.reduce((sum, row) => ({ cost: sum.cost + row.cost, requests: sum.requests + row.requests }), { cost: 1.18, requests: 52 }),
    limits: previewLimits(now),
  };
}
