// The raised thumb of an inline segmented row (effort). The choices are as wide as their names need, so
// it's measured, once per change, and moved with a transform only (motion.md rules 1 and 2).
import { type RefObject, useLayoutEffect, useRef } from "react";
import { motionReduced, timing } from "../../theme/tokens.ts";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const near = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.w - b.w) + Math.abs(a.h - b.h) < 0.1;

/** Where the checked choice is in its row, to the fraction of a pixel, in the row's own scale: the
 * picker is still growing when the row is first drawn. Null when nothing is checked or laid out. */
function checkedBox(row: HTMLElement): Box | null {
  const el = row.querySelector<HTMLElement>('[aria-checked="true"]');
  if (!el) return null;
  const width = Number.parseFloat(getComputedStyle(el).width);
  const rect = el.getBoundingClientRect();
  const scale = rect.width / width;
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const from = row.getBoundingClientRect();
  return {
    x: (rect.left - from.left) / scale,
    y: (rect.top - from.top) / scale,
    w: width,
    h: rect.height / scale,
  };
}

/** Where the thumb is drawn now, a running glide included; `at` is where it was last put. */
function drawnBox(thumb: HTMLElement, at: Box): Box {
  const { transform } = getComputedStyle(thumb);
  if (!transform || transform === "none") return at;
  const m = new DOMMatrixReadOnly(transform);
  return { x: m.m41, y: m.m42, w: at.w * m.m11, h: at.h * m.m22 };
}

/**
 * Keeps the thumb on the checked choice. It glides there when another one is checked, and is simply
 * there when the row first shows, when `scope` changes (what is chosen for, and from what), and when
 * the row changes size.
 */
export function useThumb(
  row: RefObject<HTMLElement | null>,
  thumb: RefObject<HTMLElement | null>,
  value: string | undefined,
  scope: string,
) {
  const last = useRef<{ box: Box; scope: string } | null>(null);
  const glide = useRef<Animation | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when another choice is checked
  useLayoutEffect(() => {
    const r = row.current;
    const t = thumb.current;
    if (!r || !t) return;

    const put = (moves: boolean) => {
      const to = checkedBox(r);
      const was = last.current;
      // A size reported for the change that's already gliding.
      if (to && was?.scope === scope && near(was.box, to)) return;
      const from = to && moves && was?.scope === scope && !motionReduced() && drawnBox(t, was.box);
      glide.current?.cancel();
      glide.current = null;
      last.current = to && { box: to, scope };
      t.hidden = !to;
      if (!to) return;
      const place = `translate(${to.x}px, ${to.y}px)`;
      t.style.width = `${to.w}px`;
      t.style.height = `${to.h}px`;
      t.style.transform = place;
      if (!from || typeof t.animate !== "function") return;
      const start = `translate(${from.x}px, ${from.y}px) scale(${from.w / to.w}, ${from.h / to.h})`;
      glide.current = t.animate([{ transform: start }, { transform: `${place} scale(1, 1)` }], {
        ...timing("dur-4", "ease-glide"),
        fill: "none",
      });
    };

    put(true);
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(() => put(false));
    for (const el of [r, ...r.querySelectorAll("button")]) sizes.observe(el);
    return () => sizes.disconnect();
  }, [value, scope]);
}
