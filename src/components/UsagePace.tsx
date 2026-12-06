import type { UsageWindowPace } from "../lib/providerUsage";
import "./UsagePace.css";

/**
 * A limit meter with a pace tick: the fill is the share shown (left or used),
 * the tick is where it would stand if usage were spread evenly across the
 * window. The status line says which side of the tick it is on.
 */
export function UsagePaceTrack({ label, percent, percentLabel, pace, className = "" }: {
  label: string;
  percent: number;
  percentLabel: string;
  pace: UsageWindowPace | null;
  className?: string;
}) {
  const text = pace ? `${percentLabel}, ${Math.round(pace.timeLeftPercent)}% of the window left · ${pace.label}` : percentLabel;
  return <span className={`usage-pace-track ${className}`} role="progressbar" aria-label={`${label} quota`} aria-valuemin={0} aria-valuemax={100}
    aria-valuenow={percent} aria-valuetext={text} data-pace={pace?.status}>
    <span className="usage-pace-fill" style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    {pace && <span className="usage-pace-marker" style={{ left: `${Math.min(100, Math.max(0, pace.markerPercent))}%` }} title={`Even pace: ${Math.round(pace.timeLeftPercent)}% left by now`} />}
  </span>;
}

export function UsagePaceNote({ pace }: { pace: UsageWindowPace | null }) {
  if (!pace) return null;
  return <span className="usage-pace-note" data-pace={pace.status}>
    <span className="usage-pace-dot" aria-hidden="true" />
    <span><strong>{pace.label}</strong> · {Math.round(pace.timeLeftPercent)}% of the window left</span>
  </span>;
}
