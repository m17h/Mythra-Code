import { slide } from "./flip.ts";
import { GLIDE_EASE } from "./glide.ts";

/**
 * A notice, a queued message or the attached images appear or go, and the composer glides to its new
 * place (motion.md › Moments inside a thread). One watcher per composer, for all of them:
 *
 * - It keeps where everything was last drawn. When the set of notices or a notice's height changes, it
 *   measures again, in the same frame and before the paint, and slides what moved from the old place.
 *   The layout has already changed, so nothing waits and nothing settles at the end.
 * - Anything else that moves the composer (typing, a resized window, the drawer) only updates what it
 *   keeps: that stays instant, or is somebody else's move.
 * - What moves: the composer (`wrap`), the conversation above it as far as following its end takes it,
 *   the new-thread screen's `[data-glide-part]`s, and the box's top edge when the images take room in it.
 *
 * Like the first send, it plays the same whatever the motion setting says (decisions/0017, decision
 * 15), so its times stand here and don't come from the motion tokens.
 */
const MOVE_MS = 360;
const IN_MS = 220;
/** What a notice comes in over moves out of its way first. */
const IN_DELAY_MS = 90;
/** Images wait until the box has grown around them. */
const IMAGES_DELAY_MS = 160;
const OUT_MS = 120;
const RISE_PX = 8;
/** Smaller than this isn't a move. */
const STILL_PX = 0.5;

const NOTICES = "[data-composer-notice], [data-composer-notices] > *";

