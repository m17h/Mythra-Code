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
  const text = pace ? `${percentLabel} · ${pace.label}: ${paceDetail(pace)}` : percentLabel;
  return <span className={`usage-pace-track ${className}`} role="progressbar" aria-label={`${label} quota`} aria-valuemin={0} aria-valuemax={100}
    aria-valuenow={percent} aria-valuetext={text} data-pace={pace?.status}>
    <span className="usage-pace-fill" style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    {pace && <span className="usage-pace-marker" style={{ left: `${Math.min(100, Math.max(0, pace.markerPercent))}%` }} title={`Even pace: ${Math.round(pace.timeLeftPercent)}% would be left by now`} />}
  </span>;
}

/** Both sides of the comparison in the same terms, so "66% left" beside the
 *  pace line never reads as a second, different amount left (06 #127). */
export function paceDetail(pace: UsageWindowPace): string {
  return `${Math.round(pace.usedPercent)}% used in ${Math.round(100 - pace.timeLeftPercent)}% of the window`;
}

export function UsagePaceNote({ pace }: { pace: UsageWindowPace | null }) {
  if (!pace) return null;
  return <span className="usage-pace-note" data-pace={pace.status}>
    <span className="usage-pace-dot" aria-hidden="true" />
    {/* The line says how much is used; the tick on the bar shows how much
        of the window has gone. Both in full on hover and for screen readers. */}
    <span title={`${pace.description}: ${paceDetail(pace)}`}><strong>{pace.label}</strong> · {Math.round(pace.usedPercent)}% used</span>
  </span>;
}
