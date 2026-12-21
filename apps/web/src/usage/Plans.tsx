import type { EntityOf } from "@mythra/client";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { type Budget, budgetPercent, type Credits, creditsNote, formatLimit } from "./math.ts";
import styles from "./Usage.module.css";

type Provider = EntityOf<"provider">;
type Limit = EntityOf<"providerLimit">;

/** A thin meter. `near` paints it in the accent: the usage meter near a limit (tokens.md). */
export function Meter({
  percent,
  near,
  width,
}: {
  percent: number | null;
  near?: boolean | undefined;
  width?: number | undefined;
}) {
  return (
    <span className={styles.meter} style={width ? { width } : undefined} aria-hidden="true">
      {percent !== null && (
        <i
          className={near ? styles.near : undefined}
          style={{ transform: `scaleX(${Math.min(100, Math.max(0, percent)) / 100})` }}
        />
      )}
    </span>
  );
}

const SCOPE_NAME: Record<Budget["scope"], string> = {
  daily: "daily",
  monthly: "monthly",
  thread: "thread",
  unknown: "",
};

/** Under the headline: the budget closest to its limit. */
export function BudgetLine({ budget }: { budget: Budget }) {
  const pct = budgetPercent(budget) ?? 0;
  const limit = formatLimit(budget.limitUsd ?? 0);
  const scope = SCOPE_NAME[budget.scope];
  const near = budget.state === "warning" || budget.state === "reached";
  return (
    <div className={styles.limitLine}>
      <Meter percent={pct} near={near} width={120} />
      {near && <span className={styles.needsDot} aria-hidden="true" />}
      <span className={near ? styles.nearText : undefined}>
        {budget.state === "reached"
          ? `Paused: your ${limit} ${scope} limit is reached`
          : `${pct}% of your ${limit} ${scope} limit`}
      </span>
    </div>
  );
}

const WINDOWS: Record<string, string> = {
  "5h": "5-hour window",
  weekly: "this week",
  daily: "today",
  monthly: "this month",
};

/** "weekly Opus" is a provider's per-model weekly window. */
function windowLabel(window: string): string {
  const known = WINDOWS[window];
  if (known) return known;
  const scoped = /^weekly (.+)$/.exec(window);
  return scoped ? `${scoped[1]} this week` : window;
}

function resetLabel(iso: string | undefined, now = new Date()): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const sameDay = at.toDateString() === now.toDateString();
  if (sameDay) {
    return `resets ${at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
  }
  const days = (at.getTime() - now.getTime()) / 86_400_000;
  if (days > 0 && days < 6)
    return `resets ${at.toLocaleDateString(undefined, { weekday: "long" })}`;
  return `resets ${at.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

/**
 * Subscription plans: only what each provider reports about its own limits. A plan with nothing
 * reported says so; a window whose share is unknown shows an empty track and "unknown". Above them,
 * the credits left on each ready provider key that reports them (`capabilities.credits`, M3.34), as
 * the provider last said; "unavailable" when it didn't.
 */
export function Plans({
  providers,
  limits,
  credits,
}: {
  providers: readonly Provider[];
  limits: readonly Limit[];
  credits: readonly Credits[];
}) {
  const plans = providers.filter(
    (p) => p.auth.billing === "subscription" || limits.some((l) => l.provider === p.id),
  );
  const keys = providers.flatMap((p) => {
    const c = p.status === "ready" && p.capabilities.credits === true;
    const own = c ? credits.find((x) => x.provider === p.id) : undefined;
    return own ? [{ p, own }] : [];
  });
  if (plans.length === 0 && keys.length === 0) return null;
  return (
    <div className={styles.plans}>
      {keys.map(({ p, own }) => {
        const note = creditsNote(own);
        return (
          <div key={`${p.id}:credits`} className={styles.plan}>
            <span className={styles.tm}>
              <ProviderLogo provider={p} />
              <span className={styles.truncate}>{p.displayName}</span>
            </span>
            <span
              className={
                note.empty ? `${styles.planCredits} ${styles.nearText}` : styles.planCredits
              }
            >
              {note.text}
            </span>
          </div>
        );
      })}
      {plans.map((p) => {
        const own = limits.filter((l) => l.provider === p.id);
        const name = (
          <span className={styles.tm}>
            <ProviderLogo provider={p} />
            <span className={styles.truncate}>{p.auth.label}</span>
          </span>
        );
        if (own.length === 0) {
          return (
            <div key={p.id} className={styles.plan}>
              {name}
              <span className={styles.planNone}>Its usage limits aren't reported</span>
            </div>
          );
        }
        return own.map((l, i) => {
          const pct = l.usedPercent === null ? null : Math.round(l.usedPercent);
          const reset = resetLabel(l.resetsAt);
          const window = windowLabel(l.window);
          return (
            <div key={`${p.id}:${l.window}`} className={styles.plan}>
              {i === 0 ? name : <span className={styles.windowName}>{window}</span>}
              <Meter percent={pct} />
              <span className={styles.planNote}>
                {pct === null ? "unknown" : `${pct}%`}
                {i === 0 && own.length > 1 ? ` · ${window}` : ""}
                {reset ? ` · ${reset}` : ""}
              </span>
            </div>
          );
        });
      })}
      {plans.length > 0 && (
        <p className={styles.planFoot}>Plans count toward their own limits, not your spend.</p>
      )}
    </div>
  );
}
