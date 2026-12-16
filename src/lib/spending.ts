import type { Provider } from "../types";
import { beginProviderPreparation, getProviderBillingChoices, providerAuthGeneration } from "./providerAuth";
import { openRouterModelIsFree } from "./providerIds";
import { readStoredRaw, storedRevision, storeValue } from "./storage";

// An opt-in meter for starts on this machine. The historical dashboard mixes
// subscriptions, imported transcripts and paid work. It cannot tell us which
// account paid for old tokens, so never seed a budget from that dashboard.
const KEY = "kiwi.spending";
export const budgetNames = {
  day: "Daily",
  month: "Monthly",
  thread: "Per thread",
  children: "Managed sub-agents per thread",
};
export type BudgetKind = keyof typeof budgetNames;
export const budgetKinds = Object.keys(budgetNames) as BudgetKind[];
export type BudgetLimits = Partial<Record<BudgetKind, number>>;
type Amount = { usd: number; incomplete: boolean };
type Period = Amount & { key: string };
type ThreadTotals = { thread: Amount; children: Amount };
interface Meter {
  version: 1;
  since: number;
  limits: BudgetLimits;
  day: Period;
  month: Period;
  threads: Record<string, ThreadTotals>;
  // Retained across restart to route late usage from a resumed provider.
  assignments: Record<string, { root: string; provider: Provider }>;
}
const amount = (): Amount => ({ usd: 0, incomplete: false });
const period = (key: string): Period => ({ key, ...amount() });
const threadTotals = (): ThreadTotals => ({ thread: amount(), children: amount() });
// Prefix arbitrary provider IDs so they cannot name Object prototype members.
const threadKey = (id: string) => "thread/" + id;
function localDate() {
  const now = new Date();
  const month = [now.getFullYear(), now.getMonth() + 1].join("-");
  return { month, day: month + "-" + now.getDate() };
}

