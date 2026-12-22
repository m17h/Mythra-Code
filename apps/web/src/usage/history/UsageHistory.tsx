import type { UsageHistoryGrouping } from "@mythra/protocol";
import { useMemo, useState } from "react";
import { providerName } from "../../composer/ProviderLogo.tsx";
import { useProviders } from "../../data/hooks.ts";
import { localTimeZone } from "../../locale.ts";
import { Button } from "../../ui/Button.tsx";
import { Segmented } from "../../ui/Field.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { useCapability, useUsage } from "../data.ts";
import { localDayKey } from "../math.ts";
import styles from "./History.module.css";
import { HistoryBreakdown } from "./HistoryBreakdown.tsx";
import { HistoryChart, type Pointer } from "./HistoryChart.tsx";
import { BucketTable, HistorySources, HistoryTiles, Legend, ScanLine } from "./HistoryParts.tsx";
import { BILLINGS, costWords } from "./historyBilling.ts";
import {
  type HistoryView,
  queryOf,
  type Stack,
  savedView,
  saveView,
  useUsageHistory,
} from "./historyData.ts";
import { daysTitle, rangeTitle, seriesOf, shownSource } from "./historyFormat.ts";

const PRESETS: readonly { value: HistoryView["range"]; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "month", label: "This month" },
  { value: "lastMonth", label: "Last month" },
  { value: "year", label: "This year" },
  { value: "all", label: "All time" },
];
const GROUPS: readonly { value: UsageHistoryGrouping; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
];
const STACKS: readonly { value: Stack; label: string }[] = [
  { value: "kind", label: "Token kind" },
  { value: "provider", label: "Provider" },
];
const SHOW: readonly { value: "chart" | "table"; label: string }[] = [
  { value: "chart", label: "Chart" },
  { value: "table", label: "Table" },
];

/**
 * All AI usage on this computer (decisions/0012), the Usage page's main part: every request the
 * user's AI tools logged here plus Mythra's own runs, over any range, priced from the pricing
 * table. The billing filter (M3.36) splits it into plan use, an equivalent cost, and what API keys
 * were billed, money spent; the words follow the answer on screen. The filters scope everything
 * under them; a refetch keeps the last answer on screen, dimmed.
 */
