import { useMemo, useState } from "react";
import { useProviders } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { Breakdown } from "./Breakdown.tsx";
import { DayChart } from "./DayChart.tsx";
import {
  useCapability,
  useRefreshCredits,
  useSpendToday,
  useUsage,
  useUsageQuery,
} from "./data.ts";
import { UsageHistorySection } from "./history/UsageHistory.tsx";
import { Limits } from "./Limits.tsx";
import {
  formatUsd,
  localDayKey,
  pressingBudget,
  RANGES,
  type Range,
  rangeDays,
  spendByDay,
  totalSpent,
} from "./math.ts";
import { BudgetLine, Plans } from "./Plans.tsx";
import styles from "./Usage.module.css";

const RANGE_KEY = "mythra.usage.range";
const SPENT_IN: Record<Range, string> = {
  today: "Spent on API keys today",
  "7d": "Spent on API keys in the last 7 days",
  "30d": "Spent on API keys in the last 30 days",
  month: "Spent on API keys this month",
};

function savedRange(): Range {
  try {
    const v = localStorage.getItem(RANGE_KEY);
    return RANGES.some((r) => r.value === v) ? (v as Range) : "7d";
  } catch {
    return "7d";
  }
}

/**
 * Usage (product.md §2.17, round 3.2 `s-usage`): what runs on this PC cost and used. API-key spend
 * is the headline; subscription plans show only what their provider reports, and "in plan" instead
 * of dollars. Spending limits sit under the chart. Everything here is what the engine reports.
 */
export function UsagePage() {
  const [range, setRange] = useState<Range>(savedRange);
  const pick = (r: Range) => {
    setRange(r);
    try {
      localStorage.setItem(RANGE_KEY, r);
    } catch {}
  };
  const supported = useCapability("usage");
  const usage = useUsage();
  const { providers } = useProviders();
  const providerList = useMemo(() => [...providers.values()], [providers]);
  useRefreshCredits(providerList);
  const today = useSpendToday();
  const days = useUsageQuery(range, ["day"]);
  const todayKey = localDayKey(new Date());
  const series = useMemo(
    () => (days.rows ? spendByDay(rangeDays(range, todayKey), days.rows) : null),
    [days.rows, range, todayKey],
  );
  const spent =
    range === "today" ? today : days.rows ? totalSpent(days.rows.map((r) => r.amount)) : undefined;
  const budget = pressingBudget(usage.budgets);
  const daily = usage.budgets.find((b) => b.scope === "daily" && b.state !== "off");
  const rangeLabel = RANGES.find((r) => r.value === range)?.label ?? "";

  return (
    <div className={styles.scroll}>
      <div className={styles.page} data-flip="page" data-flip-x="center">
        <div className={styles.head}>
          <div>
            <h1 className={styles.title}>Usage</h1>
            <p className={styles.sub}>Every run on this PC, by what it cost and what it used.</p>
          </div>
          <Menu
            label="Range"
            align="end"
            trigger={(p) => (
              <Button {...p} variant="ghost" aria-label={`Range: ${rangeLabel}`}>
                {rangeLabel}
                <span className={styles.chev}>
                  <Icon name="chevron-down" size={12} />
                </span>
              </Button>
            )}
          >
            {RANGES.map((r) => (
              <MenuItem key={r.value} checked={r.value === range} onSelect={() => pick(r.value)}>
                {r.label}
              </MenuItem>
            ))}
          </Menu>
        </div>

        {supported === false ? (
          <p className={styles.lead}>This engine doesn't report usage yet.</p>
        ) : (
          <>
            <section className={styles.top} aria-label="Spend and plans">
              <div>
                {spent === undefined ? (
                  <div className={styles.heroSkeleton} aria-busy="true" />
                ) : (
                  <div className={styles.hero}>{spent === null ? "Unknown" : formatUsd(spent)}</div>
                )}
                <div className={styles.heroSub}>
                  {spent === null
                    ? "A model that ran isn't in the pricing table, so its cost is unknown."
                    : SPENT_IN[range]}
                </div>
                {budget && <BudgetLine budget={budget} />}
              </div>
              <Plans providers={providerList} limits={usage.limits} credits={usage.credits} />
            </section>

            {range !== "today" && (
              <DayChart
                days={series}
                today={todayKey}
                dailyLimit={daily?.limitUsd ?? null}
                dimmed={days.refreshing && series !== null}
                error={days.error}
                retry={days.retry}
              />
            )}

            <Limits providers={providerList} budgets={usage.budgets} />
            <Breakdown range={range} rangeLabel={rangeLabel} providers={providers} />
            <UsageHistorySection />
          </>
        )}
      </div>
    </div>
  );
}
