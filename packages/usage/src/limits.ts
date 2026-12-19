// Spending limits (lifecycle.md §4.4, product.md §2.17). Off by default; only `apiKey` usage counts.
// This module measures spend per budget and turns it into what core consumes: the budget reducer's
// `spend` / `periodRolled` events, and the `reachedBudgetId` the queue (Q1b/Q7) and child launches
// check before a *new* paid turn. Nothing here can affect a running turn: budgets only gate starts.
import type { Billing, Budget, BudgetInput } from "@mythra/protocol";
import { estimateRecord, type UsageRecord } from "./estimate.ts";
import type { PricingTable } from "./pricing.ts";
import { dayPeriod, inPeriod, monthPeriod, type Period } from "./time.ts";

export const WARNING_FRACTION = 0.8;

export type BudgetConfig = BudgetInput & { readonly id: string };

export interface LimitOptions {
  readonly table: PricingTable;
  readonly timeZone: string;
  readonly now: Date;
}

export interface BudgetStatus extends Budget {
  /** `apiKey` records in the period the table couldn't price; their spend is not in `spentUsd`. */
  readonly unpricedRecords: number;
}

/** Matches core's `BudgetEvent` for `reduceBudget` (core owns the type; usage can't import core). */
export type BudgetSpendEvent =
  | { readonly type: "spend"; readonly spentUsd: number }
  | { readonly type: "periodRolled"; readonly spentUsd: number };

const SCOPE_ORDER: Record<BudgetConfig["scope"], number> = { daily: 0, monthly: 1, thread: 2 };

export function budgetState(spentUsd: number, limitUsd: number | null): Budget["state"] {
  if (limitUsd === null) return "off";
  if (spentUsd >= limitUsd) return "reached";
  return spentUsd >= limitUsd * WARNING_FRACTION ? "warning" : "ok";
}

function periodFor(b: BudgetConfig, opts: LimitOptions): Period | null {
  if (b.scope === "daily") return dayPeriod(opts.now, opts.timeZone);
  if (b.scope === "monthly") return monthPeriod(opts.now, opts.timeZone);
  return null; // a thread budget covers the thread's whole life
}

function counts(b: BudgetConfig, r: UsageRecord, period: Period | null): boolean {
  if (r.billing !== "apiKey") return false;
  if (b.scope === "thread") return b.threadId !== undefined && r.threadId === b.threadId;
  return period !== null && inPeriod(new Date(r.at), period);
}

export function evaluateBudget(
  b: BudgetConfig,
  records: readonly UsageRecord[],
  opts: LimitOptions,
): BudgetStatus {
  const period = periodFor(b, opts);
  let spent = 0;
  let unpriced = 0;
  let first: string | undefined;
  for (const r of records) {
    if (!counts(b, r, period)) continue;
    const cost = estimateRecord(r, opts.table).usd;
    if (cost === null) unpriced++;
    else spent += cost;
    if (first === undefined || r.at < first) first = r.at;
  }
  const periodStart = period?.start.toISOString() ?? first ?? opts.now.toISOString();
  return {
    id: b.id,
    scope: b.scope,
    ...(b.threadId === undefined ? {} : { threadId: b.threadId }),
    limitUsd: b.limitUsd,
    spentUsd: spent,
    state: budgetState(spent, b.limitUsd),
    periodStart,
    ...(period ? { periodEnd: period.end.toISOString() } : {}),
    unpricedRecords: unpriced,
  };
}

export function evaluateBudgets(
  budgets: readonly BudgetConfig[],
  records: readonly UsageRecord[],
  opts: LimitOptions,
): BudgetStatus[] {
  return [...budgets]
    .sort((a, b) => SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope] || a.id.localeCompare(b.id))
    .map((b) => evaluateBudget(b, records, opts));
}

/**
 * The event to feed core's `reduceBudget` after re-evaluating a budget. A new period start means
 * the period rolled over (the reducer then resets its once-per-period warning).
 */
export function budgetEvent(previousPeriodStart: string | null, b: Budget): BudgetSpendEvent {
  const rolled = previousPeriodStart !== null && previousPeriodStart !== b.periodStart;
  return { type: rolled ? "periodRolled" : "spend", spentUsd: b.spentUsd };
}

/**
 * The budget that holds a new paid turn: queue `reachedBudgetId` (Q1b, Q7) and, as a boolean,
 * a child launch's `budgetReached`. Null for any billing but `apiKey`, and when nothing is reached.
 * Thread budgets apply only to their own thread.
 */
export function reachedBudgetId(
  budgets: readonly Budget[],
  turn: { readonly billing: Billing; readonly threadId: string | null },
): string | null {
  if (turn.billing !== "apiKey") return null;
  const hit = budgets.find(
    (b) =>
      b.state === "reached" &&
      (b.scope !== "thread" || (turn.threadId !== null && b.threadId === turn.threadId)),
  );
  return hit?.id ?? null;
}

/** Remaining headroom per budget that applies to a paid launch (protocol `budgetHeadroom`). */
export function budgetHeadroom(
  budgets: readonly Budget[],
  threadId: string | null,
): { budgetId: string; remainingUsd: number }[] {
  return budgets
    .filter((b) => b.limitUsd !== null && (b.scope !== "thread" || b.threadId === threadId))
    .map((b) => ({ budgetId: b.id, remainingUsd: Math.max(0, (b.limitUsd ?? 0) - b.spentUsd) }));
}
