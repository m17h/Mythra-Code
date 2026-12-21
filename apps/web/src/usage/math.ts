// The Usage page's arithmetic: money and token formatting, which amounts are real spend, the local
// days a range covers, the budget list `limits.set` replaces, and the words for a key's credits.
// Pure, so it is tested alone.
import type { EntityOf } from "@mythra/client";
import type { Billing, BudgetInput, ThreadId, UsageAmount } from "@mythra/protocol";

/** A budget as the client holds it: an engine newer than this build may send an unknown scope. */
export type Budget = EntityOf<"budget">;
type KnownScope = BudgetInput["scope"];

export type Range = "today" | "7d" | "30d" | "month";

export const RANGES: readonly { value: Range; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "month", label: "This month" },
];

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Whole cents, rounding half up. `n * 100` alone drifts (1.005 * 100 is 100.4999…), so the product
 * is first cut to 6 decimals, well past any price the table can produce.
 */
export function cents(n: number): number {
  return Math.round(Number((n * 100).toFixed(6)));
}

/** "$14.20". An unknown price is "unknown", never $0 (product.md §2.17). */
export function formatUsd(n: number | null): string {
  if (n === null) return "unknown";
  const c = cents(n);
  if (c === 0 && n > 0) return "<$0.01";
  return usd.format(c / 100);
}

/** A limit as people type it: "$100", "$12.50". */
export function formatLimit(n: number): string {
  const c = cents(n);
  return c % 100 === 0 ? `$${(c / 100).toLocaleString("en-US")}` : usd.format(c / 100);
}

/** "312K", "2.41M". Rounds at the unit's edge, so 999,600 is "1.00M", never "1000K". */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 999_500) return `${Math.round(n / 1000)}K`;
  if (n < 999_995_000) return `${(n / 1e6).toFixed(2)}M`;
  return `${(n / 1e9).toFixed(2)}B`;
}

/**
 * Money actually spent. Subscription usage carries an "equivalent" price (what it would have cost on
 * an API key): it is not spend, so it counts as $0. Null means some of it has no price.
 */
export function spentUsd(amount: Pick<UsageAmount, "billing" | "estimatedCostUsd">): number | null {
  return amount.billing === "subscription" ? 0 : amount.estimatedCostUsd;
}

