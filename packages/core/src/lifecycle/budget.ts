// Spending budgets (lifecycle.md §4.4). Spend counts only `billing = apiKey`; running turns are never
// stopped by a budget, and entries held by it stay held until released (Q8/Q9).
import type { Budget } from "@mythra/protocol";
import { type CommonEffect, ok, type Step } from "./types.ts";

export interface BudgetState {
  readonly id: string;
  readonly state: Budget["state"];
  readonly limitUsd: number | null;
  readonly spentUsd: number;
  /** One warning notice per budget per period. */
  readonly warnedThisPeriod: boolean;
}

export type BudgetEvent =
  | { readonly type: "set"; readonly limitUsd: number | null }
  /** New total `apiKey` spend in the current period. */
  | { readonly type: "spend"; readonly spentUsd: number }
  | { readonly type: "periodRolled"; readonly spentUsd: number };

export type BudgetEffect =
  | CommonEffect
  | { readonly type: "budgetNotice"; readonly level: "warning" }
  | { readonly type: "closePaidGate" }
  | { readonly type: "openPaidGate" };

export const WARNING_FRACTION = 0.8;

function level(spent: number, limit: number): "ok" | "warning" | "reached" {
  if (spent >= limit) return "reached";
  return spent >= limit * WARNING_FRACTION ? "warning" : "ok";
}

export function reduceBudget(s: BudgetState, e: BudgetEvent): Step<BudgetState, BudgetEffect> {
  const limitUsd = e.type === "set" ? e.limitUsd : s.limitUsd;
  const spentUsd = e.type === "set" ? s.spentUsd : e.spentUsd;
  const warnedThisPeriod = e.type === "periodRolled" ? false : s.warnedThisPeriod;
  if (limitUsd === null) {
    const effects: BudgetEffect[] = s.state === "reached" ? [{ type: "openPaidGate" }] : [];
    return ok({ ...s, state: "off", limitUsd, spentUsd, warnedThisPeriod }, effects);
  }
  const to = level(spentUsd, limitUsd);
  const effects: BudgetEffect[] = [];
  if (to === "reached" && s.state !== "reached") effects.push({ type: "closePaidGate" });
  if (to !== "reached" && s.state === "reached") effects.push({ type: "openPaidGate" });
  let warned = warnedThisPeriod;
  // The notice fires when spend crosses 80% (`ok → warning`), once per period.
  if (to === "warning" && s.state !== "warning" && !warned && e.type === "spend") {
    effects.push({ type: "budgetNotice", level: "warning" });
    warned = true;
  }
  return ok({ ...s, state: to, limitUsd, spentUsd, warnedThisPeriod: warned }, effects);
}
