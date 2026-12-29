// How a limit reads (M3.37): what's left or what's used, as the user chose (`settings.usage.show`,
// remaining by default), the same for every plan window, credit and spending limit. A meter fills
// to match, so what's left drains as it's used. Whether a limit is near its end is always read from
// what's used, never from the choice, so the accent never flips with it. Pure, so it is tested alone.
import { DEFAULT_USAGE_SHOW, type UsageShow } from "@mythra/protocol";
import { byText, clock, shortDay, weekday } from "../locale.ts";
import { type Budget, budgetPercent, type Credits, formatLimit, formatUsd } from "./math.ts";

export type { UsageShow };

/** A plan window used this much is near its limit, as a spending limit is (its warning starts at 80%). */
export const NEAR_PERCENT = 80;

/** What one limit shows. */
export interface Share {
  /** "62% left", "38% used", "$0.09 left of $0.55", "$0.46 of $0.55 used". */
  readonly text: string;
  /** How full its meter draws, 0 to 100; null when the share isn't known. */
  readonly fill: number | null;
  /** Near or at its end, by what's used. */
  readonly near: boolean;
}

/** The saved choice; an engine before M3.37 has none, and a newer one may know another. */
export function showOf(settings: { usage?: { show?: string } | undefined } | null): UsageShow {
  const v = settings?.usage?.show;
  return v === "used" || v === "remaining" ? v : DEFAULT_USAGE_SHOW;
}

type Window = { window: string; usedPercent: number | null; reset?: boolean | undefined };

/** A plan window's share. A window that started over reads 0% used (the engine says `reset`). */
export function windowShare(l: Window, show: UsageShow): Share {
  if (l.usedPercent === null) return { text: "not reported", fill: null, near: false };
  const used = Math.max(0, Math.round(l.usedPercent));
  const left = Math.max(0, 100 - used);
  const near = used >= NEAR_PERCENT;
  return show === "used"
    ? { text: `${used}% used`, fill: Math.min(100, used), near }
    : { text: `${left}% left`, fill: left, near };
}

/** A spending limit's share: dollars, against the limit. `reached` and `warning` are the engine's. */
export function budgetShare(
  b: Pick<Budget, "spentUsd" | "limitUsd" | "state">,
  show: UsageShow,
): Share {
  const limit = b.limitUsd ?? 0;
  const used = budgetPercent(b) ?? 0;
  const near = b.state === "warning" || b.state === "reached";
  if (show === "used") {
    return {
      text: `${formatUsd(b.spentUsd)} of ${formatLimit(limit)} used`,
      fill: Math.min(100, used),
      near,
    };
  }
  return {
    text: `${formatUsd(Math.max(0, limit - b.spentUsd))} left of ${formatLimit(limit)}`,
    fill: Math.max(0, 100 - used),
    near,
  };
}

/**
 * The credits on a provider's key. What's used can only be said when the provider says what they're
 * out of (`totalUsd`); without it the line says what's left either way. A failed read says so.
 */
export function creditsShare(c: Credits, show: UsageShow): Share {
  const left = c.remainingUsd;
  if (left === null) return { text: "unavailable", fill: null, near: false };
  const total = c.totalUsd;
  const empty = left <= 0;
  if (total === undefined || total <= 0) {
    return { text: empty ? "none left" : `${formatUsd(left)} left`, fill: null, near: empty };
  }
  const usedUsd = Math.max(0, total - left);
  const usedPct = Math.min(100, (usedUsd / total) * 100);
  return show === "used"
    ? {
        text: `${formatUsd(usedUsd)} of ${formatUsd(total)} used`,
        fill: usedPct,
        near: empty,
      }
    : { text: `${formatUsd(left)} left of ${formatUsd(total)}`, fill: 100 - usedPct, near: empty };
}

/** What the credits are: the key's own spending limit, when that's the lower one, or the balance. */
export const creditsLabel = (c: Credits) => (c.bound === "key" ? "Key limit" : "Credits");

/** When a key's own limit starts over: "resets monthly". */
export const creditsReset = (c: Credits): string | null =>
  c.bound === "key" && c.resets ? `resets ${c.resets}` : null;

/** A budget's headroom where only what's left is known (a launch prompt), unless its budget is. */
export function headroomText(
  remainingUsd: number,
  budget: Pick<Budget, "spentUsd" | "limitUsd" | "state"> | undefined,
  show: UsageShow,
): string {
  if (budget && budget.limitUsd !== null) return budgetShare(budget, show).text;
  return `${formatUsd(remainingUsd)} left`;
}

const UNIT: Record<string, string> = { m: "minute", h: "hour", d: "day" };

/** A window's name as a row label: "5-hour", "This week", "This week · Fable", "This month · Auto". */
export function windowLabel(window: string): string {
  if (window === "5h") return "5-hour";
  if (window === "weekly") return "This week";
  if (window === "daily") return "Today";
  if (window === "monthly") return "This month";
  const scoped = /^(weekly|monthly) (.+)$/.exec(window);
  if (scoped) return `${scoped[1] === "weekly" ? "This week" : "This month"} · ${scoped[2]}`;
  const span = /^(\d+)([mhd])$/.exec(window);
  if (span) return `${span[1]}-${UNIT[span[2] ?? ""] ?? span[2]}`;
  return window;
}

/** The order windows stand in, the same for every plan: short ones first, a part after its whole. */
function windowRank(window: string): number {
  if (/^\d+[mh]$/.test(window)) return 0;
  if (window === "daily" || /^\d+d$/.test(window)) return 1;
  if (window === "weekly") return 2;
  if (window.startsWith("weekly ")) return 3;
  if (window === "monthly") return 4;
  if (window.startsWith("monthly ")) return 5;
  return 6;
}

export function byWindow<T extends { window: string }>(windows: readonly T[]): T[] {
  return [...windows].sort(
    (a, b) => windowRank(a.window) - windowRank(b.window) || byText(a.window, b.window),
  );
}

/**
 * When a window starts over: "resets 2:40 PM" today, "resets Saturday" this week, else the date.
 * A window that already did (the engine says `reset`): "reset at 2:40 PM".
 */
export function resetText(
  l: { resetsAt?: string | undefined; reset?: boolean | undefined },
  now: number,
): string | null {
  if (!l.resetsAt) return null;
  const at = new Date(l.resetsAt);
  if (Number.isNaN(at.getTime())) return null;
  const today = at.toDateString() === new Date(now).toDateString();
  if (l.reset) {
    return today ? `reset at ${clock(at)}` : `reset ${shortDay(at)}`;
  }
  if (today) return `resets ${clock(at)}`;
  const days = (at.getTime() - now) / 86_400_000;
  if (days > 0 && days < 6) {
    return `resets ${weekday(at)}`;
  }
  return `resets ${shortDay(at)}`;
}

/**
 * How old a plan's figures are, once that's worth saying (a minute or more): "as of 3 min ago".
 * The oldest of its windows counts. Null when they're fresh, or the engine doesn't date them.
 */
export function ageText(asOfs: readonly (string | undefined)[], now: number): string | null {
  const times = asOfs.flatMap((a) => {
    const t = a ? Date.parse(a) : Number.NaN;
    return Number.isFinite(t) ? [t] : [];
  });
  if (times.length === 0) return null;
  const minutes = Math.floor((now - Math.min(...times)) / 60_000);
  if (minutes < 1) return null;
  if (minutes < 60) return `as of ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `as of ${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `as of ${days} ${days === 1 ? "day" : "days"} ago`;
}
