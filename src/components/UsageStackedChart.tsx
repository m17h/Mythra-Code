import { useMemo, useState } from "react";

export interface StackedSeries {
  id: string;
  label: string;
  /** 1–6: the theme's --chart-N colour; fixed per entity, never by rank. */
  slot: number;
}

export interface StackedPeriod {
  key: number;
  /** Axis tick, e.g. "Dec 6". */
  short: string;
  /** Tooltip heading, e.g. "Sat, Dec 6". */
  long: string;
  /** One value per series, in series order. */
  values: number[];
}

function niceCeiling(value: number): number {
  if (value <= 0) return 0;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (value <= step * power) return step * power;
  return 10 * power;
}

/**
 * Stacked columns over consecutive periods. Each column is one period; its
 * segments are the series, bottom to top in series order, separated by a 2px
 * surface gap. Hovering (or focusing) a column shows every series' value and
 * the total. The plot is a visual summary: callers also offer a table.
 */
export function UsageStackedChart({ series, periods, format, label }: {
  series: StackedSeries[];
  periods: StackedPeriod[];
  format: (value: number) => string;
  label: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const totals = useMemo(() => periods.map((period) => period.values.reduce((sum, value) => sum + value, 0)), [periods]);
  const max = niceCeiling(Math.max(0, ...totals));
  const shown = series.filter((_, index) => periods.some((period) => period.values[index] > 0));
  const activeIndex = active !== null && active < periods.length ? active : null;
  const tickEvery = Math.max(1, Math.ceil(periods.length / 6));
  const ticks = periods.map((period, index) => ({ period, index })).filter(({ index }) => index % tickEvery === 0);
  if (!periods.length || max === 0) return <div className="usage-stack-empty">Nothing recorded in this range</div>;
  const tooltipLeft = activeIndex === null ? 0 : (activeIndex + 0.5) / periods.length * 100;
  return <div className="usage-stack" data-dense={periods.length > 90 || undefined}>
    <ul className="usage-stack-legend" aria-label={`${label} legend`}>
      {shown.map((item) => <li key={item.id}><span className={`usage-swatch slot-${item.slot}`} aria-hidden="true" />{item.label}</li>)}
    </ul>
    <div className="usage-stack-frame">
      <div className="usage-stack-axis" aria-hidden="true">
        <span>{format(max)}</span><span>{format(max / 2)}</span><span>0</span>
      </div>
      <div className="usage-stack-plot" aria-hidden="true" onPointerLeave={() => setActive(null)}>
        <span className="usage-stack-grid top" /><span className="usage-stack-grid mid" />
        <div className="usage-stack-columns">
          {periods.map((period, index) => <div key={period.key} className={`usage-stack-slot${activeIndex === index ? " active" : ""}`}
            onPointerEnter={() => setActive(index)} onPointerDown={() => setActive(index)}>
            <div className="usage-stack-column" style={{ height: `${totals[index] / max * 100}%` }}>
              {series.map((item, seriesIndex) => {
                const value = period.values[seriesIndex];
                if (!value) return null;
                // Grow by share of the column, scaled well past 1: flex
                // hands out only part of the free space when the grow
                // factors sum below 1, so a $0.10 column would fill 10%.
                return <span key={item.id} className={`usage-stack-segment slot-${item.slot}`} style={{ flexGrow: value / totals[index] * 1_000 }} />;
              })}
            </div>
          </div>)}
        </div>
        {activeIndex !== null && <div className={`usage-stack-tooltip${tooltipLeft > 60 ? " flip" : ""}`} style={{ left: `${tooltipLeft}%` }}>
          <strong>{periods[activeIndex].long}</strong>
          <ul>
            {series.map((item, seriesIndex) => periods[activeIndex].values[seriesIndex] > 0 && <li key={item.id}>
              <span className={`usage-swatch slot-${item.slot}`} />{item.label}<b>{format(periods[activeIndex].values[seriesIndex])}</b>
            </li>)}
          </ul>
          <p>Total<b>{format(totals[activeIndex])}</b></p>
        </div>}
      </div>
    </div>
    <div className="usage-stack-ticks" aria-hidden="true">
      {ticks.map(({ period, index }) => <span key={period.key} style={{ left: `${(index + 0.5) / periods.length * 100}%` }}>{period.short}</span>)}
    </div>
  </div>;
}