/** The spend over several rows, summed before rounding. Unknown if any paid row is unpriced. */
export function totalSpent(
  amounts: readonly Pick<UsageAmount, "billing" | "estimatedCostUsd">[],
): number | null {
  let sum = 0;
  for (const a of amounts) {
    const s = spentUsd(a);
    if (s === null) return null;
    sum += s;
  }
  return sum;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** `2026-12-19` for the local day `at` falls on (the engine's `dayKey` in this machine's zone). */
export function localDayKey(at: Date): string {
  return `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/**
 * The local days a range covers, oldest first, as the engine's `rangePeriod` counts them: "7d" and
 * "30d" are whole days ending with today, "month" starts on the 1st. Calendar arithmetic on the
 * date alone, so a DST change or a month end can't skip or repeat a day.
 */
export function rangeDays(range: Range, today: string): string[] {
  const [y = 0, m = 1, d = 1] = today.split("-").map(Number);
  const count = range === "today" ? 1 : range === "7d" ? 7 : range === "30d" ? 30 : d;
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const at = new Date(Date.UTC(y, m - 1, d - i));
    out.push(`${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`);
  }
  return out;
}

/** Spend per day for the chart: every day of the range, zero where nothing ran. */
export function spendByDay(
  days: readonly string[],
  rows: readonly { keys: { day?: string | undefined }; amount: UsageAmount }[],
): { day: string; usd: number | null }[] {
  const by = new Map<string, UsageAmount[]>();
  for (const r of rows) {
    if (!r.keys.day) continue;
    const list = by.get(r.keys.day);
    if (list) list.push(r.amount);
    else by.set(r.keys.day, [r.amount]);
  }
  return days.map((day) => ({ day, usd: totalSpent(by.get(day) ?? []) }));
}

/**
 * The share of a budget used, as a whole percent. Rounded down, so the label never says 80% while
 * the engine still reports `ok` (the warning starts at 80%, the pause at 100%).
 */
export function budgetPercent(b: Pick<Budget, "spentUsd" | "limitUsd">): number | null {
  if (b.limitUsd === null) return null;
  if (b.limitUsd === 0) return 100;
  return Math.floor((b.spentUsd / b.limitUsd) * 100 + 1e-9);
}

const URGENCY: Record<Budget["state"], number> = {
  reached: 0,
  warning: 1,
  ok: 2,
  off: 3,
  unknown: 4,
};

/** The budget to show under the headline: the most pressing daily or monthly one that is on. */
export function pressingBudget(budgets: readonly Budget[]): Budget | null {
  const on = budgets.filter(
    (b) =>
      (b.scope === "daily" || b.scope === "monthly") && b.state !== "off" && b.limitUsd !== null,
  );
  on.sort((a, b) => URGENCY[a.state] - URGENCY[b.state] || (a.scope === "daily" ? -1 : 1));
  return on[0] ?? null;
}

/**
 * Spending limits only ever apply to API-key billing (product.md §2.17): they are offered when some
 * provider bills an API key, and otherwise only shown if one was already set (so it can be removed).
 */
export function limitsOffered(
  providers: readonly { auth: { billing: Billing } }[],
  budgets: readonly Budget[],
): boolean {
  return (
    providers.some((p) => p.auth.billing === "apiKey") ||
    budgets.some((b) => b.state !== "off" && b.limitUsd !== null)
  );
}

/** The credits left on a provider's key, as the client holds them (M3.34). */
export type Credits = EntityOf<"providerCredits">;

const RESETS: ReadonlySet<string> = new Set(["daily", "weekly", "monthly"]);

/**
 * The words for what is left on a provider's key. A read that failed is "unavailable", never a
 * number; `empty` says nothing is left, so the line can say so in the accent.
 */
export function creditsNote(c: Credits): { text: string; empty: boolean } {
  const left = c.remainingUsd;
  if (left === null) return { text: "Credits unavailable", empty: false };
  const empty = left <= 0;
  if (c.bound === "key") {
    const reset = c.resets && RESETS.has(c.resets) ? ` · resets ${c.resets}` : "";
    const text = empty
      ? "This key's limit is used up"
      : `${formatUsd(left)} left on this key's limit`;
    return { text: text + reset, empty };
  }
  return { text: empty ? "No credits left" : `${formatUsd(left)} in credits left`, empty };
}

/** A typed limit: "$25", "1,000.50". Says what's wrong and how to fix it. */
export function parseLimit(text: string): { usd: number } | { error: string } {
  const t = text.trim().replace(/^\$/, "").replaceAll(",", "").trim();
  if (!t) return { error: "Enter an amount in dollars, such as 25." };
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return { error: "Use a dollar amount, such as 25 or 12.50." };
  const n = Number(t);
  if (n <= 0) return { error: "Use an amount above $0. To stop limiting, turn the limit off." };
  if (n > 1_000_000) return { error: "Use an amount up to $1,000,000." };
  return { usd: n };
}

/**
 * The whole list for `limits.set`, which removes every budget it isn't given. One budget changes:
 * `limitUsd` null takes it out; the others go back exactly as the engine reported them. Null when a
 * budget has a scope this build doesn't know: sending the list would delete it, so nothing is sent.
 */
export function nextBudgets(
  budgets: readonly Budget[],
  change: { scope: KnownScope; threadId?: ThreadId | undefined; limitUsd: number | null },
): BudgetInput[] | null {
  const known: { b: Budget; scope: KnownScope }[] = [];
  for (const b of budgets) {
    if (b.scope === "unknown") return null;
    known.push({ b, scope: b.scope });
  }
  const same = (b: Budget) =>
    b.scope === change.scope && (change.scope !== "thread" || b.threadId === change.threadId);
  const current = budgets.find(same);
  const keep: BudgetInput[] = known
    .filter(({ b }) => b !== current)
    .map(({ b, scope }) => ({
      id: b.id,
      scope,
      ...(b.threadId === undefined ? {} : { threadId: b.threadId }),
      limitUsd: b.limitUsd,
    }));
  if (change.limitUsd === null) return keep;
  return [
    ...keep,
    {
      ...(current ? { id: current.id } : {}),
      scope: change.scope,
      ...(change.scope === "thread" && change.threadId ? { threadId: change.threadId } : {}),
      limitUsd: change.limitUsd,
    },
  ];
}
