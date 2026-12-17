import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useMaxReasoningWarning } from "../hooks/useMaxReasoningWarning";

/**
 * One color identity per reasoning-effort step, cool → inferno. Shared by
 * every provider's effort slider so "how hard is it thinking" reads the same
 * everywhere: blue is chill, green is cruising, amber is focused, orange is
 * pushing, red is maximum burn.
 */
export const EFFORT_COLORS = ["#4db6ff", "#43d97c", "#ffc531", "#ff8a2b", "#ff4655"];
const PIXEL_EFFORT_COLORS = ["#33d17a", "#33d17a", "#f6d32d", "#f6d32d", "#f66151"];
const AURORA_EFFORT_COLORS = ["#6ee7d8", "#7aa5ff", "#9d8cff", "#b98cff", "#ff8cd1"];
/** Astra: cool starlight deepening through a blue-violet nebula. */
const ASTRA_EFFORT_COLORS = ["#58e6ff", "#5aa0ff", "#836dff", "#b85dff", "#ff6ed8"];
/** Reactor: violet ignition, hot pink plasma, then a golden core. */
const REACTOR_EFFORT_COLORS = ["#a78bfa", "#d16bff", "#f65db5", "#ff8555", "#ffd166"];
/** Comet: one cold tail, deep blue brightening to ice cyan. */
const COMET_EFFORT_COLORS = ["#4f7dff", "#4794ff", "#3aa8ff", "#36bff7", "#5fd6ff"];
/** Coil: a cord under load, indigo winding up into magenta. */
const COIL_EFFORT_COLORS = ["#6a4fe0", "#8a4ce6", "#ab48e0", "#d144cf", "#f43fae"];

export function effortHeat(index: number, count: number): number {
  return count > 1 ? index / (count - 1) : 1;
}

function paletteColorAt(palette: string[], heat: number): string {
  return palette[Math.min(palette.length - 1, Math.round(heat * (palette.length - 1)))];
}

/** CSS variables the effort-slider flair styles and their gauge icons key off. */
export function effortFlairStyle(index: number, count: number): CSSProperties {
  const heat = effortHeat(index, count);
  return {
    "--effort-heat": String(heat),
    "--effort-color": paletteColorAt(EFFORT_COLORS, heat),
    "--pixel-effort-color": paletteColorAt(PIXEL_EFFORT_COLORS, heat),
    "--aurora-effort-color": paletteColorAt(AURORA_EFFORT_COLORS, heat),
    "--astra-effort-color": paletteColorAt(ASTRA_EFFORT_COLORS, heat),
    "--reactor-effort-color": paletteColorAt(REACTOR_EFFORT_COLORS, heat),
    "--comet-effort-color": paletteColorAt(COMET_EFFORT_COLORS, heat),
    "--coil-effort-color": paletteColorAt(COIL_EFFORT_COLORS, heat),
  } as CSSProperties;
}

/** Particle burst at the slider thumb, replayed by keyed remount. */
export function EffortSparks({ fill }: { fill: number }) {
  return (
    <span className="effort-sparks" style={{ left: `${fill}%` }} aria-hidden="true">
      <i /><i /><i /><i /><i /><i /><i /><i />
    </span>
  );
}

function clampIndex(value: number, count: number): number {
  return Math.min(count - 1, Math.max(0, Math.round(value)));
}

/**
 * The shared effort rail. The native range input stays for keyboard and
 * assistive tech, but pointer input is handled around the rail so the
 * thumb can move continuously under the pointer and snap to the nearest
 * level on release, while a plain click glides the thumb to its target
 * instead of teleporting. `index` is the committed level; the visual
 * position tweens toward it whenever it changes.
 */
