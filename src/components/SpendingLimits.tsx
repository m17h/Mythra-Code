import { useState, useSyncExternalStore } from "react";
import { ChevronRight } from "lucide-react";
import {
  budgetKinds, budgetNames, budgetUsd, budgetView, saveBudgetLimits, spendingRevision, subscribeSpending,
  type BudgetKind, type BudgetLimits,
} from "../lib/spending";

function useBudget(threadId?: string) {
  useSyncExternalStore(subscribeSpending, spendingRevision);
  return budgetView(threadId);
}

function amountLabel(amount: { usd: number; incomplete: boolean }, limit: number) {
  const status = amount.usd >= limit ? " · reached" : amount.usd >= limit * 0.8 ? " · near limit" : "";
  return "≈ " + budgetUsd(amount.usd) + " of " + budgetUsd(limit) + (amount.incomplete ? " · partial" : "") + status;
}

export function ThreadSpendingLimits({ threadId }: { threadId: string }) {
  const { data } = useBudget(threadId);
  if (!data || !(data.limits.thread || data.limits.children)) return null;
  return <section className="thread-usage-card" aria-label="Thread spending limits">
    <div className="thread-usage-section-head"><h3>Spending limits</h3></div>
    <dl>{(["thread", "children"] as const).map((kind) => {
      const limit = data.limits[kind];
      return limit && <div key={kind}>
        <dt>{kind === "thread" ? "Whole thread" : "Managed sub-agents"}</dt>
        <dd>{amountLabel(data.amounts[kind], limit)}</dd>
      </div>;
    })}</dl>
    <p className="thread-usage-note">API-key turns in the parent and its managed sub-agents since limits were enabled. Edit in Settings → Usage.</p>
  </section>;
}

type Draft = Partial<Record<BudgetKind, string>>;
function asDraft(limits: BudgetLimits): Draft {
  return Object.fromEntries(Object.entries(limits).map(([key, value]) => [key, String(value)]));
}

export function SpendingLimits() {
  const { data, unreadable } = useBudget();
  const [draft, setDraft] = useState(() => asDraft(data?.limits ?? {}));
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [removing, setRemoving] = useState(false);
  const summary = !data ? unreadable ? "Needs attention" : "Off" : budgetKinds.flatMap((kind) => {
    const limit = data.limits[kind];
    if (!limit) return [];
    return [kind === "day" || kind === "month"
      ? (kind === "day" ? "Today " : "This month ") + amountLabel(data.amounts[kind], limit)
      : budgetUsd(limit) + (kind === "thread" ? " per thread" : " for sub-agents")];
  }).join(" · ");
  const save = () => {
    const limits: BudgetLimits = {};
    for (const kind of budgetKinds) {
      const raw = draft[kind]?.trim();
      if (!raw) continue;
      const value = Number(raw.replace(",", "."));
      if (!/^(?:\d{1,9}(?:[.,]\d{1,2})?|[.,]\d{1,2})$/.test(raw) || value < 0.01) {
        setError("Enter " + budgetNames[kind].toLowerCase() + " as a positive USD amount with up to two decimal places.");
        return;
      }
      limits[kind] = value;
    }
    if (!Object.keys(limits).length) {
      setError("Enter at least one limit.");
      return;
    }
    saveBudgetLimits(limits);
    setDraft(asDraft(limits));
    setError("");
    setMessage("Limits applied on this computer.");
  };
  return <details className="usage-budget">
    <summary>
      <ChevronRight size={14} className="usage-page-disclosure" aria-hidden="true" />
      <strong>Spending limits</strong><span>{summary}</span>
    </summary>
    <div className="usage-budget-body">
      {unreadable && <p role="alert">Saved limits couldn’t be read. Paid turns are paused. Saving new limits replaces the damaged counters.</p>}
      <p>Warn at 80% and pause new paid turns at the limit. Running turns keep going, so concurrent work and late reports can exceed a limit. Use provider limits for a firm cap.</p>
      <div className="usage-budget-inputs">
        {budgetKinds.map((kind) => <label key={kind}>
          <span>{budgetNames[kind]} (USD)</span>
          <input type="text" inputMode="decimal" autoComplete="off" placeholder="Off" value={draft[kind] ?? ""} maxLength={12}
            onChange={(event) => {
              setDraft({ ...draft, [kind]: event.target.value });
              setMessage(""); setError(""); setRemoving(false);
            }} />
        </label>)}
      </div>
      <p>Leave a field blank for no limit. Daily and monthly totals reset at the start of each local day and month. A thread includes its managed sub-agents, who share the sub-agent allowance for that thread.</p>
      <p>Counts estimated OpenAI, Claude and paid OpenRouter API-key turns started in Mythra on this computer while enabled. Excludes other apps, subscriptions, helpers and unpriced usage. Native sub-agents aren’t controlled separately. Dashboard prices and receipts can differ.</p>
      {data && <p>Tracking since {new Date(data.since).toLocaleString()}. Editing limits keeps these counters. See thread totals in Tools → Usage.</p>}
      <p>Changes apply immediately when saved here. Cancel in Settings won’t undo them.</p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {removing ? <>
        <p>Turn off all limits and erase these counters? Usage history will remain.</p>
        <div className="usage-budget-actions">
          <button type="button" className="secondary-button usage-page-small-button" onClick={() => setRemoving(false)}>Keep limits</button>
          <button type="button" className="secondary-button danger usage-page-small-button" onClick={() => {
            saveBudgetLimits(null); setDraft({}); setRemoving(false); setMessage("Limits off. Counters cleared.");
          }}>Turn off and clear</button>
        </div>
      </> : <div className="usage-budget-actions">
        {(data || unreadable) && <button type="button" className="secondary-button usage-page-small-button" onClick={() => {
          setRemoving(true); setMessage(""); setError("");
        }}>Turn off limits…</button>}
        <button type="button" className="primary-button usage-page-small-button" onClick={save}>Save limits</button>
      </div>}
    </div>
  </details>;
}
