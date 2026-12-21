// The top of Usage (M3.36, M3.37): every limit on what you can run, one aligned line per window.
// Each plan's windows ("5-hour", "This week", a model's week) sit under its name, then the credits
// left on a key that reports them (`capabilities.credits`, M3.34), then the spending limit closest to
// its end, which Settings › Providers changes. Label, meter, figure and reset are columns, so the
// same kind of window sits in the same place for every provider. Figures read as what's left or
// what's used, as chosen here or in Settings › General. A plan's figures say how old they are once
// that's a minute or more; the engine keeps them, so nothing goes blank while it reads again. A
// provider with two or more signed-in plan accounts (M3.38) shows its windows pooled, with a button
// that lists each account's own (PlanAccounts.tsx). Only what the engine reports; nothing here reads
// a provider's name.
import type { EntityOf } from "@mythra/client";
import type { ReactNode } from "react";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { useMinute } from "../frame/clock.ts";
import { useSettingsNav } from "../routes/nav.ts";
import { Button } from "../ui/Button.tsx";
import { Segmented } from "../ui/Field.tsx";
import { useUsageShow } from "./data.ts";
import { Meter } from "./Meter.tsx";
import { type Budget, type Credits, pressingBudget } from "./math.ts";
import { PlanAccounts } from "./PlanAccounts.tsx";
import s from "./PlanRow.module.css";
import { distinctSignIns, type Pooled, pooledShare, poolWindows } from "./pooled.ts";
import {
  ageText,
  budgetShare,
  byWindow,
  creditsShare,
  resetText,
  type Share,
  type UsageShow,
  windowLabel,
  windowShare,
} from "./shown.ts";

type Provider = EntityOf<"provider">;
type Limit = EntityOf<"providerLimit">;

/** One line of the grid: what it is, how much, and when it changes. */
interface Line {
  key: string;
  label: string;
  share: Share;
  detail?: string | null | undefined;
  /** The detail says something needs you (a limit reached), so it takes the accent too. */
  urgent?: boolean | undefined;
  action?: ReactNode;
}

interface Group {
  key: string;
  name: ReactNode;
  age?: string | null | undefined;
  lines: Line[];
}

const SCOPE_LABEL: Record<Budget["scope"], string> = {
  daily: "Daily",
  monthly: "Monthly",
  thread: "Thread",
  unknown: "Limit",
};

const SHOW_OPTIONS = [
  { value: "remaining", label: "Left" },
  { value: "used", label: "Used" },
] as const satisfies readonly { value: UsageShow; label: string }[];

function planLines(windows: readonly Limit[], show: UsageShow, now: number): Line[] {
  if (windows.length === 0) {
    return [
      { key: "none", label: "Limits", share: { text: "not reported", fill: null, near: false } },
    ];
  }
  return byWindow(windows).map((l) => ({
    key: l.window,
    label: windowLabel(l.window),
    share: windowShare(l, show),
    detail: resetText(l, now),
  }));
}

/** A pooled window's line: its reset is the soonest, and it says when it counts only some accounts. */
function pooledLines(pooled: readonly Pooled[], of: number, show: UsageShow, now: number): Line[] {
  if (pooled.length === 0) {
    return [
      { key: "none", label: "Limits", share: { text: "not reported", fill: null, near: false } },
    ];
  }
  return byWindow(pooled).map((p) => ({
    key: p.window,
    label: windowLabel(p.window),
    share: pooledShare(p, show),
    detail: [
      resetText({ resetsAt: p.resetsAt }, now),
      p.partial ? `${p.accounts.length} of ${of} accounts` : null,
    ]
      .filter(Boolean)
      .join(" · "),
  }));
}

/** A provider's accounts signed in on a plan, so they have plan limits to pool; one per person. */
const onPlan = (p: Provider) =>
  distinctSignIns(
    (p.accounts ?? []).filter((a) => a.status === "ready" && a.auth.billing === "subscription"),
  );

function creditsLine(c: Credits, show: UsageShow): Line {
  const resets = c.bound === "key" && c.resets ? `resets ${c.resets}` : null;
  const empty = c.remainingUsd !== null && c.remainingUsd <= 0;
  return {
    key: "credits",
    label: c.bound === "key" ? "Key limit" : "Credits",
    share: creditsShare(c, show),
    detail: empty ? "New paid runs can't start" : resets,
    urgent: empty,
  };
}

