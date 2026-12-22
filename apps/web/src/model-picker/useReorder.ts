// Dragging a row to another place in its list. The row follows the pointer and the others make room,
// with transforms only; the list itself changes once, on the drop, and every row glides from where it
// was on screen (motion.md rule 1). Esc puts it back. A mouse drags the whole row, a finger only its
// grip (`data-mp-grip`), so touching the list still scrolls it.
import { type PointerEvent, type RefObject, useEffect, useRef } from "react";
import { flip } from "../frame/flip.ts";

/** How far a press moves before it's a drag and not a click. */
const SLOP = 4;
/** Within this of the list's edge it scrolls, faster nearer the edge. */
const EDGE = 28;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function useReorder(
  list: RefObject<HTMLUListElement | null>,
  onDrop: (from: number, to: number) => void,
) {
  const drop = useRef(onDrop);
  drop.current = onDrop;
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);

  return (event: PointerEvent<HTMLLIElement>) => {
    const ul = list.current;
    const row = event.currentTarget;
    const pressed = event.target as Element;
    if (!ul || event.button !== 0 || pressed.closest("[data-mp-star]")) return;
    if (event.pointerType === "touch" && !pressed.closest("[data-mp-grip]")) return;
    cancel.current?.();
    const { pointerId, clientY: startY } = event;
    const rows = [...ul.children] as HTMLElement[];
    const from = rows.indexOf(row);
    const [first, second] = rows;
    if (from < 0 || !first || !second) return;
    const pitch = second.offsetTop - first.offsetTop;
    const box = ul.closest<HTMLElement>("[data-mp-scroll]");
    const startScroll = box?.scrollTop ?? 0;
    let y = startY;
    let to = from;
    let lifted = false;
    let frame = 0;

    const place = () => {
      const moved = y - startY + (box?.scrollTop ?? 0) - startScroll;
      const dy = clamp(moved, -from * pitch, (rows.length - 1 - from) * pitch);
      to = pitch ? from + Math.round(dy / pitch) : from;
      row.style.transform = `translateY(${dy}px)`;
      rows.forEach((el, i) => {
        if (el === row) return;
        const shift = i > from && i <= to ? -pitch : i < from && i >= to ? pitch : 0;
        el.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    };
    const tick = () => {
      // The list changed under the drag (another window unstarred one).
      if (rows.some((el, i) => ul.children[i] !== el)) return end(false);
      if (box) {
        const r = box.getBoundingClientRect();
        const past = Math.min(0, y - r.top - EDGE) + Math.max(0, y - r.bottom + EDGE);
        if (past) box.scrollTop += clamp(past / 4, -8, 8);
      }
      place();
      frame = requestAnimationFrame(tick);
    };
    const move = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      y = e.clientY;
      if (lifted || Math.abs(y - startY) < SLOP) return;
      lifted = true;
      ul.dataset.sorting = "";
      row.dataset.lifted = "";
      row.setPointerCapture?.(pointerId);
      frame = requestAnimationFrame(tick);
    };
    const up = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (lifted) {
        y = e.clientY;
        place();
      }
      end(e.type === "pointerup");
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !lifted) return;
      // It ends the drag, not the picker.
      e.preventDefault();
      e.stopPropagation();
      end(false);
    };
    const settle = () => {
      delete ul.dataset.sorting;
      delete row.dataset.lifted;
      for (const el of rows) el.style.transform = "";
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("keydown", key, true);
      cancelAnimationFrame(frame);
      cancel.current = null;
    };
    const end = (commit: boolean) => {
      stop();
      if (!lifted) return;
      swallowClick();
      flip(ul, () => {
        settle();
        if (commit && to !== from) drop.current(from, to);
      });
    };
    cancel.current = () => {
      stop();
      settle();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("keydown", key, true);
  };
}

/** The click that ends a drag picks nothing. */
function swallowClick(): void {
  const eat = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("click", eat, true);
  setTimeout(() => window.removeEventListener("click", eat, true));
}
