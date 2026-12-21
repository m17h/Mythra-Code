// Pure helpers for the usage history's charts and tables: which series a chart stacks, a bucket's
// value for one, the axis ticks and the words for a period. Nothing here knows a provider by name;
// providers come in the order the engine lists its sources.
import type { HistoryAmount, HistoryBucket, HistoryGrouping, Stack } from "./historyData.ts";

export type Measure = "cost" | "tokens";
export type Kind = "input" | "output" | "cacheRead" | "cacheWrite";

export interface Series {
  /** A token kind, or a provider id. */
  key: string;
  label: string;
  /** Its colour, `--series-1` to `--series-4`, fixed to the entity, never to its rank. */
  slot: number;
}

export const KINDS: readonly { key: Kind; label: string }[] = [
  { key: "input", label: "Input" },
  { key: "output", label: "Output" },
  { key: "cacheRead", label: "Cache reads" },
  { key: "cacheWrite", label: "Cache writes" },
];

/**
 * The four token kinds, or the providers: each keeps the colour of its place in the engine's list
 * (at most four), so leaving one out never repaints the others.
 */
export function seriesOf(
  stack: Stack,
  providers: readonly { id: string; name: string; shown: boolean }[],
): Series[] {
  if (stack === "kind") return KINDS.map((k, i) => ({ key: k.key, label: k.label, slot: i + 1 }));
  return providers
    .slice(0, 4)
    .map((p, i) => ({ key: p.id, label: p.name, slot: i + 1, shown: p.shown }))
    .filter((p) => p.shown)
    .map(({ key, label, slot }) => ({ key, label, slot }));
}

/**
 * The providers worth a line: every one this engine runs, and any other that left requests. One
 * it doesn't run and that left nothing has neither a name to show nor a number.
 */
export function shownSource(s: { provider: string; requests: number }, known: boolean): boolean {
  return known || s.requests > 0;
}

/** Every token the estimate covers: reasoning is already inside output. */
export function totalTokens(a: HistoryAmount): number {
  return a.tokens.input + a.tokens.output + a.tokens.cacheRead + a.tokens.cacheWrite;
}

export function amountValue(a: HistoryAmount, measure: Measure): number {
  return measure === "cost" ? a.costUsd : totalTokens(a);
}

/** One bucket's value for one series. */
export function seriesValue(
  bucket: HistoryBucket,
  series: Series,
  stack: Stack,
  measure: Measure,
): number {
  if (stack === "kind") {
    const kind = series.key as Kind;
    return measure === "cost" ? bucket.amount.cost[kind] : bucket.amount.tokens[kind];
  }
  const share = bucket.providers.find((p) => p.provider === series.key);
  return share ? amountValue(share.amount, measure) : 0;
}

/** Round ticks from zero that reach past `max`: 0, 250, 500, 750, 1,000. */
export function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0];
  const raw = max / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw * 0.999) ?? 10 * pow;
  const steps = Math.max(1, Math.ceil(max / step - 1e-9));
  return Array.from({ length: steps + 1 }, (_, i) => i * step);
}

const COMPACT_USD = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 2,
});
const COMPACT = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

export function tickText(v: number, measure: Measure): string {
  return measure === "cost" ? COMPACT_USD.format(v) : COMPACT.format(v);
}

/** `2026-12-14` or `2026-12` as a UTC date: a calendar day, read without a time zone. */
function keyDate(key: string): Date {
  const [y = 1970, m = 1, d = 1] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

const SHORT_DAY = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const SHORT_MONTH = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
const LONG_DAY = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const LONG_MONTH = new Intl.DateTimeFormat(undefined, {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const DAYS = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

export function yearOf(key: string): number {
  return Number(key.slice(0, 4));
}

/** An axis label: "Dec 14", or "Dec" for a month. */
export function tickLabel(key: string, groupBy: HistoryGrouping): string {
  return (groupBy === "month" ? SHORT_MONTH : SHORT_DAY).format(keyDate(key));
}

/** The local day an instant falls on, as `2026-12-20`. */
function localDay(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(at));
}

/** The period a bucket covers, in words: a day, the days of a week, or a month. */
export function bucketTitle(
  bucket: Pick<HistoryBucket, "key" | "end">,
  groupBy: HistoryGrouping,
  timeZone: string,
): string {
  if (groupBy === "day") return LONG_DAY.format(keyDate(bucket.key));
  if (groupBy === "month") return LONG_MONTH.format(keyDate(bucket.key));
  const first = keyDate(bucket.key);
  const last = keyDate(localDay(Date.parse(bucket.end) - 1, timeZone));
  return last.getTime() > first.getTime() ? DAYS.formatRange(first, last) : DAYS.format(first);
}

/** A whole range in words: "Mar 12 – Dec 21, 2026". */
export function rangeTitle(start: string, end: string, timeZone: string): string {
  const first = keyDate(localDay(Date.parse(start), timeZone));
  const last = keyDate(localDay(Date.parse(end) - 1, timeZone));
  return last.getTime() > first.getTime() ? DAYS.formatRange(first, last) : DAYS.format(first);
}

/** A custom range's days in words: "Dec 1 – 21, 2026". */
export function daysTitle(from: string, to: string): string {
  if (!from || !to) return "Custom range";
  const first = keyDate(from);
  const last = keyDate(to);
  if (last.getTime() < first.getTime()) return "Custom range";
  return last.getTime() > first.getTime() ? DAYS.formatRange(first, last) : DAYS.format(first);
}

const STEPS: Record<HistoryGrouping, readonly number[]> = {
  unknown: [1, 2, 3, 7, 14, 28, 56, 91, 182, 364],
  day: [1, 2, 3, 7, 14, 28, 56, 91, 182, 364],
  week: [1, 2, 4, 8, 13, 26, 52, 104],
  month: [1, 2, 3, 6, 12, 24, 60],
};

/**
 * How many groups apart the axis labels sit so that at most `fit` show. Labels count back from
 * the newest group, so the latest one is always named.
 */
export function labelStep(count: number, fit: number, groupBy: HistoryGrouping): number {
  const need = count / Math.max(1, fit);
  const steps = STEPS[groupBy];
  return steps.find((s) => s >= need) ?? Math.ceil(need);
}
