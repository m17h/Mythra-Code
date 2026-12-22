// Spending limits (product.md §2.17, lifecycle.md §4.4), a row in Settings › Providers under the
// providers that opens onto the limits, and is open already while one needs a look: shown only while a provider is billed to an API key (`billsKey`), or while a limit is
// still set so it can be turned off. Off by default. A limit counts API-key billing across every
// provider together (a budget names no provider). At 80% it warns; at 100% new paid runs wait
// (running ones finish) until the limit is raised, its period starts again, or a held run is allowed
// once. Figures read as what's left or what's used, as chosen in Settings › General (M3.37); the
// warning comes at the same point either way. All of it is what the engine reports; nothing here
// reads a provider's name.
import type { EntityOf } from "@mythra/client";
import type { BudgetInput } from "@mythra/protocol";
import { type FormEvent, type KeyboardEvent, useEffect, useState } from "react";
import { providerName } from "../composer/ProviderLogo.tsx";
import { useCommand } from "../data/commands.ts";
import { useClient, useDesk, useSelector } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { TextField } from "../ui/Field.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useCapability, useUsage, useUsageShow } from "../usage/data.ts";
import { Meter } from "../usage/Meter.tsx";
import {
  type Budget,
  billsKey,
  budgetPercent,
  formatLimit,
  formatUsd,
  limitsOffered,
  nextBudgets,
  parseLimit,
} from "../usage/math.ts";
import { budgetShare, type UsageShow } from "../usage/shown.ts";
import foldStyles from "./Fold.module.css";
import { Fold } from "./Fold.tsx";
import styles from "./SpendingLimits.module.css";

type Provider = EntityOf<"provider">;
type DeskEntry = EntityOf<"deskEntry">;
type Scope = BudgetInput["scope"];

const PERIOD: Record<Scope, { name: string; resets: string; spent: string }> = {
  daily: { name: "Daily", resets: "Starts again at midnight", spent: "today" },
  monthly: { name: "Monthly", resets: "Starts again on the 1st", spent: "this month" },
  thread: { name: "Thread", resets: "Covers the thread's whole life", spent: "in this thread" },
};

