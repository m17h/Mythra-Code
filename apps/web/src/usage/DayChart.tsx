import type { CSSProperties } from "react";
import { Button } from "../ui/Button.tsx";
import { formatLimit, formatUsd } from "./math.ts";
import styles from "./Usage.module.css";

const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" });
const LONG = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

/** "Mon 14" for a `2026-12-14` key; the key is a calendar date, so it's read in UTC. */
function short(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  return `${WEEKDAY.format(at)} ${at.getUTCDate()}`;
}

/**
 * API-key spend per local day: one neutral series with today in ink (round 3.2 `s-usage`), so it
 * needs no legend. Every bar carries its value as text (under it when they fit, otherwise in its
 * tooltip and accessible name), and a daily limit, if set, is a dashed reference line. Bars grow
 * from the baseline once, when they first draw (motion.md › Usage chart).
 */
export function DayChart({
  days,
  today,
  dailyLimit,
  dimmed,
  error,
  retry,
}: {
  days: { day: string; usd: number | null }[] | null;
  today: string;
  dailyLimit: number | null;
  dimmed: boolean;
  error: string | null;
  retry: () => void;
}) {
  if (error && !days) {
    return (
      <div className={styles.chartState}>
        <p>Couldn't load spend per day: {error}</p>
        <Button size="sm" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }
  if (!days) return <div className={styles.chartState} aria-busy="true" />;
  const known = days.map((d) => d.usd ?? 0);
  const max = Math.max(...known, dailyLimit ?? 0, 0);
  const dense = days.length > 10;
  const peak = known.indexOf(Math.max(...known));
  const scale = (v: number) => (max > 0 ? (v / max) * 100 : 0);

  return (
    <figure
      className={styles.chart}
      data-dense={dense || undefined}
      data-dimmed={dimmed || undefined}
      aria-label="API-key spend per day"
      style={{ "--n": days.length } as CSSProperties}
    >
      <div className={styles.plot}>
        {dailyLimit !== null && max > 0 && (
          <div
            className={styles.refLine}
            style={{
              bottom: `calc(var(--sp-40) + (100% - var(--sp-40)) * ${scale(dailyLimit) / 100})`,
            }}
            aria-hidden="true"
          >
            <span>Daily limit {formatLimit(dailyLimit)}</span>
          </div>
        )}
        {days.map((d, i) => {
          const isToday = d.day === today;
          const label = isToday ? "Today" : short(d.day);
          const value = formatUsd(d.usd);
          // Dense ranges label every 7th day counting back from today, plus the peak.
          const labelled = !dense || (days.length - 1 - i) % 7 === 0 || i === peak;
          return (
            <div
              key={d.day}
              className={isToday ? `${styles.day} ${styles.now}` : styles.day}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: each bar is focusable so its tooltip shows on keyboard focus too
              tabIndex={0}
              role="img"
              aria-label={`${isToday ? "Today" : LONG.format(new Date(`${d.day}T00:00:00Z`))}: ${value}`}
              data-tip={`${label}: ${value}`}
            >
              <div className={styles.barSlot}>
                <div
                  className={styles.bar}
                  style={
                    {
                      height: `${Math.max(d.usd ? 1.5 : 0, scale(d.usd ?? 0))}%`,
                      "--i": i,
                    } as CSSProperties
                  }
                />
              </div>
              <div className={styles.lab} aria-hidden="true">
                {labelled && (
                  <>
                    {!dense && <b>{value}</b>}
                    {label}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </figure>
  );
}
