import { readNumber, readToken } from "../theme/tokens.ts";

/**
 * FLIP for the frame (motion.md rule 1): when the sidebar, the Agents panel or the drawer opens or
 * closes, what it uncovers moves with transforms only. Measure, change the layout once, then
 * transform each `[data-flip]` element from where it was on screen to where it is now.
 *
 * - `data-flip-x="start" | "center" | "end"` picks the edge that should look still horizontally
 *   (a centred column moves by its centre); `data-flip-y="top" | "bottom"` likewise (content that
 *   sits on the drawer moves by its bottom edge). Defaults: start, top.
 * - Interruptible (rule 2): "before" is measured with any running FLIP still applied, so a new
 *   change starts from where things are on screen, and the old animation is cancelled.
 * - A FLIP inside a moving FLIP only adds its own part (rule 5).
 * - Read, then write: every rect is measured before the change and after it, never interleaved.
 */
const running = new WeakMap<Element, Animation>();

interface Delta {
  dx: number;
  dy: number;
}

function edge(r: DOMRect, axis: "x" | "y", at: string | null): number {
  if (axis === "x") return at === "center" ? r.left + r.width / 2 : at === "end" ? r.right : r.left;
  return at === "bottom" ? r.bottom : r.top;
}

export function flip(root: HTMLElement, change: () => void) {
  const els = [...root.querySelectorAll<HTMLElement>("[data-flip]")];
  const before = new Map(els.map((el) => [el, el.getBoundingClientRect()]));
  for (const el of els) running.get(el)?.cancel();

  change();

  const moved = new Map<HTMLElement, Delta>();
  for (const [el, b] of before) {
    if (!el.isConnected) continue;
    const a = el.getBoundingClientRect();
    const x = el.dataset.flipX ?? null;
    const y = el.dataset.flipY ?? null;
    const d = { dx: edge(b, "x", x) - edge(a, "x", x), dy: edge(b, "y", y) - edge(a, "y", y) };
    if (Math.abs(d.dx) >= 0.5 || Math.abs(d.dy) >= 0.5) moved.set(el, d);
  }
  for (const [el, d] of moved) {
    const parent = el.parentElement?.closest<HTMLElement>("[data-flip]");
    const outer = parent ? moved.get(parent) : undefined;
    const dx = d.dx - (outer?.dx ?? 0);
    const dy = d.dy - (outer?.dy ?? 0);
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    slide(el, dx, dy);
  }
}

/**
 * Slides an element that's already in its new place from `dx`, `dy` away. It takes over from a slide
 * that's still running, whose offset the caller has counted in `dx` and `dy`.
 */
export function slide(
  el: HTMLElement,
  dx: number,
  dy: number,
  ms = readNumber("dur-4"),
  easing = readToken("ease-glide"),
  delay = 0,
) {
  const anim = el.animate(
    [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
    { duration: ms, easing, delay, fill: "backwards" },
  );
  running.get(el)?.cancel();
  running.set(el, anim);
  anim.onfinish = () => running.delete(el);
  return anim;
}

/** How far a running animation has an element (or its ::before) from its place, and its height scale. */
export function offsetOf(el: Element, pseudo?: string) {
  const { transform } = getComputedStyle(el, pseudo);
  if (!transform || transform === "none") return { x: 0, y: 0, scale: 1 };
  const m = new DOMMatrixReadOnly(transform);
  return { x: m.m41, y: m.m42, scale: m.m22 };
}
