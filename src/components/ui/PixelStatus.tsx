import type { CSSProperties } from "react";
import { cx } from "./cx";

/**
 * The nine-dot status family (06 A.3). Status is a shape: every run state is a
 * 3×3 glyph with its own figure, and colour only reinforces it.
 *
 *   working      comet on the ring + centre pulse, in the signal colours
 *   starting     centre dot only (also "queued")
 *   needs-you    plus; two pulses on arrival, then still (amber)
 *   done-unread  check (success)          done   check (quiet ink)
 *   failed       X (danger)               paused two columns
 *   stopped      ring at half strength    unknown four corners
 *
 * Sizes (dot / gap → box): xs 2/1 → 8px (buttons, inline after a word,
 * streaming caret), sm 2/1 → 8px in a 12px slot, md 3/1 → 11px (default:
 * sidebar cards, headers, rosters), lg 4/2 → 16px (cards, receipts),
 * xl 6/3 → 24px (empty and loading states).
 *
 * Decorative by default (`aria-hidden`): the surrounding control or a visible
 * word carries the meaning. Pass `label` to make the glyph itself an image
 * with that name. State changes are announced by the app's status region,
 * never by the glyph. Only `working` (and the needs-you arrival) moves, and
 * only under `prefers-reduced-motion: no-preference`.
 */
export type PixelState = "working" | "starting" | "queued" | "needs-you" | "done-unread" | "done" | "failed" | "paused" | "stopped" | "unknown";
export type PixelSize = "xs" | "sm" | "md" | "lg" | "xl";

const RING = [0, 1, 2, 5, 8, 7, 6, 3];
const CENTER = 4;
const TRAIL = 4;
const restOpacity = (position: number) => {
  const distance = (RING.length - position) % RING.length;
  return distance < TRAIL ? 1 - distance / TRAIL : 0;
};
/** Signal colour per ring position (06 A.4): 0–2 signal-1, 3–5 signal-2, 6–7 and the core signal-3. */
const TONE = (position: number) => (position <= 2 ? "var(--signal-1)" : position <= 5 ? "var(--signal-2)" : "var(--signal-3)");

const WORKING_CELLS = Array.from({ length: 9 }, (_, cell) => {
  if (cell === CENTER) return { cell, className: "core", style: { "--pixel-rest": 0.75, "--pixel-cell-tone": "var(--signal-3)" } as CSSProperties };
  const position = RING.indexOf(cell);
  return { cell, className: undefined, style: { "--pixel-step": position, "--pixel-rest": restOpacity(position), "--pixel-cell-tone": TONE(position) } as CSSProperties };
});

const FIGURES: Record<Exclude<PixelState, "working">, readonly number[]> = {
  starting: [4],
  queued: [4],
  "needs-you": [1, 3, 4, 5, 7],
  "done-unread": [3, 7, 5, 2],
  done: [3, 7, 5, 2],
  failed: [0, 2, 4, 6, 8],
  paused: [0, 3, 6, 2, 5, 8],
  stopped: [0, 1, 2, 3, 5, 6, 7, 8],
  unknown: [0, 2, 6, 8],
};

export function PixelStatus({
  state = "working",
  size = "md",
  live = true,
  tone,
  label,
  className,
  style,
}: {
  state?: PixelState;
  size?: PixelSize;
  /** `working` only: false holds the static frame (for example a paused list). */
  live?: boolean;
  /** "current" paints the glyph in the text colour instead of its state colour. */
  tone?: "current";
  label?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const a11y = label ? { role: "img" as const, "aria-label": label } : { "aria-hidden": true as const };
  if (state === "working") {
    return (
      <span
        className={cx("pixel-status", "pixel-working-mark", `pixel-${size}`, live && "live", tone === "current" && "pixel-tone-current", className)}
        data-state="working"
        style={style}
        {...a11y}
      >
        {WORKING_CELLS.map(({ cell, className: cellClass, style: cellStyle }) => <i key={cell} className={cellClass} style={cellStyle} />)}
      </span>
    );
  }
  const lit = FIGURES[state];
  return (
    <span className={cx("pixel-status", `pixel-${size}`, tone === "current" && "pixel-tone-current", className)} data-state={state} style={style} {...a11y}>
      {Array.from({ length: 9 }, (_, cell) => <i key={cell} className={lit.includes(cell) ? "on" : undefined} />)}
    </span>
  );
}

/**
 * The dot-matrix working mark (kept export). Same comet as
 * `<PixelStatus state="working" />`. Without `size` it keeps its original
 * 2px dots and paints in the current text colour, as every existing caller
 * expects.
 */
export function PixelWorkingMark({ live = true, className, size, signal = false, label }: { live?: boolean; className?: string; size?: PixelSize; signal?: boolean; label?: string }) {
  return <PixelStatus state="working" size={size ?? "sm"} live={live} tone={signal ? undefined : "current"} className={className} label={label} />;
}
