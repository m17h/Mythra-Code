// What's left to run a provider on, shown before something that uses it starts (product.md §2.11):
// its plan's windows, or on an API key the credits and the spending limit closest to its end. The
// same words, meters and choice (left or used) as the Usage page. Only what the engine reports.
import type { EntityOf } from "@mythra/client";
import type { Billing } from "@mythra/protocol";
import { accountOf, MAIN } from "../composer/accounts.ts";
import { useMinute } from "../frame/clock.ts";
import { useRefreshLimits, useUsage, useUsageShow } from "./data.ts";
import s from "./Headroom.module.css";
import { Meter } from "./Meter.tsx";
import { pressingBudget } from "./math.ts";
import {
  budgetShare,
  byWindow,
  creditsShare,
  resetText,
  type Share,
  windowLabel,
  windowShare,
} from "./shown.ts";

interface Line {
  key: string;
  label: string;
  share: Share;
  detail?: string | null;
}

/** Said when there's nothing to measure. Spending limits count API keys and nothing else. */
const NOTHING: Record<Billing, string> = {
  subscription: "This plan hasn't reported how much of it is left.",
  apiKey: "An API key pays for it, with no spending limit set.",
  cloud: "Your cloud account pays for it. Spending limits don't count that.",
  unknown: "Mythra can't tell what pays for it. Spending limits don't count it.",
};

export function Headroom({
  provider,
  account,
}: {
  provider: EntityOf<"provider">;
  /** The sign-in it would run on; absent: the provider's default. */
  account?: string | undefined;
}) {
  const { limits, budgets, credits } = useUsage();
  const { show } = useUsageShow();
  const now = useMinute();
  useRefreshLimits();
  const { id, account: signIn } = accountOf(provider, account);
  const { billing } = (signIn ?? provider).auth;
  const lines: Line[] = [];
  if (billing === "subscription") {
    const own = limits.filter((l) => l.provider === provider.id && (l.account ?? MAIN) === id);
    for (const l of byWindow(own)) {
      lines.push({
        key: l.window,
        label: windowLabel(l.window),
        share: windowShare(l, show),
        detail: resetText(l, now),
      });
    }
  } else if (billing === "apiKey") {
    const credit = credits.find((c) => c.provider === provider.id);
    if (credit) lines.push({ key: "credits", label: "Credits", share: creditsShare(credit, show) });
    const budget = pressingBudget(budgets);
    if (budget) {
      lines.push({ key: "budget", label: "Spending limit", share: budgetShare(budget, show) });
    }
  }
  if (lines.length === 0) return <p className={s.none}>{NOTHING[billing]}</p>;
  return (
    <ul className={s.room} aria-label="What's left to run it on">
      {lines.map(({ key, label, share, detail }) => (
        <li key={key} className={s.line}>
          <span>{label}</span>
          <Meter percent={share.fill} near={share.near} />
          <span className={share.near ? `${s.figure} ${s.near}` : s.figure}>
            {share.near && <span className={s.dot} aria-hidden="true" />}
            {share.text}
          </span>
          <span className={s.detail}>{detail}</span>
        </li>
      ))}
    </ul>
  );
}
