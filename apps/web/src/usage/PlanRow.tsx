// The top of Usage (M3.36): one compact row with each plan's limits as its provider reports them
// ("Claude Max 16% this week · resets Dec 27"), the credits left on a key that reports them
// (`capabilities.credits`, M3.34), and the spending limit closest to its end, which Settings ›
// Providers changes. Only what the engine reports; nothing here reads a provider's name.
import type { EntityOf } from "@mythra/client";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { useSettingsNav } from "../routes/nav.ts";
import { Button } from "../ui/Button.tsx";
import { Meter } from "./Meter.tsx";
import {
  type Budget,
  budgetPercent,
  type Credits,
  creditsNote,
  formatLimit,
  pressingBudget,
} from "./math.ts";
import styles from "./Usage.module.css";

type Provider = EntityOf<"provider">;
type Limit = EntityOf<"providerLimit">;

/** "16% this week", "38% of the 5-hour window", and a per-model window: "Fable 0% this week". */
function windowText(window: string, percent: number | null): string {
  const pct = percent === null ? "unknown" : `${percent}%`;
  switch (window) {
    case "5h":
      return `${pct} of the 5-hour window`;
    case "weekly":
      return `${pct} this week`;
    case "daily":
      return `${pct} today`;
    case "monthly":
      return `${pct} this month`;
  }
  const scoped = /^weekly (.+)$/.exec(window);
  return scoped ? `${scoped[1]} ${pct} this week` : `${pct} · ${window}`;
}

function resetLabel(iso: string | undefined, now = new Date()): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  if (at.toDateString() === now.toDateString()) {
    return `resets ${at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
  }
  const days = (at.getTime() - now.getTime()) / 86_400_000;
  if (days > 0 && days < 6) {
    return `resets ${at.toLocaleDateString(undefined, { weekday: "long" })}`;
  }
  return `resets ${at.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

const SCOPE_NAME: Record<Budget["scope"], string> = {
  daily: "daily",
  monthly: "monthly",
  thread: "thread",
  unknown: "",
};

export function PlanRow({
  providers,
  limits,
  credits,
  budgets,
}: {
  providers: readonly Provider[];
  limits: readonly Limit[];
  credits: readonly Credits[];
  budgets: readonly Budget[];
}) {
  const settings = useSettingsNav();
  const plans = providers.filter(
    (p) => p.auth.billing === "subscription" || limits.some((l) => l.provider === p.id),
  );
  const keys = providers.flatMap((p) => {
    const reports = p.status === "ready" && p.capabilities.credits === true;
    const own = reports ? credits.find((x) => x.provider === p.id) : undefined;
    return own ? [{ p, own }] : [];
  });
  const budget = pressingBudget(budgets);
  if (plans.length === 0 && keys.length === 0 && !budget) return null;
  return (
    <section className={styles.planRow} aria-label="Plan limits and credits">
      {plans.map((p) => (
        <Plan key={p.id} provider={p} windows={limits.filter((l) => l.provider === p.id)} />
      ))}
      {keys.map(({ p, own }) => {
        const note = creditsNote(own);
        return (
          <div key={`${p.id}:credits`} className={styles.planItem}>
            <span className={styles.planName}>
              <ProviderLogo provider={p} />
              <span className={styles.truncate}>{providerName(p)}</span>
            </span>
            <span className={note.empty ? styles.nearText : styles.planNote}>{note.text}</span>
          </div>
        );
      })}
      {budget && <Limit budget={budget} change={() => settings.open("providers")} />}
    </section>
  );
}

/** A plan and every window its provider reports; "aren't reported" when it reports none. */
function Plan({ provider, windows }: { provider: Provider; windows: readonly Limit[] }) {
  return (
    <div className={styles.planItem}>
      <span className={styles.planName}>
        <ProviderLogo provider={provider} />
        <span className={styles.truncate}>{provider.auth.label}</span>
      </span>
      {windows.length === 0 ? (
        <span className={styles.planNone}>Its limits aren't reported</span>
      ) : (
        windows.map((l) => {
          const pct = l.usedPercent === null ? null : Math.round(l.usedPercent);
          const reset = resetLabel(l.resetsAt);
          return (
            <span key={l.window} className={styles.window}>
              <Meter percent={pct} width={48} />
              <span>{windowText(l.window, pct)}</span>
              {reset && <span className={styles.reset}>· {reset}</span>}
            </span>
          );
        })
      )}
    </div>
  );
}

/** The spending limit closest to its end. Near it, a dot and the words in the accent. */
function Limit({ budget, change }: { budget: Budget; change: () => void }) {
  const pct = budgetPercent(budget) ?? 0;
  const limit = formatLimit(budget.limitUsd ?? 0);
  const scope = SCOPE_NAME[budget.scope];
  const near = budget.state === "warning" || budget.state === "reached";
  return (
    <div className={styles.planItem}>
      <span className={styles.window}>
        <Meter percent={pct} near={near} width={48} />
        {near && <span className={styles.needsDot} aria-hidden="true" />}
        <span className={near ? styles.nearText : undefined}>
          {budget.state === "reached"
            ? `Paused: your ${limit} ${scope} limit is reached`
            : `${pct}% of your ${limit} ${scope} spending limit`}
        </span>
      </span>
      <Button size="sm" variant="ghost" onClick={change}>
        Change
      </Button>
    </div>
  );
}
