import { type RefObject, useLayoutEffect, useRef } from "react";
import { changes } from "../frame/agentsGlide.ts";
import { offsetOf, slide } from "../frame/flip.ts";
import { readNumber, readToken } from "../theme/tokens.ts";

/**
 * Items gliding into and out of the Inbox (motion.md › Inbox). A new one fades in as it comes down
 * from just above its place, while the ones below make room. One that leaves (answered, seen, at work
 * again) slides 16 px left and fades, then the rest close the gap. Both sections, their heads and
 * what stands under them move as one list. Only the engine's changes play: a request's card opening
 * and Working unfolding don't make anything arrive or leave.
 */
const DROP_PX = 8;
const EXIT_PX = 16;
/** Back on the page, its own fade comes first: what was opened leaves once it can be watched. */
const RETURN_MS = 260;

const ROW = "data-glide-row";

interface Row {
  el: HTMLElement;
  /** Its place in the list, whatever is still moving. */
  top: number;
  left: number;
  width: number;
  height: number;
}
type Rows = Map<string, Row>;

function measure(box: HTMLElement): Rows {
  const rows = [...box.querySelectorAll<HTMLElement>(`[${ROW}]`)];
  return new Map(
    rows.map((el) => [
      el.getAttribute(ROW) ?? "",
      {
        el,
        top: el.offsetTop,
        left: el.offsetLeft,
        width: el.offsetWidth,
        height: el.offsetHeight,
      },
    ]),
  );
}

/** The list as it was when a row's thread was opened from it, for the way back. */
let opened: { id: string; rows: Rows } | null = null;

const bottom = (r: Row | undefined) => (r ? r.top + r.height : 0);

/**
 * The page as it is now with the opened row still in it (and its section's head, if it was the last
 * one there), so only that plays, whatever else changed or was open while the user was away. Null when
 * it's still here, or when nothing waits any more: the page says that itself.
 */
function withOpened(after: Rows): Rows | null {
  const was = opened;
  opened = null;
  const keys = [...(was?.rows.keys() ?? [])];
  const at = was ? keys.indexOf(was.id) : -1;
  if (!was || at < 0 || after.has(was.id)) return null;
  if (!after.has("head:needs") && !after.has("head:finished")) return null;
  const above = keys[at - 1] ?? "";
  const start = above.startsWith("head:") && !after.has(above) ? at - 1 : at;
  const [first, row] = [was.rows.get(keys[start] ?? ""), was.rows.get(was.id)] as [Row, Row];
  const before = keys.slice(0, start).findLast((k) => after.has(k));
  const from = bottom(after.get(before ?? ""));
  const base = from + first.top - bottom(was.rows.get(before ?? ""));
  const next = keys[at + 1] ?? "";
  const [nextWas, nextNow] = [was.rows.get(next), after.get(next)];
  const room =
    nextWas && nextNow ? base + nextWas.top - first.top - nextNow.top : bottom(row) - first.top;
  const rows: Rows = new Map();
  for (const [id, r] of after) {
    rows.set(id, before === undefined || r.top >= from ? { ...r, top: r.top + room } : r);
  }
  for (const id of keys.slice(start, at + 1)) {
    const r = was.rows.get(id) as Row;
    rows.set(id, { ...r, top: base + r.top - first.top });
  }
  return rows;
}

/**
 * How far from its new place each row starts while the gap closes: never less than the one above it,
 * which may just have opened as a card and would lie over it.
 */
function starts(rows: Rows, moved: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  let above = Number.NEGATIVE_INFINITY;
  for (const [id] of rows) {
    const start = Math.max(moved.get(id) ?? 0, above);
    if (Math.abs(start) >= 0.5) out.set(id, start);
    above = start;
  }
  return out;
}

function arrive(el: HTMLElement, delay: number) {
  const timing = { delay, fill: "backwards" } as const;
  el.animate([{ opacity: 0 }, {}], {
    ...timing,
    duration: readNumber("dur-3"),
    easing: "ease-out",
  });
  el.animate([{ transform: `translateY(${-DROP_PX}px)` }, { transform: "none" }], {
    ...timing,
    duration: readNumber("dur-4"),
    easing: readToken("ease-glide"),
  });
}

/** A copy of a row that's gone, where it was, on its way out. */
function leave(ghosts: HTMLElement, id: string, { el, top, left, width }: Row, delay: number) {
  const copy = el.cloneNode(true) as HTMLElement;
  for (const named of [copy, ...copy.querySelectorAll("[id]")]) named.removeAttribute("id");
  copy.removeAttribute(ROW);
  Object.assign(copy.style, {
    position: "absolute",
    margin: "0",
    top: `${top}px`,
    left: `${left}px`,
    width: `${width}px`,
  });
  ghosts.append(copy);
  const to = id.startsWith("head:") ? "none" : `translateX(${-EXIT_PX}px)`;
  const gone = copy.animate([{}, { opacity: 0, transform: to }], {
    duration: readNumber("dur-exit"),
    easing: readToken("ease-in"),
    delay,
    fill: "both",
  });
  gone.onfinish = () => copy.remove();
}

/**
 * Moves the `[data-glide-row]` elements in `box` when they change. `ready`: the list holds all there
 * is; what it holds when that starts was there already. `open`: Working is unfolded. `ghosts` is an
 * empty layer over the list; `box` must be the rows' offset parent.
 */
export function useInboxGlide(
  box: RefObject<HTMLElement | null>,
  ghosts: RefObject<HTMLElement | null>,
  ready: boolean,
  open: boolean,
) {
  const last = useRef<{ rows: Rows; open: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!box.current || !ghosts.current) return;
    const rows = measure(box.current);
    const was = last.current;
    last.current = ready ? { rows, open } : null;
    if (!ready) return;
    const before = was?.rows ?? withOpened(rows);
    if (!before) return;
    const from = was ? 0 : RETURN_MS;
    const { arrived, left, moved } = changes(
      before,
      rows,
      (id) => offsetOf((rows.get(id) as Row).el).y,
    );
    const folded = was !== null && was.open !== open;
    if (!folded && arrived.length + left.length === 0) return;
    const wait = left.length ? readNumber("dur-exit") + readNumber("delay-room") : 0;
    const move = [readNumber("dur-4"), readToken("ease-glide")] as const;
    for (const [id, dy] of arrived.length ? moved : starts(rows, moved)) {
      slide((rows.get(id) as Row).el, 0, dy, ...move, folded ? 0 : from + wait);
    }
    if (folded) return;
    for (const id of arrived) arrive((rows.get(id) as Row).el, from + readNumber("delay-room"));
    for (const id of left) leave(ghosts.current, id, before.get(id) as Row, from);
  });
}

/** The user goes to a row's thread: if it's gone when they come back, it leaves in front of them. */
export function rowOpened(id: string, box: HTMLElement | null) {
  opened = box && { id, rows: measure(box) };
}
