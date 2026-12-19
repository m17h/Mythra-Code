// Calendar days and months in an IANA time zone, for rollups and budget periods. "Today" is the
// user's local day, not the UTC one, so a late-evening turn counts toward the right daily budget.

interface Parts {
  readonly y: number;
  readonly m: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
  readonly s: number;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function format(timeZone: string): Intl.DateTimeFormat {
  let f = formats.get(timeZone);
  if (!f) {
    // Throws RangeError for an unknown zone, which is what callers should see.
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formats.set(timeZone, f);
  }
  return f;
}

function partsIn(at: Date, timeZone: string): Parts {
  const out: Record<string, number> = {};
  for (const p of format(timeZone).formatToParts(at)) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return {
    y: out.year ?? 0,
    m: out.month ?? 0,
    d: out.day ?? 0,
    h: out.hour ?? 0,
    mi: out.minute ?? 0,
    s: out.second ?? 0,
  };
}

/** Local wall time minus UTC at `at`, in ms. */
function offsetMs(at: Date, timeZone: string): number {
  const p = partsIn(at, timeZone);
  const wall = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant local midnight starts on y-m-d (day and month may overflow, as with Date.UTC). */
export function localMidnight(y: number, m: number, d: number, timeZone: string): Date {
  const wall = Date.UTC(y, m - 1, d);
  const first = wall - offsetMs(new Date(wall), timeZone);
  // Re-check at the candidate: the offset can differ across a DST change on either side.
  const second = wall - offsetMs(new Date(first), timeZone);
  return new Date(second);
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** `2026-12-19` for the local day `at` falls on. */
export function dayKey(at: Date, timeZone: string): string {
  const p = partsIn(at, timeZone);
  return `${pad(p.y, 4)}-${pad(p.m)}-${pad(p.d)}`;
}

/** `2026-12` for the local month `at` falls in. */
export function monthKey(at: Date, timeZone: string): string {
  return dayKey(at, timeZone).slice(0, 7);
}

export interface Period {
  readonly start: Date;
  /** Exclusive. */
  readonly end: Date;
}

export function dayPeriod(at: Date, timeZone: string, offsetDays = 0): Period {
  const p = partsIn(at, timeZone);
  return {
    start: localMidnight(p.y, p.m, p.d + offsetDays, timeZone),
    end: localMidnight(p.y, p.m, p.d + offsetDays + 1, timeZone),
  };
}

export function monthPeriod(at: Date, timeZone: string): Period {
  const p = partsIn(at, timeZone);
  return {
    start: localMidnight(p.y, p.m, 1, timeZone),
    end: localMidnight(p.y, p.m + 1, 1, timeZone),
  };
}

export type RangeInput =
  "today" | "7d" | "30d" | "month" | { readonly from: string; readonly to: string };

/** protocol `UsageQuery.range`: "7d" and "30d" are whole local days ending with today. */
export function rangePeriod(range: RangeInput, now: Date, timeZone: string): Period {
  if (typeof range === "object") return { start: new Date(range.from), end: new Date(range.to) };
  if (range === "month") return monthPeriod(now, timeZone);
  const today = dayPeriod(now, timeZone);
  if (range === "today") return today;
  const back = range === "7d" ? 6 : 29;
  return { start: dayPeriod(now, timeZone, -back).start, end: today.end };
}

export function inPeriod(at: Date, p: Period): boolean {
  const t = at.getTime();
  return t >= p.start.getTime() && t < p.end.getTime();
}