interface Place {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Drawn {
  room: { width: number; height: number };
  wrap: Place;
  box: Place;
  notices: Map<HTMLElement, Place>;
  parts: Map<HTMLElement, Place>;
}

/** How far a running animation has an element (or its ::before) from its place, and its height scale. */
function running(el: Element, pseudo?: string) {
  const { transform } = getComputedStyle(el, pseudo);
  if (!transform || transform === "none") return { x: 0, y: 0, scale: 1 };
  const m = new DOMMatrixReadOnly(transform);
  return { x: m.m41, y: m.m42, scale: m.m22 };
}

/**
 * How far the conversation moves up when its view goes from `before` to `after` tall. It follows its
 * end, so by the whole difference; one shorter than the view doesn't move.
 */
export function followed(content: number, before: number, after: number): number {
  return Math.max(0, content - after) - Math.max(0, content - before);
}

/** The composer's `ref`: watches it until it leaves the page. */
export function composerGlide(wrap: HTMLElement | null) {
  const room = wrap?.closest<HTMLElement>("[data-composer-room]");
  const box = wrap?.querySelector<HTMLElement>("[data-composer-box]");
  if (!wrap || !room || !box || typeof ResizeObserver === "undefined") return;
  let plate: Animation | undefined;
  let fade: Animation | undefined;

  /** Places in the layout, relative to the room, without the moves that are still running. */
  function read(): Drawn | null {
    const at = room?.getBoundingClientRect();
    if (!wrap || !room || !box || !at?.width || !wrap.isConnected) return null;
    const place = (el: HTMLElement, carried: { x: number; y: number }): Place => {
      const r = el.getBoundingClientRect();
      return {
        left: r.left - at.left - carried.x,
        top: r.top - at.top + room.scrollTop - carried.y,
        width: r.width,
        height: r.height,
      };
    };
    const ride = running(wrap);
    const notices = new Map<HTMLElement, Place>();
    for (const el of wrap.querySelectorAll<HTMLElement>(NOTICES)) {
      const own = running(el);
      notices.set(el, place(el, { x: ride.x + own.x, y: ride.y + own.y }));
    }
    const parts = new Map<HTMLElement, Place>();
    for (const el of room.querySelectorAll<HTMLElement>("[data-glide-part]"))
      parts.set(el, place(el, running(el)));
    return {
      room: { width: at.width, height: at.height },
      wrap: place(wrap, ride),
      box: place(box, ride),
      notices,
      parts,
    };
  }

  let last = read();

  function check() {
    const was = last;
    const now = read();
    last = now;
    if (!wrap || !room || !box || !was || !now) return;
    // The window or a panel changed size: a notice that wraps differently is part of that.
    if (was.room.width !== now.room.width || was.room.height !== now.room.height) return;

    const arrived = [...now.notices.keys()].filter((el) => !was.notices.has(el));
    const gone = [...was.notices].filter(([el]) => !now.notices.has(el) && !el.isConnected);
    const resized = [...now.notices.keys()].filter((el) => {
      const before = was.notices.get(el)?.height;
      const after = now.notices.get(el)?.height;
      return before && after && Math.abs(before - after) >= STILL_PX;
    });
    const changed = [...arrived, ...gone.map(([el]) => el), ...resized];
    if (!changed.length) return;

    // Read everything, then write. The box is followed by its bottom edge: the field and the controls
    // hang from it, and room for images opens above them.
    const down = was.box.top + was.box.height - now.box.top - now.box.height;
    const moves: { el: HTMLElement; x: number; y: number }[] = [];
    const move = (el: HTMLElement | null | undefined, dy: number) => {
      if (!el || Math.abs(dy) < STILL_PX) return;
      const { x, y } = running(el);
      moves.push({ el, x, y: y + dy });
    };
    move(wrap, down);
    for (const [el, p] of now.notices) {
      const before = was.notices.get(el);
      if (before) move(el, before.top - p.top - down);
    }
    for (const [el, p] of now.parts) move(el, (was.parts.get(el) ?? p).top - p.top);
    const scroller = room.querySelector<HTMLElement>("[data-conversation-scroll]");
    if (scroller?.hasAttribute("data-following")) {
      const content = (scroller.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0;
      const view = scroller.clientHeight;
      const taken = now.wrap.height - was.wrap.height;
      move(scroller.parentElement, followed(content, view + taken, view));
    }
    const fadeUp = was.wrap.top - now.wrap.top - down;
    const fadeFrom = running(wrap, "::before").y + fadeUp;
    const scale = (was.box.height * running(box, "::before").scale) / Math.max(1, now.box.height);
    const inBox = changed.some((el) => el.dataset.composerNotice === "box");

    const timing = { duration: MOVE_MS, easing: GLIDE_EASE };
    for (const m of moves) slide(m.el, m.x, m.y, MOVE_MS, GLIDE_EASE);
    // The fade above the composer stays on its top edge.
    if (wrap.hasAttribute("data-docked") && Math.abs(fadeUp) >= STILL_PX) {
      fade?.cancel();
      fade = wrap.animate([{ transform: `translateY(${fadeFrom}px)` }, { transform: "none" }], {
        ...timing,
        pseudoElement: "::before",
      });
    }
    // The box's plate grows from its bottom edge, under the field and the controls.
    if (inBox && Math.abs(was.box.height - now.box.height) >= STILL_PX) {
      plate?.cancel();
      plate = box.animate([{ transform: `scaleY(${scale})` }, { transform: "none" }], {
        ...timing,
        pseudoElement: "::before",
      });
    }
    for (const el of arrived)
      el.animate([{ opacity: 0, transform: `translateY(${RISE_PX}px)` }, {}], {
        duration: IN_MS,
        delay: el.dataset.composerNotice === "box" ? IMAGES_DELAY_MS : IN_DELAY_MS,
        easing: "ease-out",
        fill: "backwards",
      });
    // React is done with these: they fade where they were, and ride along with the composer.
    for (const [el, p] of gone)
      leave(wrap, el, {
        ...p,
        left: p.left - now.wrap.left,
        top: p.top - down - now.wrap.top,
      });
  }

  // Both report after the change and before the paint: rows that come and go, and rows that resize.
  const rows = new MutationObserver(check);
  for (const el of [wrap, box, wrap.querySelector("[data-composer-notices]")])
    if (el) rows.observe(el, { childList: true });
  const sizes = new ResizeObserver(check);
  for (const el of [room, wrap, box]) sizes.observe(el);
  return () => {
    rows.disconnect();
    sizes.disconnect();
  };
}

function leave(wrap: HTMLElement, el: HTMLElement, at: Place) {
  el.inert = true;
  el.setAttribute("aria-hidden", "true");
  el.removeAttribute("role");
  el.removeAttribute("data-composer-notice");
  Object.assign(el.style, {
    position: "absolute",
    boxSizing: "border-box",
    margin: "0",
    left: `${at.left}px`,
    top: `${at.top}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
  });
  wrap.append(el);
  el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: OUT_MS, fill: "forwards" }).onfinish =
    () => el.remove();
}
