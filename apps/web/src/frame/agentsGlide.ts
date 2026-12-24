import { useLayoutEffect, useRef } from "react";
import { offsetOf, slide } from "./flip.ts";
import { GLIDE_EASE } from "./glide.ts";

/**
 * The Agents panel's rows (motion.md › Moments inside a thread): a new sub-agent fades in as it
 * comes down from just above its place, and the ones below it glide down to make room. A row that
 * leaves fades where it was, and the ones below it close up.
 *
 * It plays the same whatever the motion setting says, so its times stand here and not in the motion
 * tokens, which that setting shortens: Morgan's rule (decisions/0017, decisions 5 and 6).
 */
export const MOVE_MS = 360;
export const IN_MS = 220;
/** By then the rows below are out of the new one's way. */
const IN_DELAY_MS = 90;
export const OUT_MS = 120;
const DROP_PX = 8;

export const ROW = "data-glide-row";

interface Row {
  el: HTMLElement;
  /** Its place in the list, whatever is still moving. */
  top: number;
}

export interface Change {
  arrived: string[];
  left: string[];
  /** How far above (negative) or below its new place each row that stayed is, on screen. */
  moved: Map<string, number>;
}

/** What changed between two lists of rows. `drift`: how far a running move still has a row. */
export function changes(
  before: ReadonlyMap<string, { top: number }>,
  after: ReadonlyMap<string, { top: number }>,
  drift: (key: string) => number = () => 0,
): Change {
  const moved = new Map<string, number>();
  for (const [key, { top }] of after) {
    const was = before.get(key);
    // A row that keeps its place keeps whatever move it's in the middle of.
    if (was && Math.abs(was.top - top) >= 0.5) moved.set(key, was.top + drift(key) - top);
  }
  return {
    arrived: [...after.keys()].filter((k) => !before.has(k)),
    left: [...before.keys()].filter((k) => !after.has(k)),
    moved,
  };
}

function measure(box: HTMLElement): Map<string, Row> {
  const rows = [...box.querySelectorAll<HTMLElement>(`[${ROW}]`)];
  return new Map(rows.map((el) => [el.getAttribute(ROW) ?? "", { el, top: el.offsetTop }]));
}

export function arrive(el: HTMLElement, delay = IN_DELAY_MS) {
  const timing = { delay, fill: "backwards" } as const;
  el.animate([{ opacity: 0 }, {}], { ...timing, duration: IN_MS, easing: "ease-out" });
  el.animate([{ transform: `translateY(${-DROP_PX}px)` }, { transform: "none" }], {
    ...timing,
    duration: MOVE_MS - IN_DELAY_MS,
    easing: GLIDE_EASE,
  });
}

/** A copy of a row that's gone, where it was, on its way out. */
export function leave(
  ghosts: HTMLElement,
  el: HTMLElement,
  at: { top: number; left?: number; width?: number },
) {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.removeAttribute(ROW);
  copy.style.position = "absolute";
  copy.style.top = `${at.top}px`;
  if (at.left !== undefined) copy.style.left = `${at.left}px`;
  if (at.width !== undefined) copy.style.width = `${at.width}px`;
  ghosts.append(copy);
  copy.animate([{}, { opacity: 0 }], { duration: OUT_MS, easing: "ease-out", fill: "both" });
  window.setTimeout(() => copy.remove(), OUT_MS);
}

/**
 * Moves the `[data-glide-row]` elements in `box` when they change. `ready`: the list is on screen and
 * holds all there is. What it holds when that starts was there already, so it's drawn and not played.
 * `ghosts` is an empty layer over the list, which must be the rows' offset parent.
 */
export function useAgentsGlide(ready: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const last = useRef<Map<string, Row> | null>(null);
  useLayoutEffect(() => {
    if (!box.current || !ghosts.current) return;
    const before = last.current;
    const after = measure(box.current);
    last.current = ready ? after : null;
    if (!ready || !before) return;
    const { arrived, left, moved } = changes(
      before,
      after,
      (key) => offsetOf((after.get(key) as Row).el).y,
    );
    for (const [key, dy] of moved) slide((after.get(key) as Row).el, 0, dy, MOVE_MS, GLIDE_EASE);
    for (const key of arrived) arrive((after.get(key) as Row).el);
    for (const key of left) {
      const row = before.get(key) as Row;
      leave(ghosts.current, row.el, row);
    }
  });
  return { box, ghosts };
}