function budgetLine(b: Budget, show: UsageShow, change: () => void): Line {
  const share = budgetShare(b, show);
  return {
    key: b.id,
    label: SCOPE_LABEL[b.scope],
    share,
    detail:
      b.state === "reached"
        ? "New paid runs are paused"
        : b.state === "warning"
          ? "Near the limit"
          : null,
    urgent: share.near,
    action: (
      <Button size="sm" variant="ghost" onClick={change}>
        Change
      </Button>
    ),
  };
}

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
  const now = useMinute();
  const choice = useUsageShow();
  const show = choice.show;
  const groups: Group[] = [];
  for (const p of providers) {
    const mine = limits.filter((l) => l.provider === p.id);
    const members = onPlan(p);
    if (members.length > 1) {
      const pooled = poolWindows(
        mine,
        String(p.id),
        members.map((a) => a.id),
        now,
      );
      groups.push({
        key: p.id,
        name: (
          <>
            <Name logo={<ProviderLogo provider={p} />} text={providerName(p)} />
            <PlanAccounts
              providerName={providerName(p)}
              accounts={members}
              limits={mine}
              pooled={pooled}
              show={show}
              now={now}
            />
          </>
        ),
        age: ageText(
          mine.map((w) => w.asOf),
          now,
        ),
        lines: pooledLines(pooled, members.length, show, now),
      });
      continue;
    }
    // One plan: the signed-in account's windows, else the user's own sign-in's.
    const only = members[0];
    const account = only?.id ?? "main";
    const windows = mine.filter((l) => (l.account ?? "main") === account);
    if (p.auth.billing !== "subscription" && windows.length === 0) continue;
    groups.push({
      key: p.id,
      name: <Name logo={<ProviderLogo provider={p} />} text={only?.auth.label ?? p.auth.label} />,
      age: ageText(
        windows.map((w) => w.asOf),
        now,
      ),
      lines: planLines(windows, show, now),
    });
  }
  for (const p of providers) {
    const reports = p.status === "ready" && p.capabilities.credits === true;
    const own = reports ? credits.find((x) => x.provider === p.id) : undefined;
    if (!own) continue;
    groups.push({
      key: `${p.id}:credits`,
      name: <Name logo={<ProviderLogo provider={p} />} text={providerName(p)} />,
      lines: [creditsLine(own, show)],
    });
  }
  const budget = pressingBudget(budgets);
  if (budget) {
    groups.push({
      key: "budget",
      name: <Name text="Spending limit" />,
      lines: [budgetLine(budget, show, () => settings.open("providers"))],
    });
  }
  const first = groups[0]?.lines[0];
  if (!first) return null;
  // The choice sits in the first line's last column: top right, beside what it changes.
  const toggle = (
    <Segmented
      size="sm"
      label="Show limits as"
      options={SHOW_OPTIONS}
      value={show}
      disabled={choice.disabled}
      onChange={choice.set}
    />
  );
  first.action = first.action ? (
    <>
      {toggle}
      {first.action}
    </>
  ) : (
    toggle
  );
  return (
    <section className={s.box} aria-label="Plan limits and credits">
      {groups.map((g) => (
        <div key={g.key} className={s.group}>
          <div className={s.name} style={{ gridRow: `span ${g.lines.length}` }}>
            {g.name}
            {g.age && <span className={s.age}>{g.age}</span>}
          </div>
          {g.lines.map((line) => (
            <LineRow key={line.key} line={line} />
          ))}
        </div>
      ))}
    </section>
  );
}

function Name({ logo, text }: { logo?: ReactNode; text: string }) {
  return (
    <span className={s.nameText}>
      {logo ?? <span className={s.logoSpace} aria-hidden="true" />}
      <span className={s.truncate}>{text}</span>
    </span>
  );
}

/** Label, meter, figure, then when it changes. Near its end: a dot and the words in the accent. */
function LineRow({ line }: { line: Line }) {
  const { share } = line;
  return (
    <div className={s.line}>
      <span className={s.label}>{line.label}</span>
      <Meter percent={share.fill} near={share.near} />
      <span className={share.near ? `${s.figure} ${s.near}` : s.figure}>
        {share.near && <span className={s.dot} aria-hidden="true" />}
        {share.text}
      </span>
      <span className={line.urgent ? `${s.detail} ${s.near}` : s.detail}>{line.detail}</span>
      <span className={s.action}>{line.action}</span>
    </div>
  );
}
