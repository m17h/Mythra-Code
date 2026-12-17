import { useEffect, useState, type CSSProperties } from "react";
import { cx } from "./cx";
import { PixelStatus } from "./PixelStatus";

const WIDTHS = ["92%", "76%", "84%", "60%"];

/**
 * Placeholder blocks for content whose layout is known (02 P9.16): lists,
 * cards, usage tiles. Elsewhere use a PixelStatus + label; never a spinner.
 * - Appears only after 300ms, so fast loads never flash.
 * - Shimmers (static under reduced motion).
 * - After 10s it becomes "Still loading…" with the working mark and an
 *   optional Retry.
 */
export function Skeleton({ lines = 3, variant = "text", rows = 3, delay = 300, timeout = 10_000, onRetry, label = "Loading", className, style }: {
  lines?: number;
  variant?: "text" | "rows" | "block";
  /** Row count for `rows` (52px thread-card blocks). */
  rows?: number;
  delay?: number;
  timeout?: number;
  onRetry?: () => void;
  label?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const [phase, setPhase] = useState<"wait" | "show" | "slow">(delay > 0 ? "wait" : "show");
  useEffect(() => {
    const show = delay > 0 ? window.setTimeout(() => setPhase("show"), delay) : 0;
    const slow = timeout > 0 ? window.setTimeout(() => setPhase("slow"), timeout) : 0;
    return () => { window.clearTimeout(show); window.clearTimeout(slow); };
  }, [delay, timeout]);
  if (phase === "wait") return <div className={cx("ui-skeleton-wait", className)} aria-busy="true" aria-label={label} style={style} />;
  if (phase === "slow") {
    return (
      <div className={cx("ui-skeleton-slow", className)} role="status" style={style}>
        <PixelStatus state="working" size="md" tone="current" />
        <span>Still loading…</span>
        {onRetry && <button type="button" className="ui-button ui-button-ghost ui-button-sm" onClick={onRetry}><span className="ui-button-label">Retry</span></button>}
      </div>
    );
  }
  return (
    <div className={cx("ui-skeleton", `ui-skeleton-${variant}`, className)} aria-busy="true" aria-label={label} role="status" style={style}>
      {variant === "text" && Array.from({ length: lines }, (_, i) => <span key={i} className="ui-skeleton-line" style={{ width: WIDTHS[i % WIDTHS.length] }} />)}
      {variant === "rows" && Array.from({ length: rows }, (_, i) => <span key={i} className="ui-skeleton-row" />)}
      {variant === "block" && <span className="ui-skeleton-block" />}
    </div>
  );
}
