// What has to be agreed to before an extra run starts (M4.6, product.md §2.11): that it's billed to
// a key, or that the plan it runs on may not have the room. Read from what the providers reported,
// for the sign-in it runs on and no other: nothing here picks another account (decisions/0013).
// Pure, so it is tested alone.
import type { Billing } from "@mythra/protocol";
import { type Budget, type Credits, pressingBudget } from "./math.ts";
import { ageText, byWindow, resetText, windowLabel } from "./shown.ts";

/** A plan window as the usage topic has it (`providerLimit`). */
export interface PlanWindow {
  readonly window: string;
  readonly usedPercent: number | null;
  readonly resetsAt?: string | undefined;
  readonly asOf?: string | undefined;
  readonly reset?: boolean | undefined;
}

interface StartReason {
  /** The kind of reason: agreeing to one doesn't agree to another that comes up later. */
  id: string;
  text: string;
}

export interface StartCheck {
  /** Each has to be agreed to before anything starts. */
  reasons: StartReason[];
  /** Worth knowing, and nothing to agree to. */
  note: string | null;
}

/** Older than this, a figure is dated: the plan may have been used somewhere else since. */
const STALE_MS = 15 * 60_000;

/**
 * The room runs need in a window, in percent of it. No provider says what a run will take, so it's a
 * rule of thumb on the careful side: so much for each, and never less than one long run can take.
 */
function roomNeeded(window: string, runs: number): number {
  const need = (each: number, atLeast: number) => Math.max(atLeast, each * runs);
  if (/^\d+[mh]$/.test(window)) return need(5, 20);
  if (window === "daily" || /^\d+d$/.test(window)) return need(3, 10);
  if (window.startsWith("monthly")) return need(0.5, 3);
  return need(1, 5);
}

/** The model of a window for one model only: "Fable" of "weekly Fable", "Auto" of "monthly Auto". */
const scopeOf = (window: string) => /^(?:weekly|monthly) (.+)$/.exec(window)?.[1];

/** "5-hour limit", "weekly limit", "weekly limit for Fable". */
function limitName(window: string): string {
  const scope = scopeOf(window);
  if (scope) return `${window.split(" ")[0]} limit for ${scope}`;
  return `${/^[a-z]+$/.test(window) ? window : windowLabel(window)} limit`;
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** What's used of a window now: none of it once its reset has passed, however old the figure is. */
function usedNow(l: PlanWindow, now: number): number | null {
  if (l.usedPercent === null) return null;
  return l.reset || (l.resetsAt && Date.parse(l.resetsAt) <= now) ? 0 : l.usedPercent;
}

/** "as of 3 hr ago", for a figure old enough to be off by now. */
function datedText(l: PlanWindow, now: number): string | null {
  const old = l.asOf !== undefined && now - Date.parse(l.asOf) >= STALE_MS;
  return old && usedNow(l, now) !== 0 ? ageText([l.asOf], now) : null;
}

function planCheck(windows: readonly PlanWindow[], runs: number, now: number): StartCheck {
  const those = runs === 1 ? "this run" : `these ${runs} runs`;
  const reasons: StartReason[] = [];
  const dates: string[] = [];
  for (const l of byWindow(windows)) {
    const used = usedNow(l, now);
    if (used === null) continue;
    const dated = datedText(l, now);
    if (dated) dates.push(dated);
    const left = Math.max(0, 100 - Math.round(used));
    if (left > roomNeeded(l.window, runs)) continue;
    const facts = [dated, resetText(l, now)].filter(Boolean).join(", ");
    const when = facts ? ` (${facts})` : "";
    const name = limitName(l.window);
    reasons.push(
      left === 0
        ? {
            id: `full:${l.window}`,
            // Some plans go on past a limit as paid use; no provider says which do.
            text: `The ${name} is used up${when}, so ${those} would stop right away, or cost extra if your plan allows paid use past its limits.`,
          }
        : {
            id: `near:${l.window}`,
            text: `${left}% of the ${name} is left${when}, and ${those} may well use it up.`,
          },
    );
  }
  const note = dates[0] ? `The figures are ${dates[0]}, so less may be left now.` : null;
  return { reasons, note: reasons.length > 0 ? null : note };
}

/** Billed by use: every such run is agreed to first, whatever is left. */
function paidReasons(
  payer: string,
  runs: number,
  limits: { budgets: readonly Budget[]; credits?: Credits | undefined } | null,
): StartReason[] {
  const [is, it, uses, waits] =
    runs === 1
      ? ["This run is", "it", "it uses", "it waits"]
      : [`These ${runs} runs are`, "them", "they use", "they wait"];
  const reasons = [{ id: "paid", text: `${is} billed to ${payer}: you pay for what ${uses}.` }];
  const budget = limits && pressingBudget(limits.budgets);
  if (budget?.state === "reached") {
    reasons.push({
      id: "spendingLimit",
      text: `Your ${budget.scope} spending limit is reached, so ${waits} until you raise it or allow ${it} once.`,
    });
  }
  const left = limits?.credits?.remainingUsd;
  if (left !== undefined && left !== null && left <= 0) {
    reasons.push({ id: "noCredits", text: "The key has no credits left." });
  }
  return reasons;
}

export function checkStart(o: {
  billing: Billing;
  /** The windows of the sign-in it runs on. */
  windows: readonly PlanWindow[];
  budgets: readonly Budget[];
  /** What's left on the provider's key, when it says. */
  credits?: Credits | undefined;
  /** The model's id and name, to tell whether a window for one model counts. */
  model: string;
  /** How many runs would start. */
  runs: number;
  now: number;
}): StartCheck {
  const { billing, runs, now } = o;
  if (runs < 1) return { reasons: [], note: null };
  if (billing === "subscription") {
    const counts = (window: string) => {
      const scope = scopeOf(window);
      return !scope || plain(o.model).includes(plain(scope));
    };
    return planCheck(
      o.windows.filter((l) => counts(l.window)),
      runs,
      now,
    );
  }
  if (billing === "apiKey") {
    return { reasons: paidReasons("your API key", runs, o), note: null };
  }
  if (billing === "cloud") {
    return { reasons: paidReasons("your cloud account", runs, null), note: null };
  }
  const what = runs === 1 ? "this run" : `these ${runs} runs`;
  const text = `Mythra can't tell what pays for ${what}. It may be billed to a key.`;
  return { reasons: [{ id: "unknownBilling", text }], note: null };
}
