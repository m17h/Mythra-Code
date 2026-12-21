// The usage history's ranges and groups (decisions/0012): presets or any from–to, grouped by day,
// week (Monday first) or month, all in the user's time zone. No cap on how far back.
import type { UsageHistoryGrouping, UsageHistoryRange } from "@mythra/protocol";
import { dayKey, dayPeriod, localMidnight, monthPeriod, type Period } from "../time.ts";

export interface BucketSpan {
  /** `2026-12-21`: the local day it starts on (a month's: `2026-12`). */
  readonly key: string;
  readonly start: Date;
  /** Exclusive. */
  readonly end: Date;
}

/** More groups than this asks for a coarser grouping (four years by day still fit). */
export const MAX_BUCKETS = 1500;
const HOUR = 3_600_000;

const ymd = (key: string): [number, number, number] => {
  const [y = 1970, m = 1, d = 1] = key.split("-").map(Number);
  return [y, m, d];
};

/**
 * The range in whole local days. Presets that hold today end with today; `all` starts on the day
 * of the oldest request (`earliest`), or today when there is none.
 */
export function historyPeriod(
  range: UsageHistoryRange,
  now: Date,
  timeZone: string,
  earliest: Date | null,
): Period {
  if ("from" in range) {
    const [fy, fm, fd] = ymd(range.from);
    const [ty, tm, td] = ymd(range.to);
    if (range.from > range.to) throw new RangeError("the range ends before it starts");
    return {
      start: localMidnight(fy, fm, fd, timeZone),
      end: localMidnight(ty, tm, td + 1, timeZone),
    };
  }
  const today = dayPeriod(now, timeZone);
  const back = (days: number): Period => ({
    start: dayPeriod(now, timeZone, -days).start,
    end: today.end,
  });
  switch (range.preset) {
    case "today":
      return today;
    case "7d":
      return back(6);
    case "30d":
      return back(29);
    case "90d":
      return back(89);
    case "month":
      return { start: monthPeriod(now, timeZone).start, end: today.end };
    case "lastMonth":
      return monthPeriod(new Date(monthPeriod(now, timeZone).start.getTime() - 1), timeZone);
    case "year": {
      const [y] = ymd(dayKey(now, timeZone));
      return { start: localMidnight(y, 1, 1, timeZone), end: today.end };
    }
    case "all": {
      const first = earliest && earliest < today.start ? dayPeriod(earliest, timeZone) : today;
      return { start: first.start, end: today.end };
    }
  }
}

/** The groups that cover a period, empty or not, oldest first. The first and last can be short. */
export function historyBuckets(
  period: Period,
  groupBy: UsageHistoryGrouping,
  timeZone: string,
): BucketSpan[] {
  const out: BucketSpan[] = [];
  let start = period.start;
  while (start < period.end) {
    // Two hours in: inside the intended day even where a DST change skips local midnight.
    const day = dayKey(new Date(start.getTime() + 2 * HOUR), timeZone);
    const [y, m, d] = ymd(day);
    let next: Date;
    if (groupBy === "day") next = localMidnight(y, m, d + 1, timeZone);
    else if (groupBy === "week") {
      const sinceMonday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
      next = localMidnight(y, m, d - sinceMonday + 7, timeZone);
    } else next = localMidnight(y, m + 1, 1, timeZone);
    if (next <= start) next = new Date(start.getTime() + 24 * HOUR);
    if (next > period.end) next = period.end;
    out.push({ key: groupBy === "month" ? day.slice(0, 7) : day, start, end: next });
    if (out.length > MAX_BUCKETS) {
      throw new RangeError(`more than ${MAX_BUCKETS} groups: group by week or month`);
    }
    start = next;
  }
  return out;
}

/** The bucket an instant falls in, or -1 (binary search; buckets are sorted and contiguous). */
export function bucketOf(buckets: readonly BucketSpan[], at: number): number {
  let lo = 0;
  let hi = buckets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = buckets[mid];
    if (!b) return -1;
    if (at < b.start.getTime()) hi = mid - 1;
    else if (at >= b.end.getTime()) lo = mid + 1;
    else return mid;
  }
  return -1;
}