/** "Codex", "Codex and OpenRouter", "Claude Code, Codex and OpenRouter". */
function joined(names: readonly string[]): string {
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function explain(keyed: readonly string[]): string {
  if (keyed.length === 0) {
    return "No provider is billed to an API key now, so these limits count nothing until one is.";
  }
  return keyed.length === 1
    ? `For ${keyed[0]}, billed to your API key. Plans don't count here.`
    : `For ${joined(keyed)} together, billed to API keys. Plans don't count here.`;
}

export function SpendingLimits({
  providers,
  rev,
}: {
  providers: readonly Provider[];
  /** The settings revision `limits.set` is guarded by. */
  rev: number | undefined;
}) {
  // The engine keeps budgets in its usage port and doesn't announce "spendingLimits" yet.
  const limitsCap = useCapability("spendingLimits");
  const usageCap = useCapability("usage");
  const supported = limitsCap === undefined ? undefined : limitsCap || usageCap;
  const { budgets } = useUsage();
  const { entries } = useDesk();
  const { show } = useUsageShow();
  const [asked, setAsked] = useState<boolean>();
  if (!limitsOffered(providers, budgets)) return null;

  const keyed = [...new Set(providers.filter(billsKey).map((p) => providerName(p)))];
  const held = entries.filter((e) => e.kind === "spendingLimit" && !e.parentThreadId);
  // A budget kind this build doesn't know would be deleted by limits.set, so nothing can change.
  const frozen = budgets.some((b) => b.scope === "unknown");
  const on = (scope: Scope) => budgets.find((b) => b.scope === scope && b.limitUsd !== null);
  const placed = new Set<string>();
  const heldFor = (b: Budget | undefined) => {
    if (!b) return [];
    const mine = held.filter((e) => e.refs.budgetId === b.id);
    for (const e of mine) placed.add(e.id);
    return mine;
  };
  const row = (scope: Scope, budget: Budget | undefined, key: string, title?: string) => (
    <BudgetRow
      key={key}
      scope={scope}
      budget={budget}
      budgets={budgets}
      held={heldFor(budget)}
      rev={rev}
      title={title}
      show={show}
    />
  );
  const rows = [
    row("daily", on("daily"), "daily"),
    row("monthly", on("monthly"), "monthly"),
    ...budgets
      .filter((b) => b.scope === "thread" && b.limitUsd !== null)
      .map((b) => row("thread", b, b.id, held.find((e) => e.threadId === b.threadId)?.title)),
  ];
  const unplaced = held.filter((e) => !placed.has(e.id));

  const set = budgets.filter((b) => b.state !== "off" && b.limitUsd !== null);
  const reached = set.some((b) => b.state === "reached");
  const near = reached || set.some((b) => b.state === "warning");

  return (
    <Fold
      icon={<Icon name="gauge" size={16} />}
      title="Spending limits"
      state={
        <>
          {near ? (
            <span className={`${styles.pressing} ${styles.nearText}`}>
              <span className={styles.needsDot} aria-hidden="true" />
              {reached ? "Limit reached" : "Near a limit"}
            </span>
          ) : (
            <span>{set.length ? "On" : "Off"}</span>
          )}
          <span className={foldStyles.detail} data-tip-overflow="">
            {summary(set, held.length)}
          </span>
        </>
      }
      open={asked ?? (near || held.length > 0)}
      onToggle={setAsked}
    >
      <p className={styles.explain}>{explain(keyed)}</p>
      {supported === false ? (
        <p className={styles.state}>This engine can't keep spending limits yet.</p>
      ) : (
        <>
          {frozen && (
            <p className={styles.frozen}>
              The engine has a kind of limit this version can't show. Update Mythra Code to change
              limits here.
            </p>
          )}
          {rows}
          {unplaced.length > 0 && <HeldRuns entries={unplaced} reached />}
        </>
      )}
    </Fold>
  );
}

/** The limits that are on, in a line: "Daily $20 · Monthly $200". */
function summary(set: readonly Budget[], waiting: number): string {
  if (waiting > 0) return waiting === 1 ? "1 paid run is waiting" : `${waiting} paid runs waiting`;
  if (!set.length) return "For what you pay by the token";
  return set
    .flatMap((b) =>
      b.scope === "unknown" || b.limitUsd === null
        ? []
        : [`${PERIOD[b.scope].name} ${formatLimit(b.limitUsd)}`],
    )
    .join(" · ");
}

function BudgetRow({
  scope,
  budget,
  budgets,
  held,
  rev,
  title,
  show,
}: {
  scope: Scope;
  budget: Budget | undefined;
  budgets: readonly Budget[];
  held: readonly DeskEntry[];
  rev: number | undefined;
  title?: string | undefined;
  show: UsageShow;
}) {
  const set = useCommand("limits.set");
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string>();
  const period = PERIOD[scope];
  const state = budget?.state ?? "off";
  const pct = budget ? budgetPercent(budget) : null;
  const share = budget ? budgetShare(budget, show) : null;
  const blocked =
    set.disabled || rev === undefined || nextBudgets(budgets, { scope, limitUsd: null }) === null;

  const save = async (limitUsd: number | null) => {
    const next = nextBudgets(budgets, { scope, threadId: budget?.threadId, limitUsd });
    if (rev === undefined || !next) return;
    const res = await set.run({ budgets: next }, { expectRev: rev });
    if (res) setDraft(null);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseLimit(draft ?? "");
    if ("error" in parsed) {
      setInvalid(parsed.error);
      return;
    }
    void save(parsed.usd);
  };
  const cancelOnEsc = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    setDraft(null);
  };
  const edit = () => {
    setInvalid(undefined);
    setDraft(budget?.limitUsd ? String(budget.limitUsd) : "");
  };

  const spentNote = budget ? `${formatUsd(budget.spentUsd)} spent ${period.spent}` : null;
  return (
    <div className={styles.budget} data-state={state}>
      <div className={styles.budgetMain}>
        <div className={styles.budgetName}>
          <span className={styles.truncate}>
            {scope === "thread" ? (title ?? "A thread") : period.name}
          </span>
          <span className={styles.budgetSub}>{period.resets}</span>
        </div>
        {draft === null ? (
          <>
            {share ? (
              <div className={styles.budgetBar}>
                <Meter percent={share.fill} near={share.near} />
                <span className={styles.budgetFigures}>{share.text}</span>
              </div>
            ) : (
              <span className={styles.budgetOff}>Off</span>
            )}
            <div className={styles.budgetActions}>
              {budget ? (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void save(null)}
                    disabled={blocked}
                  >
                    Turn off
                  </Button>
                  <Button
                    size="sm"
                    variant={state === "reached" ? "key" : "default"}
                    onClick={edit}
                    disabled={blocked}
                  >
                    {state === "reached" ? "Raise limit" : "Change"}
                  </Button>
                </>
              ) : (
                <Button size="sm" onClick={edit} disabled={blocked}>
                  Set limit
                </Button>
              )}
            </div>
          </>
        ) : (
          <form className={styles.editor} onSubmit={submit} onKeyDown={cancelOnEsc}>
            <TextField
              label={`${period.name} limit in dollars`}
              inputMode="decimal"
              value={draft}
              autoFocus
              onChange={(e) => {
                setDraft(e.target.value);
                setInvalid(undefined);
              }}
              error={invalid}
              hint={
                spentNote
                  ? `${spentNote}. New paid runs wait at the limit; running ones finish.`
                  : "New paid runs wait at the limit; running ones finish. You're warned at 80%."
              }
            />
            <div className={styles.editorActions}>
              <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" variant="key" busy={set.pending} disabled={blocked}>
                Save limit
              </Button>
            </div>
          </form>
        )}
      </div>
      {budget && state !== "off" && draft === null && (
        <Status state={state} pct={pct} show={show} />
      )}
      {set.error && <p className={styles.error}>{set.error}</p>}
      {held.length > 0 && <HeldRuns entries={held} reached={state === "reached"} />}
    </div>
  );
}