export function UsageHistorySection() {
  const supported = useCapability("usageHistory");
  const { history: status } = useUsage();
  const { providers } = useProviders();
  const [view, setView] = useState<HistoryView>(savedView);
  const update = (patch: Partial<HistoryView>) =>
    setView((v) => {
      const next = { ...v, ...patch };
      saveView(next);
      return next;
    });
  const timeZone = useMemo(localTimeZone, []);
  const query = useMemo(() => queryOf(view, timeZone), [view, timeZone]);
  const h = useUsageHistory(supported ? query : null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [pointer, setPointer] = useState<Pointer | null>(null);
  const [show, setShow] = useState<"chart" | "table">("chart");
  const data = h.data;
  const series = useMemo(
    () =>
      seriesOf(
        view.stack,
        (data?.sources ?? []).map((s) => ({
          id: s.provider,
          name: providerName(providers.get(s.provider) ?? { id: s.provider }),
          shown: shownSource(s, providers.has(s.provider)),
        })),
      ),
    [view.stack, data?.sources, providers],
  );
  if (supported === false) {
    return <p className={styles.state}>This engine doesn't report the usage history yet.</p>;
  }
  if (supported !== true) return null;

  const today = localDayKey(new Date());
  const custom = view.range === "custom";
  const label = custom
    ? daysTitle(view.from, view.to)
    : (PRESETS.find((p) => p.value === view.range)?.label ?? "");
  const toggle = (key: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const chartProps = { series, hidden, stack: view.stack, pointer, onPointer: setPointer };
  // The words of the answer on screen; before the first one, of the filter asked for.
  const words = costWords(data ? data.billing : view.billing);

  return (
    <section className={styles.section} aria-labelledby="history-title">
      <h2 id="history-title" className={styles.title}>
        All AI usage on this computer
      </h2>
      <p className={styles.sub}>
        Every request your AI tools logged on this computer, Mythra's runs included.
      </p>
      <ScanLine status={status} />

      <div className={styles.filters}>
        <Menu
          label="History range"
          trigger={(p) => (
            <Button {...p} aria-label={`History range: ${label}`}>
              {custom ? "Custom range" : label}
              <span className={styles.chev}>
                <Icon name="chevron-down" size={12} />
              </span>
            </Button>
          )}
        >
          {PRESETS.map((p) => (
            <MenuItem
              key={p.value}
              checked={view.range === p.value}
              onSelect={() => update({ range: p.value })}
            >
              {p.label}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem checked={custom} onSelect={() => update({ range: "custom" })}>
            Custom range…
          </MenuItem>
        </Menu>
        {custom && (
          <span className={styles.custom}>
            <input
              type="date"
              className={styles.date}
              aria-label="From"
              value={view.from}
              max={view.to || today}
              onChange={(e) => update({ from: e.target.value })}
            />
            <span className={styles.dash} aria-hidden="true">
              –
            </span>
            <input
              type="date"
              className={styles.date}
              aria-label="To"
              value={view.to}
              min={view.from}
              max={today}
              onChange={(e) => update({ to: e.target.value })}
            />
          </span>
        )}
        <Segmented
          label="Billing"
          options={BILLINGS}
          value={view.billing}
          onChange={(billing) => update({ billing })}
        />
        <Segmented
          label="Group by"
          options={GROUPS}
          value={view.groupBy}
          onChange={(groupBy) => update({ groupBy })}
        />
        {data && (
          <span className={styles.span}>{rangeTitle(data.start, data.end, data.timeZone)}</span>
        )}
      </div>
      <p className={styles.basis}>{words.basis}</p>

      {custom && !query ? (
        <p className={styles.state}>Pick a start day on or before the end day.</p>
      ) : h.error && !data ? (
        <div className={styles.state}>
          <p>Couldn't load the usage history: {h.error}</p>
          <Button size="sm" onClick={h.retry}>
            Try again
          </Button>
        </div>
      ) : !data ? (
        <div aria-busy="true">
          <div className={styles.tilesSkeleton} />
          <div className={styles.skeleton} />
        </div>
      ) : (
        <div className={styles.body} data-dimmed={h.refreshing || undefined}>
          {h.error && <p className={styles.scanError}>Couldn't refresh: {h.error}</p>}
          {data.total.requests === 0 ? (
            <p className={styles.state}>
              {status?.state === "scanning"
                ? "Still reading the usage logs on this computer…"
                : words.empty}
            </p>
          ) : (
            <>
              <HistoryTiles history={data} words={words} />
              <div className={styles.chartsHead}>
                <Legend series={series} hidden={hidden} onToggle={toggle} />
                <div className={styles.toggles}>
                  <Segmented
                    label="Stack the charts by"
                    options={STACKS}
                    value={view.stack}
                    onChange={(stack) => {
                      setHidden(new Set());
                      update({ stack });
                    }}
                  />
                  <Segmented label="Show as" options={SHOW} value={show} onChange={setShow} />
                </div>
              </div>
              {show === "chart" ? (
                <>
                  <HistoryChart measure="cost" title={words.title} {...chartProps} history={data} />
                  <HistoryChart measure="tokens" title="Tokens" {...chartProps} history={data} />
                </>
              ) : (
                <>
                  <BucketTable
                    measure="cost"
                    title={words.title}
                    history={data}
                    series={series}
                    stack={view.stack}
                  />
                  <BucketTable
                    measure="tokens"
                    title="Tokens"
                    history={data}
                    series={series}
                    stack={view.stack}
                  />
                </>
              )}
              <HistoryBreakdown history={data} providers={providers} costLabel={words.column} />
            </>
          )}
          <HistorySources
            sources={data.sources.filter((s) => shownSource(s, providers.has(s.provider)))}
            providers={providers}
          />
          <p className={styles.foot}>
            Estimated at API prices from the pricing table dated {data.pricingTableDate}. Input
            leaves out cache reads and writes, which have their own prices; output includes
            reasoning. A model with no price counts its tokens but adds nothing to the estimate.
          </p>
        </div>
      )}
    </section>
  );
}
