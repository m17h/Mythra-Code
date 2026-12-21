import styles from "./Meter.module.css";

/**
 * A thin meter: a plan window's share, or a spending limit's. `near` paints it in the accent, the
 * usage meter near a limit (tokens.md); the words beside it always say the same, never the colour
 * alone. A share that isn't known draws an empty track.
 */
export function Meter({
  percent,
  near,
  width,
}: {
  percent: number | null;
  near?: boolean | undefined;
  width?: number | undefined;
}) {
  return (
    <span className={styles.meter} style={width ? { width } : undefined} aria-hidden="true">
      {percent !== null && (
        <i
          className={near ? styles.near : undefined}
          style={{ transform: `scaleX(${Math.min(100, Math.max(0, percent)) / 100})` }}
        />
      )}
    </span>
  );
}