/**
 * Status is a dot, a word and a colour together, never the colour alone. It comes from the engine's
 * state, so the choice of what's left or used changes only its words.
 */
function Status({
  state,
  pct,
  show,
}: {
  state: Budget["state"];
  pct: number | null;
  show: UsageShow;
}) {
  if (state !== "warning" && state !== "reached") return null;
  const share = show === "used" ? `${pct}% used` : `${Math.max(0, 100 - (pct ?? 0))}% left`;
  return (
    <p className={`${styles.status} ${styles.nearText}`}>
      <span className={styles.needsDot} aria-hidden="true" />
      {state === "warning"
        ? `${share}: near the limit. New paid runs still start.`
        : "Limit reached: new paid runs are paused. Running ones finish."}
    </p>
  );
}

function HeldRuns({ entries, reached }: { entries: readonly DeskEntry[]; reached: boolean }) {
  return (
    <div className={styles.held}>
      <p className={styles.heldTitle}>
        {entries.length === 1 ? "1 paid run is waiting" : `${entries.length} paid runs are waiting`}
        {reached ? " for the limit" : ". There's room under the limit again"}
      </p>
      {entries.map((e) => (
        <HeldRun key={e.id} entry={e} reached={reached} />
      ))}
    </div>
  );
}

/** The queue entry a held run is, from its thread's topic (opened while the row is shown). */
function useQueueEntry(threadId: string | undefined, queueEntryId: string | undefined) {
  const client = useClient();
  useEffect(() => {
    if (!threadId) return;
    return client.subscribe("thread", { threadId: threadId as never }).unsubscribe;
  }, [client, threadId]);
  return useSelector((s) => (queueEntryId ? s.entities.queueEntry.get(queueEntryId) : undefined));
}

function HeldRun({ entry, reached }: { entry: DeskEntry; reached: boolean }) {
  const q = useQueueEntry(entry.threadId, entry.refs.queueEntryId);
  const allow = useCommand("limits.allowOnce");
  const held = q?.state === "held" && q.hold?.reason === "spendingLimit";
  return (
    <div className={styles.heldRow}>
      <span className={styles.truncate}>{entry.title}</span>
      {allow.error && <span className={styles.error}>{allow.error}</span>}
      <Button
        size="sm"
        busy={allow.pending}
        disabled={allow.disabled || !held}
        {...(reached ? { tip: "Start this run once; the limit stays" } : {})}
        onClick={() => q && void allow.run({ queueEntryId: q.id }, { expectRev: q.rev })}
      >
        {reached ? "Allow once" : "Resume"}
      </Button>
    </div>
  );
}