export function EffortSlider({
  index,
  count,
  ariaLabel,
  valueText,
  disabled,
  effortValues,
  onIndex,
  onPreview,
}: {
  index: number;
  count: number;
  ariaLabel: string;
  valueText: string;
  disabled?: boolean;
  /** Real effort ids; previews omit this so their decorative rail never warns. */
  effortValues?: readonly string[];
  onIndex: (index: number) => void;
  /** The stop under the pointer (or being dragged to), null when it leaves;
   * lets the level name preview each stop's name (06 B.4 #48). */
  onPreview?: (index: number | null) => void;
}) {
  const [visual, setVisual] = useState(index);
  const [dragging, setDragging] = useState(false);
  // The stop under the pointer, so a style can ghost the levels a click
  // would change (Studio does; the others ignore the class).
  const [hover, setHover] = useState<number | null>(null);
  const visualRef = useRef(index);
  const railRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef(0);
  const dragRef = useRef<{ pointerId: number; startX: number; moved: boolean } | null>(null);
  const interactedRef = useRef(false);
  const pendingInteractionIndexRef = useRef<number | null>(null);
  const maxIndex = effortValues?.indexOf("max") ?? -1;
  const requestIndex = useMaxReasoningWarning({
    value: String(index),
    maxValue: maxIndex >= 0 ? String(maxIndex) : undefined,
    scope: JSON.stringify([ariaLabel, effortValues]),
    canApply: (next) => !disabled && Number(next) >= 0 && Number(next) < count,
    onChange: (next) => {
      pendingInteractionIndexRef.current = Number(next);
      onIndex(Number(next));
    },
  });

  const setVisualNow = (value: number) => {
    visualRef.current = value;
    setVisual(value);
  };

  const tweenTo = (target: number) => {
    cancelAnimationFrame(frameRef.current);
    const from = visualRef.current;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reducedMotion.matches || Math.abs(target - from) < 0.005) {
      setVisualNow(target);
      return;
    }
    const duration = Math.min(420, 150 + Math.abs(target - from) * 80);
    const startedAt = performance.now();
    const step = (now: number) => {
      if (reducedMotion.matches) {
        setVisualNow(target);
        return;
      }
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setVisualNow(from + (target - from) * eased);
      if (progress < 1) frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);
  };

  // A local click/keyboard change glides to its committed level. External
  // changes (for example switching threads) snap immediately so the native
  // input and its accessible value never expose a stale in-between effort.
  useEffect(() => {
    if (dragRef.current) return;
    if (pendingInteractionIndexRef.current === index) {
      pendingInteractionIndexRef.current = null;
      tweenTo(index);
    } else {
      pendingInteractionIndexRef.current = null;
      cancelAnimationFrame(frameRef.current);
      setVisualNow(index);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);
  useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  const floatFromClientX = (clientX: number): number => {
    const rail = railRef.current;
    const rect = rail?.getBoundingClientRect();
    if (!rail || !rect || rect.width <= 16) return visualRef.current;
    // Stops sit 8px in from each end (half a thumb, so the extremes are
    // reachable). A segmented style (`--effort-segmented: 1`) puts each stop
    // at the centre of its segment instead, so a press anywhere on a segment
    // picks that segment's level.
    const segmented = count > 1 && getComputedStyle(rail).getPropertyValue("--effort-segmented").trim() === "1";
    const pad = segmented ? rect.width / (2 * count) : 8;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left - pad) / (rect.width - pad * 2)));
    return ratio * (count - 1);
  };

  const commit = (target: number) => {
    if (disabled) return;
    interactedRef.current = true;
    if (target !== index) {
      // Until confirmation succeeds the committed level and accessible input
      // remain unchanged, including when a drag ended at the Max position.
      if (!requestIndex(String(target))) tweenTo(index);
    }
    else tweenTo(target);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, moved: false };
    cancelAnimationFrame(frameRef.current);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!disabled && event.pointerType !== "touch") {
      const stop = clampIndex(floatFromClientX(event.clientX), count);
      if (stop !== hover) setHover(stop);
      onPreview?.(stop);
    }
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.moved && Math.abs(event.clientX - drag.startX) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      setDragging(true);
    }
    setVisualNow(floatFromClientX(event.clientX));
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    // A drag snaps from where the thumb was left; a plain click glides the
    // thumb from its current position to the clicked level.
    const target = clampIndex(drag.moved ? visualRef.current : floatFromClientX(event.clientX), count);
    commit(target);
  };

  const onPointerCancel = () => {
    dragRef.current = null;
    setDragging(false);
    tweenTo(index);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    let target: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") target = Math.min(count - 1, index + 1);
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") target = Math.max(0, index - 1);
    if (event.key === "Home") target = 0;
    if (event.key === "End") target = count - 1;
    if (target === null) return;
    event.preventDefault();
    commit(target);
  };

  const heat = effortHeat(visual, count);
  const fill = heat * 100;
  const shown = Math.round(visual);
  // Ghost the stops a click at the hovered stop would light or put out.
  const ghostFrom = hover === null || dragging || disabled ? -1 : Math.min(hover, shown) + 1;
  const ghostTo = hover === null || dragging || disabled ? -2 : Math.max(hover, shown);

  // The hit area spans the composer row's full height around the rail, so
  // the slim rail is easy to press; the rail keeps the geometry every slider
  // style draws on, and the pointer maths reads the rail's own box.
  return (
    <div
      className={`reasoning-hit ${dragging ? "dragging" : ""} ${disabled ? "disabled" : ""}`}
      title={`${ariaLabel}: ${valueText}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerLeave={() => { setHover(null); onPreview?.(null); }}
    >
      <div
        ref={railRef}
        className={`reasoning-rail ${fill <= 0 ? "empty" : ""} ${dragging ? "dragging" : ""} ${disabled ? "disabled" : ""}`}
        style={{ "--reasoning-fill": `${fill}%`, "--effort-heat": String(heat), "--effort-color": paletteColorAt(EFFORT_COLORS, heat), "--effort-count": String(count) } as CSSProperties}
      >
        <input
          aria-label={ariaLabel}
          aria-valuetext={valueText}
          type="range"
          min={0}
          max={count - 1}
          step={1}
          value={index}
          style={{ position: "absolute", opacity: 0 }}
          disabled={disabled}
          onKeyDown={onKeyDown}
          // Pointer input never reaches the native control (the rail handles
          // it), but assistive tech and tests still drive it through change
          // events — snap those straight to the nearest level.
          onChange={(event) => commit(clampIndex(Number(event.target.value), count))}
        />
        <div className="reasoning-ticks" aria-hidden="true">
          {Array.from({ length: count }, (_, tick) => (
            <i key={tick} className={`${tick <= visual + 0.001 ? "reached" : ""}${shown === tick ? " current" : ""}${tick >= ghostFrom && tick <= ghostTo ? " ghost" : ""}`} />
          ))}
        </div>
        {/* Keep the visible native thumb on the continuous position. The
            keyboard/AT input above exposes only the committed integer level. */}
        <input
          aria-hidden="true"
          tabIndex={-1}
          type="range"
          min={0}
          max={count - 1}
          step="any"
          value={visual}
          disabled={disabled}
          readOnly
        />
        {interactedRef.current && <EffortSparks key={index} fill={effortHeat(index, count) * 100} />}
      </div>
    </div>
  );
}
