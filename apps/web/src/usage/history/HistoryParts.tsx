// The smaller pieces of the usage history: summary tiles, the legend, a chart's table view, where
// each provider's numbers come from, and how the scan is doing. Provider names and logos come from
// the provider entities; nothing here branches on which provider it is.
import type { EntityOf } from "@mythra/client";
import { ProviderLogo, providerName } from "../../composer/ProviderLogo.tsx";
import { formatTokens, formatUsd } from "../math.ts";
import styles from "./History.module.css";
import { formatValue } from "./HistoryChart.tsx";
import type { CostWords } from "./historyBilling.ts";
import type { History, HistorySource, Stack } from "./historyData.ts";
import {
  amountValue,
  bucketTitle,
  type Measure,
  type Series,
  seriesValue,
} from "./historyFormat.ts";

type Provider = EntityOf<"provider">;

/**
 * The range in figures: the cost, named for the billing it covers (money spent on keys, or what
 * plan use would cost), then each token kind with what it would cost.
 */
export function HistoryTiles({ history, words }: { history: History; words: CostWords }) {
  const { tokens, cost, costUsd, unpricedTokens, requests } = history.total;
  const tiles = [
    {
      label: words.title,
      value: formatUsd(costUsd),
      sub:
        unpricedTokens > 0
          ? `Leaves out ${formatTokens(unpricedTokens)} tokens with no price`
          : words.sub,
    },
    {
      label: "Requests",
      value: requests.toLocaleString(),
      sub: `${history.models.length} ${history.models.length === 1 ? "model" : "models"}`,
    },
    { label: "Input", value: formatTokens(tokens.input), sub: formatUsd(cost.input) },
    { label: "Output", value: formatTokens(tokens.output), sub: formatUsd(cost.output) },
    { label: "Reasoning", value: formatTokens(tokens.reasoning), sub: "Part of output" },
    { label: "Cache reads", value: formatTokens(tokens.cacheRead), sub: formatUsd(cost.cacheRead) },
    {
      label: "Cache writes",
      value: formatTokens(tokens.cacheWrite),
      sub: formatUsd(cost.cacheWrite),
    },
  ];
  return (
    <dl className={styles.tiles}>
      {tiles.map((t) => (
        <div key={t.label} className={styles.tile}>
          <dt>{t.label}</dt>
          <dd className={styles.tileValue}>{t.value}</dd>
          <dd className={styles.tileSub}>{t.sub}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One swatch per series; pressing one takes it out of both charts or puts it back. */
export function Legend({
  series,
  hidden,
  onToggle,
}: {
  series: readonly Series[];
  hidden: ReadonlySet<string>;
  onToggle: (key: string) => void;
}) {
  const shown = series.filter((s) => !hidden.has(s.key)).length;
  return (
    <ul className={styles.legend} aria-label="Series">
      {series.map((s) => {
        const on = !hidden.has(s.key);
        return (
          <li key={s.key}>
            <button
              type="button"
              className={styles.legendItem}
              aria-pressed={on}
              disabled={on && shown === 1}
              data-tip={
                on ? `Hide ${s.label.toLowerCase()} in the charts` : `Show ${s.label.toLowerCase()}`
              }
              onClick={() => onToggle(s.key)}
            >
              <i className={styles.swatch} style={{ background: `var(--series-${s.slot})` }} />
              {s.label}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** A chart as a table: every group with each series and the total. */
export function BucketTable({
  measure,
  title,
  history,
  series,
  stack,
}: {
  measure: Measure;
  title: string;
  history: History;
  series: readonly Series[];
  stack: Stack;
}) {
  const { buckets, groupBy, timeZone } = history;
  return (
    <figure className={styles.chart}>
      <figcaption className={styles.chartHead}>
        <span className={styles.chartTitle}>{title}</span>
        <span className={styles.chartTotal}>
          {formatValue(amountValue(history.total, measure), measure)}
        </span>
      </figcaption>
      <div className={styles.tableScroll}>
        <table className={styles.tbl}>
          <thead>
            <tr>
              <th scope="col">
                {groupBy === "day" ? "Day" : groupBy === "week" ? "Week" : "Month"}
              </th>
              {series.map((s) => (
                <th key={s.key} scope="col">
                  {s.label}
                </th>
              ))}
              <th scope="col">Total</th>
            </tr>
          </thead>
          <tbody>
            {buckets.map((b) => (
              <tr key={b.key}>
                <th scope="row">{bucketTitle(b, groupBy, timeZone)}</th>
                {series.map((s) => (
                  <td key={s.key}>{formatValue(seriesValue(b, s, stack, measure), measure)}</td>
                ))}
                <td className={styles.cost}>
                  {formatValue(amountValue(b.amount, measure), measure)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

const SINCE = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

/** Who paid for a provider's use outside Mythra, as far as its logs tell (M3.37). */
const OUTSIDE: Record<string, string> = {
  logged: "Its logs say whether your sign-in or an API key paid.",
  plan: "Use outside Mythra counts as plan use; its logs don't say whether a key paid.",
  key: "It bills only its API key.",
};

function sourceText(s: HistorySource): string {
  const since = s.since ? `, since ${SINCE.format(new Date(s.since))}` : "";
  const count = `${s.requests.toLocaleString()} ${s.requests === 1 ? "request" : "requests"}`;
  if (s.record === "none") return "Doesn't keep a usage record on this computer.";
  if (s.record === "mythra") {
    return `Only its runs in Mythra${since} · ${count}. It keeps no usage log on this computer.`;
  }
  const outside = s.outside ? OUTSIDE[s.outside] : undefined;
  const logs =
    s.requests > 0
      ? `Usage logs on this computer and runs in Mythra${since} · ${count}.`
      : "No requests in the usage logs on this computer yet.";
  return outside ? `${logs} ${outside}` : logs;
}

/** Where each provider's numbers come from, whatever the range. */
export function HistorySources({
  sources,
  providers,
}: {
  sources: readonly HistorySource[];
  providers: ReadonlyMap<string, Provider>;
}) {
  return (
    <section className={styles.block} aria-labelledby="history-sources">
      <div className={styles.blockHead}>
        <h3 id="history-sources" className={styles.blockTitle}>
          Where these numbers come from
        </h3>
      </div>
      <ul className={styles.sources}>
        {sources.map((s) => {
          const p = providers.get(s.provider) ?? { id: s.provider };
          return (
            <li
              key={s.provider}
              className={styles.source}
              data-none={s.record === "none" || undefined}
            >
              <span className={styles.name}>
                <ProviderLogo provider={p} />
                <span>{providerName(p)}</span>
              </span>
              <span className={styles.sourceText}>{sourceText(s)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** How the scan of the provider logs is going, or why it stopped. */
export function ScanLine({ status }: { status: EntityOf<"usageHistoryStatus"> | null }) {
  if (!status) return null;
  if (status.state === "scanning") {
    return (
      <p className={styles.scan} role="status">
        <span className={styles.pulseDot} aria-hidden="true" />
        {status.files === 0
          ? "Looking for usage logs on this computer…"
          : `Reading usage logs: ${status.filesDone.toLocaleString()} of ${status.files.toLocaleString()} files`}
      </p>
    );
  }
  if (status.error)
    return <p className={styles.scanError}>The last scan stopped early: {status.error}</p>;
  return null;
}
