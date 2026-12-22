import {
  type KeyboardEvent,
  type MouseEvent,
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { count } from "../../locale.ts";
import { formatTokens, formatUsd } from "../math.ts";
import styles from "./History.module.css";
import type { History, Stack } from "./historyData.ts";
import {
  amountValue,
  bucketTitle,
  labelStep,
  type Measure,
  niceTicks,
  type Series,
  seriesValue,
  tickLabel,
  tickText,
  yearOf,
} from "./historyFormat.ts";

/** The group under the pointer or keyboard focus, shared by both charts; `chart` owns the tooltip. */
export interface Pointer {
  index: number;
  chart: Measure;
}

const GUTTER = 56;
const TOP = 20;
const PLOT_H = 168;
const BASE = TOP + PLOT_H;
const HEIGHT = BASE + 36;
const LABEL_W = 72;

export const formatValue = (v: number, measure: Measure) =>
  measure === "cost" ? formatUsd(v) : formatTokens(v);

/** A column part: square at the bottom, its top corners rounded by `r` when it's the cap. */
function partPath(x: number, top: number, w: number, h: number, r: number): string {
  const c = Math.min(r, w / 2, h);
  if (c < 0.5) return `M${x},${top + h}V${top}H${x + w}V${top + h}Z`;
  return `M${x},${top + h}V${top + c}A${c},${c} 0 0 1 ${x + c},${top}H${x + w - c}A${c},${c} 0 0 1 ${x + w},${top + c}V${top + h}Z`;
}

interface Part {
  slot: number;
  d: string;
}

const Column = memo(function Column({ parts, on }: { parts: readonly Part[]; on: boolean }) {
  return (
    <g className={styles.col} data-on={on || undefined}>
      {parts.map((p) => (
        <path key={p.slot} d={p.d} style={{ fill: `var(--series-${p.slot})` }} />
      ))}
    </g>
  );
});

/**
 * One stacked column chart over the history's groups (dataviz marks: columns at most 24px with a
 * 4px rounded cap, square at the baseline, a 2px surface gap between parts, a hairline grid). The
 * pointer or the arrow keys pick a group; one tooltip lists every series, and the same words go to
 * a live region for screen readers. Hidden series leave the stack but stay in the tooltip.
 */
export function HistoryChart({
  measure,
  title,
  history,
  series,
  hidden,
  stack,
  pointer,
  onPointer,
}: {
  measure: Measure;
  title: string;
  history: History;
  series: readonly Series[];
  hidden: ReadonlySet<string>;
  stack: Stack;
  pointer: Pointer | null;
  onPointer: (p: Pointer | null) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const watch = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined) setWidth(Math.round(w));
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const { buckets, groupBy, timeZone } = history;
  const n = buckets.length;
  const plotW = Math.max(0, width - GUTTER);
  const band = n > 0 ? plotW / n : 0;
  const barW = Math.min(24, Math.max(1, band - Math.max(2, band * 0.28)));
  const shown = useMemo(() => series.filter((s) => !hidden.has(s.key)), [series, hidden]);

  const geometry = useMemo(() => {
    const stacks = buckets.map((b) => shown.map((s) => seriesValue(b, s, stack, measure)));
    const totals = stacks.map((v) => v.reduce((a, x) => a + x, 0));
    const ticks = niceTicks(Math.max(0, ...totals));
    const top = ticks[ticks.length - 1] || 1;
    const y = (v: number) => BASE - (v / top) * PLOT_H;
    const columns = stacks.map((vals, i) => {
      const x = GUTTER + i * band + (band - barW) / 2;
      const segs: { slot: number; y0: number; y1: number }[] = [];
      let acc = 0;
      vals.forEach((v, k) => {
        const s = shown[k];
        if (!s || !(v > 0)) return;
        const y0 = y(acc);
        acc += v;
        segs.push({ slot: s.slot, y0, y1: y(acc) });
      });
      // A 2px surface gap at each inner boundary, carved 1px from each side.
      const parts: Part[] = [];
      segs.forEach((s, j) => {
        const bottom = j > 0 ? s.y0 - 1 : s.y0;
        const capTop = j < segs.length - 1 ? s.y1 + 1 : s.y1;
        const h = bottom - capTop;
        if (h >= 0.5) {
          parts.push({
            slot: s.slot,
            d: partPath(x, capTop, barW, h, j === segs.length - 1 ? 4 : 0),
          });
        }
      });
      const last = segs[segs.length - 1];
      if (parts.length === 0 && last) {
        parts.push({ slot: last.slot, d: partPath(x, BASE - 1.5, barW, 1.5, 0) });
      }
      return parts;
    });
    const peak = totals.length > 0 ? totals.indexOf(Math.max(...totals)) : -1;
    return { totals, ticks, y, columns, peak };
  }, [buckets, shown, stack, measure, band, barW]);

  const step = labelStep(n, Math.floor(plotW / LABEL_W), groupBy);
  const firstYear = n > 0 ? yearOf(buckets[0]?.key ?? "") : 0;
  const lastYear = n > 0 ? yearOf(buckets[n - 1]?.key ?? "") : 0;
  const showYears = firstYear !== lastYear || lastYear !== new Date().getFullYear();
  const at = pointer && pointer.index < n ? pointer.index : null;
  const mine = at !== null && pointer?.chart === measure;
  const center = (i: number) => GUTTER + (i + 0.5) * band;

  const words = (i: number): string => {
    const b = buckets[i];
    if (!b) return "";
    const parts = series.map(
      (s) => `${s.label} ${formatValue(seriesValue(b, s, stack, measure), measure)}`,
    );
    return `${bucketTitle(b, groupBy, timeZone)}: ${formatValue(amountValue(b.amount, measure), measure)} in all; ${parts.join(", ")}.`;
  };

  const onMove = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left - GUTTER;
    if (n === 0 || x < 0 || x >= plotW) {
      if (pointer?.chart === measure) onPointer(null);
      return;
    }
    const i = Math.min(n - 1, Math.floor(x / band));
    if (pointer?.index !== i || pointer.chart !== measure) onPointer({ index: i, chart: measure });
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (n === 0) return;
    if (e.key === "Escape") return onPointer(null);
    const from = at ?? n - 1;
    const moves: Record<string, number> = {
      ArrowLeft: from - 1,
      ArrowRight: from + 1,
      PageUp: from - 7,
      PageDown: from + 7,
      Home: 0,
      End: n - 1,
    };
    const next = moves[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onPointer({ index: Math.max(0, Math.min(n - 1, next)), chart: measure });
  };

  const tipBucket = mine && at !== null ? buckets[at] : undefined;
  const tipLeft = at !== null ? center(at) : 0;
  const flip = tipLeft > width * 0.6;
  const total = amountValue(history.total, measure);

  return (
    <figure className={styles.chart}>
      <figcaption className={styles.chartHead}>
        <span className={styles.chartTitle}>{title}</span>
        <span className={styles.chartTotal}>{formatValue(total, measure)}</span>
      </figcaption>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls; this is a chart the arrow keys read */}
      <div
        ref={wrap}
        className={styles.plot}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys read each group from here
        tabIndex={0}
        role="group"
        aria-label={`${title} per ${groupBy}. Use the arrow keys to read each ${groupBy}.`}
        onMouseMove={onMove}
        onMouseLeave={() => pointer?.chart === measure && onPointer(null)}
        onKeyDown={onKey}
        onFocus={() => at === null && n > 0 && onPointer({ index: n - 1, chart: measure })}
        onBlur={() => pointer?.chart === measure && onPointer(null)}
      >
        {width > 0 && (
          <svg
            width={width}
            height={HEIGHT}
            aria-hidden="true"
            data-active={at !== null || undefined}
          >
            {geometry.ticks.map((t, k) => (
              <g key={t}>
                <line
                  className={k === 0 ? styles.base : styles.grid}
                  x1={GUTTER}
                  x2={width}
                  y1={Math.round(geometry.y(t)) + 0.5}
                  y2={Math.round(geometry.y(t)) + 0.5}
                />
                <text className={styles.yTick} x={GUTTER - 10} y={geometry.y(t) + 4}>
                  {tickText(t, measure)}
                </text>
              </g>
            ))}
            <g className={styles.bars} style={{ transformOrigin: `0 ${BASE}px` }}>
              {geometry.columns.map((parts, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: groups are positional and stable
                <Column key={i} parts={parts} on={i === at} />
              ))}
            </g>
            {geometry.peak >= 0 && (geometry.totals[geometry.peak] ?? 0) > 0 && (
              <text
                className={styles.peak}
                x={Math.min(width - 2, Math.max(GUTTER + 2, center(geometry.peak)))}
                y={geometry.y(geometry.totals[geometry.peak] ?? 0) - 6}
                textAnchor={
                  center(geometry.peak) > width - 32
                    ? "end"
                    : center(geometry.peak) < GUTTER + 32
                      ? "start"
                      : "middle"
                }
              >
                {formatValue(geometry.totals[geometry.peak] ?? 0, measure)}
              </text>
            )}
            {buckets.map((b, i) => {
              if ((n - 1 - i) % step !== 0) return null;
              const x = center(i);
              const anchor = x > width - 28 ? "end" : x < GUTTER + 28 ? "start" : "middle";
              const prev = i - step >= 0 ? buckets[i - step] : undefined;
              const year = showYears && (!prev || yearOf(prev.key) !== yearOf(b.key));
              const lx = anchor === "end" ? width : anchor === "start" ? GUTTER : x;
              return (
                <text key={b.key} className={styles.xTick} x={lx} y={BASE + 16} textAnchor={anchor}>
                  {tickLabel(b.key, groupBy)}
                  {year && (
                    <tspan x={lx} dy={14}>
                      {yearOf(b.key)}
                    </tspan>
                  )}
                </text>
              );
            })}
          </svg>
        )}
        {tipBucket && (
          <div
            className={styles.tip}
            style={{
              left: tipLeft,
              transform: `translateX(${flip ? "calc(-100% - 14px)" : "14px"})`,
            }}
            aria-hidden="true"
          >
            <div className={styles.tipTitle}>{bucketTitle(tipBucket, groupBy, timeZone)}</div>
            <div className={styles.tipGrid}>
              {series.map((s) => (
                <div
                  key={s.key}
                  className={styles.tipRow}
                  data-off={hidden.has(s.key) || undefined}
                >
                  <i className={styles.lineKey} style={{ background: `var(--series-${s.slot})` }} />
                  <b>{formatValue(seriesValue(tipBucket, s, stack, measure), measure)}</b>
                  <span>{s.label}</span>
                </div>
              ))}
              <hr className={styles.tipRule} />
              <div className={styles.tipRow}>
                <i />
                <b>{formatValue(amountValue(tipBucket.amount, measure), measure)}</b>
                <span>
                  Total, {count(tipBucket.amount.requests)}{" "}
                  {tipBucket.amount.requests === 1 ? "request" : "requests"}
                </span>
              </div>
            </div>
            {stack === "kind" && tipBucket.amount.tokens.reasoning > 0 && (
              <div className={styles.tipNote}>
                Output includes{" "}
                {measure === "cost"
                  ? `${formatUsd(tipBucket.amount.cost.reasoning)} of reasoning`
                  : `${formatTokens(tipBucket.amount.tokens.reasoning)} reasoning tokens`}
              </div>
            )}
            {measure === "cost" && tipBucket.amount.unpricedTokens > 0 && (
              <div className={styles.tipNote}>
                Leaves out {formatTokens(tipBucket.amount.unpricedTokens)} tokens with no price
              </div>
            )}
          </div>
        )}
      </div>
      <div className={styles.srOnly} aria-live="polite">
        {mine && at !== null ? words(at) : ""}
      </div>
    </figure>
  );
}