let revision = -1;
let meter: Meter | null = null;
let dirty = false;
let unreadable = false;
const listeners = new Set<() => void>();
const notices = new Set<(message: string) => void>();
export function subscribeSpending(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function subscribeSpendingNotices(listener: (message: string) => void) {
  notices.add(listener);
  return () => { notices.delete(listener); };
}
function notify(message: string) {
  // Surface the notice after the provider event and its ledger update settle.
  queueMicrotask(() => { for (const listener of notices) listener(message); });
}

function validAmount(value: Amount) {
  return value && Number.isFinite(value.usd) && value.usd >= 0 && typeof value.incomplete === "boolean";
}
function validLimits(limits: BudgetLimits) {
  return limits && budgetKinds.some((kind) => limits[kind] !== undefined)
    && Object.keys(limits).every((key) => budgetKinds.includes(key as BudgetKind))
    && Object.values(limits).every((value) => typeof value === "number" && Number.isFinite(value) && value > 0);
}
function read(): Meter | null {
  if (!dirty && revision !== storedRevision(KEY)) {
    revision = storedRevision(KEY);
    dirty = false;
    unreadable = false;
    meter = null;
    const raw = readStoredRaw(KEY);
    if (raw != null && raw !== "null") {
      try {
        const value: Meter = JSON.parse(raw);
        if (value.version !== 1 || !validLimits(value.limits) || !Number.isFinite(value.since)
          || !validAmount(value.day) || typeof value.day.key !== "string"
          || !validAmount(value.month) || typeof value.month.key !== "string"
          || !value.threads || typeof value.threads !== "object" || Array.isArray(value.threads)
          || !value.assignments || typeof value.assignments !== "object" || Array.isArray(value.assignments)
          || !Object.values(value.threads).every((row) => validAmount(row.thread) && validAmount(row.children))
          || !Object.values(value.assignments).every((row) => typeof row.root === "string" && typeof row.provider === "string")) {
          throw new Error("Invalid budgets");
        }
        meter = value;
      } catch { unreadable = true; }
    }
  }
  return meter;
}
export function spendingEnabled() {
  return Boolean(read() || unreadable);
}

export function flushSpending() {
  if (!dirty) return;
  storeValue(KEY, meter);
  revision = storedRevision(KEY);
  dirty = false;
  for (const listener of listeners) listener();
}
export const spendingRevision = () => storedRevision(KEY);
export function saveBudgetLimits(limits: BudgetLimits | null) {
  const { day, month } = localDate();
  if (limits && !validLimits(limits)) throw new Error("Enter a positive USD amount for at least one limit.");
  const prior = read();
  meter = !limits ? null : prior ? { ...prior, limits } : {
    version: 1, since: Date.now(), limits, day: period(day), month: period(month), threads: {}, assignments: {},
  };
  unreadable = false;
  dirty = true;
  flushSpending();
}

function periods(value: Meter) {
  const { day, month } = localDate();
  return {
    day: value.day.key === day ? value.day : period(day),
    month: value.month.key === month ? value.month : period(month),
  };
}
function totals(value: Meter, root: string) {
  const { thread, children } = value.threads[threadKey(root)] ?? threadTotals();
  return { ...periods(value), thread, children };
}
export function budgetView(threadId?: string) {
  const value = read();
  if (!value) return { unreadable, data: null };
  const root = threadId ? value.assignments[threadKey(threadId)]?.root ?? threadId : "";
  return { unreadable, data: { limits: value.limits, since: value.since, amounts: totals(value, root) } };
}
export function budgetUsd(usd: number) {
  return usd > 0 && usd < 0.01 ? "<$0.01" : "$" + usd.toFixed(2);
}
export function assertWithinBudget(root: string | undefined, child: boolean) {
  const value = read();
  if (unreadable) throw new Error("Spending limits couldn't be read. Review them in Settings → Usage before starting another paid turn.");
  if (!value) return;
  const spent = totals(value, root ?? "");
  for (const kind of budgetKinds) {
    if (kind === "children" && !child) continue;
    const limit = value.limits[kind];
    if (limit && spent[kind].usd >= limit) {
      throw new Error(budgetNames[kind] + " budget reached (about " + budgetUsd(spent[kind].usd)
        + " of " + budgetUsd(limit) + "). No new paid turn started. Review spending limits in Settings → Usage.");
    }
  }
}

// Re-read the native billing choice under an auth lease, including for a
// scheduled start with no foreground account. The caller rechecks ownership
// after this await. A later change invalidates the answer at dispatch.
export interface BudgetAdmission {
  paid: boolean;
  generation: number;
}
export async function prepareBudget(provider: Provider, model: string, threadId?: string, parentId?: string): Promise<BudgetAdmission> {
  const generation = providerAuthGeneration(provider);
  let paid = provider === "openai_custom" || provider === "openrouter" && !openRouterModelIsFree(model);
  if (provider === "openai" || provider === "claude") {
    const release = beginProviderPreparation(provider === "claude" ? "anthropic" : provider);
    try {
      const choices = await getProviderBillingChoices();
      const billing = provider === "openai" ? choices.openaiBilling : choices.claudeBilling;
      if (!billing || (provider === "openai" ? choices.openaiChanging : choices.claudeChanging)) {
        throw new Error("Couldn't confirm billing for spending limits. Try again when the provider is ready.");
      }
      paid = billing === "apiKey";
    } finally { release(); }
  }
  if (paid) assertWithinBudget(parentId ?? threadId, Boolean(parentId));
  return { paid, generation };
}

export function admitBudgetTurn(threadId: string, provider: Provider, admission?: BudgetAdmission, parentId?: string) {
  if (!spendingEnabled() || provider === "cursor" || provider === "lmstudio") return;
  if (!admission || providerAuthGeneration(provider) !== admission.generation) {
    throw new Error("Billing or spending limits changed while preparing this turn. Send again to use the new settings.");
  }
  admitMeteredTurn(threadId, provider, admission.paid, parentId);
}

// Managed agents already take their own native billing lease. Use that
// decision and check the latest shared counters synchronously at dispatch.
export function admitMeteredTurn(threadId: string, provider: Provider, paid: boolean, parentId?: string) {
  const value = read();
  const root = parentId ?? threadId;
  if (paid) assertWithinBudget(root, Boolean(parentId));
  if (!value) return;
  const key = threadKey(threadId);
  const old = value.assignments[key];
  if (!paid) {
    if (!old) return;
    delete value.assignments[key];
  } else {
    if (old?.root === root && old.provider === provider) return;
    value.assignments[key] = { root, provider };
  }
  dirty = true;
  flushSpending();
}

// Called only after the usage ledger has deduplicated a nonempty increment.
// Multiple agents accrue against the same counters immediately. Persistence
// piggybacks on the ledger flush, including the exit drain.
export function recordBudgetDelta(threadId: string, provider: Provider | undefined, cost: number | null) {
  const value = read();
  const assignment = value?.assignments[threadKey(threadId)];
  if (!value || !assignment || assignment.provider !== provider) return;
  const root = assignment.root;
  const amounts = totals(value, root);
  value.day = amounts.day;
  value.month = amounts.month;
  value.threads[threadKey(root)] = { thread: amounts.thread, children: amounts.children };
  dirty = true;
  const wasIncomplete = amounts.day.incomplete;
  let warning: string | undefined;
  let blocked: string | undefined;
  for (const kind of budgetKinds) {
    if (kind === "children" && root === threadId) continue;
    const current = amounts[kind];
    if (cost === null || !Number.isFinite(cost) || cost < 0) { current.incomplete = true; continue; }
    const before = current.usd;
    current.usd += cost;
    const limit = value.limits[kind];
    if (!limit) continue;
    if (before < limit && current.usd >= limit) {
      blocked ??= budgetNames[kind] + " budget reached (" + budgetUsd(limit) + "). Further paid "
        + (kind === "children" ? "sub-agent turns in this thread" : kind === "thread" ? "turns in this thread" : "turns") + " are paused.";
    } else if (before < limit * 0.8 && current.usd >= limit * 0.8) {
      warning ??= budgetNames[kind] + " budget at 80% or more (about " + budgetUsd(current.usd) + " of " + budgetUsd(limit) + ").";
    }
  }
  if (blocked || warning) notify(blocked ?? warning!);
  else if (!wasIncomplete && amounts.day.incomplete) notify("Some API usage couldn't be priced. Spending limits only count known estimates.");
}
