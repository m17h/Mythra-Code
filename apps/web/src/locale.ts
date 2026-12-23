// How the UI writes dates, times and numbers, and the order it sorts names in. One fixed locale, so
// every computer shows the same ("2:40 PM", "Dec 14") whatever its region settings (decisions/0017,
// decision 6). Only the time zone is the computer's own: that's where the user is. Nothing else in
// apps/web may format or sort by locale (scripts/os-settings.test.mjs).

const LOCALE = "en-US";

type DateLike = Date | number;

/** Makes `T` when it's first asked for. A formatter takes about a millisecond, and most never are. */
function once<T>(make: () => T): () => T {
  let made: T | undefined;
  return () => {
    made ??= make();
    return made;
  };
}

/** A formatter for one shape of date. An invalid date formats as "". */
export function dateFormat(options: Intl.DateTimeFormatOptions): (d: DateLike) => string {
  const f = once(() => new Intl.DateTimeFormat(LOCALE, options));
  return (d) => (Number.isNaN(Number(d)) ? "" : f().format(d));
}

/** A formatter for the span between two dates, sharing what they have in common: "Dec 1 – 21, 2026". */
export function dateRangeFormat(
  options: Intl.DateTimeFormatOptions,
): (from: DateLike, to: DateLike) => string {
  const f = once(() => new Intl.DateTimeFormat(LOCALE, options));
  return (from, to) => f().formatRange(from, to);
}

/** The day an instant falls on in a time zone, as `2026-12-20`: a key, not words. */
export function dayKey(at: DateLike, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

export function numberFormat(options: Intl.NumberFormatOptions = {}): (n: number) => string {
  const f = once(() => new Intl.NumberFormat(LOCALE, options));
  return (n) => f().format(n);
}

/** "2:40 PM" */
export const clock = dateFormat({ hour: "numeric", minute: "2-digit" });
/** "Dec 14" */
export const shortDay = dateFormat({ month: "short", day: "numeric" });
/** "Dec 14, 2026" */
export const dayAndYear = dateFormat({ month: "short", day: "numeric", year: "numeric" });
/** "Dec 14, 2026, 2:40 PM" */
export const dayAndTime = dateFormat({ dateStyle: "medium", timeStyle: "short" });
/** "Saturday" */
export const weekday = dateFormat({ weekday: "long" });
/** "1,250" */
export const count = numberFormat();

const collator = once(() => new Intl.Collator(LOCALE));

/** Compares two names for sorting. */
export const byText = (a: string, b: string): number => collator().compare(a, b);

/** The computer's time zone ("Europe/Paris"). */
export const localTimeZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;
