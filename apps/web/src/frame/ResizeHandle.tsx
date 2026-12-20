import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { readNumber, type Token } from "../theme/tokens.ts";
import styles from "./ResizeHandle.module.css";
import { type SizeKey, useFrame } from "./state.tsx";

/**
 * A draggable edge (layout.md › Resizing): a 9 px grab area centred on the edge; after 120 ms of
 * hover a 1 px focus-blue line shows where it is. While dragging nothing animates, the size is
 * written straight to the CSS variable each frame (no render), and it's remembered on release.
 * Focused, it takes the arrow keys in 16 px steps; a double-click puts it back to the default.
 */
const VAR: Record<SizeKey, string> = {
  sidebarW: "--sidebar-w",
  agentsW: "--agents-w",
  drawerH: "--drawer-h",
};
const STEP = 16;

export function ResizeHandle({
  which,
  label,
  target,
  min,
  max,
}: {
  which: SizeKey;
  label: string;
  /** The element whose size this edge sets (measured at the start of a drag). */
  target: () => HTMLElement | null;
  min: Token;
  /** A token, or the largest size allowed now (the drawer: 70% of the main area). */
  max: Token | (() => number);
}) {
  const frame = useFrame();
  const drag = useRef<{ start: number; size: number; last: number } | null>(null);
  const axis = which === "drawerH" ? "y" : "x";
  // The sidebar grows to the right; the Agents panel to the left; the drawer upward.
  const sign = which === "sidebarW" ? 1 : -1;

  const bounds = () => {
    const lo = readNumber(min);
    const hi = typeof max === "function" ? max() : readNumber(max);
    return [lo, Math.max(lo, hi)] as const;
  };
  const current = () => {
    const el = target();
    return el ? (axis === "x" ? el.offsetWidth : el.offsetHeight) : 0;
  };
  const write = (size: number) => frame.root.current?.style.setProperty(VAR[which], `${size}px`);
  const clamp = (v: number) => {
    const [lo, hi] = bounds();
    return Math.round(Math.min(hi, Math.max(lo, v)));
  };

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const size = current();
    drag.current = { start: axis === "x" ? e.clientX : e.clientY, size, last: size };
    frame.root.current?.setAttribute("data-dragging", axis);
  };
  const moveTo = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const delta = (axis === "x" ? e.clientX : e.clientY) - d.start;
    d.last = clamp(d.size + sign * delta);
    write(d.last);
  };
  const up = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    frame.root.current?.removeAttribute("data-dragging");
    frame.setSize(which, d.last);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const grow = axis === "x" ? (sign > 0 ? "ArrowRight" : "ArrowLeft") : "ArrowUp";
    const shrink = axis === "x" ? (sign > 0 ? "ArrowLeft" : "ArrowRight") : "ArrowDown";
    const step = e.key === grow ? STEP : e.key === shrink ? -STEP : 0;
    if (!step) return;
    e.preventDefault();
    const next = clamp(current() + step);
    write(next);
    frame.setSize(which, next);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable window splitter is role="separator" (WAI-ARIA)
    <div
      role="separator"
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-label={label}
      aria-valuemin={readNumber(min)}
      aria-valuemax={typeof max === "string" ? readNumber(max) : undefined}
      aria-valuenow={frame.prefs[which] ?? undefined}
      tabIndex={0}
      className={`${styles.handle} ${styles[which]}`}
      onPointerDown={down}
      onPointerMove={moveTo}
      onPointerUp={up}
      onPointerCancel={up}
      onKeyDown={onKey}
      onDoubleClick={() => {
        frame.root.current?.style.removeProperty(VAR[which]);
        frame.setSize(which, null);
      }}
    />
  );
}
