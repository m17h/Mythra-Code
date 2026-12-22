import { arriveCard, CARDS, cutBy, fieldsIn, LISTS, letOut } from "./cardGlide.ts";
import {
  contentOf,
  joinTalk,
  movedUp,
  readTalk,
  scrolledIn,
  slideTalk,
  type Talk,
  talkOf,
} from "./conversationGlide.ts";
import { offsetOf, slide } from "./flip.ts";
import { GLIDE_EASE } from "./glide.ts";

/**
 * A notice, a queued message or the attached images appear or go, and the composer glides to its new
 * place; a request card appears or goes above it, and the conversation makes room or settles back
 * (motion.md › Moments inside a thread). One watcher per composer, for all of them:
 *
 * - It keeps where everything was last drawn. When the set of notices or cards changes, or the height of
 *   one, it measures again, in the same frame and before the paint, and slides what moved from the old
 *   place. The layout has already changed, so nothing waits and nothing settles at the end.
 * - Anything else that moves the composer (typing, a resized window, the drawer) only updates what it
 *   keeps: that stays instant, or is somebody else's move.
 * - What moves: the composer (`wrap`), the conversation above it as far as following its end takes it
 *   (conversationGlide.ts), the request cards between them (cardGlide.ts), the new-thread
 *   screen's `[data-glide-part]`s, and the box's top edge when the images take room in it.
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

interface Card extends Place {
  el: HTMLElement;
  /** How far its list is scrolled (`top` counts from the list's start), and what that cuts off. */
  scrolled: number;
  cut: string;
  fields: number;
}

interface Drawn {
  room: { width: number; height: number };
  wrap: Place;
  box: Place;
  notices: Map<HTMLElement, Place>;
  parts: Map<HTMLElement, Place>;
  cards: Map<HTMLElement, Card>;
  talk: Talk | null;
  /** The thread's own state is here: before that, a card is what it opened with, not news. */
  settled: boolean;
}

/** The composer's `ref`: watches it until it leaves the page. */
export function composerGlide(wrap: HTMLElement | null) {
  const room = wrap?.closest<HTMLElement>("[data-composer-room]");
  const box = wrap?.querySelector<HTMLElement>("[data-composer-box]");
  if (!wrap || !room || !box || typeof ResizeObserver === "undefined") return;
  let plate: Animation | undefined;
  let fade: Animation | undefined;
  let settled = false;
  const scroller = talkOf(room);
  const watched = new WeakSet<Element>();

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
    const ride = offsetOf(wrap);
    const notices = new Map<HTMLElement, Place>();
    for (const el of wrap.querySelectorAll<HTMLElement>(NOTICES)) {
      const own = offsetOf(el);
      notices.set(el, place(el, { x: ride.x + own.x, y: ride.y + own.y }));
    }
    const parts = new Map<HTMLElement, Place>();
    for (const el of room.querySelectorAll<HTMLElement>("[data-glide-part]"))
      parts.set(el, place(el, offsetOf(el)));
    const cards = new Map<HTMLElement, Card>();
    for (const list of room.querySelectorAll<HTMLElement>(LISTS)) {
      letOut(list);
      for (const el of list.querySelectorAll<HTMLElement>(CARDS)) {
        const p = place(el, offsetOf(el));
        // By its place in the list, so scrolling the list moves nothing.
        cards.set(el, {
          ...p,
          el,
          top: p.top + list.scrollTop,
          scrolled: list.scrollTop,
          cut: cutBy(list, el.getBoundingClientRect()),
          fields: fieldsIn(el),
        });
      }
    }
    settled ||= room.hasAttribute("data-composer-settled");
    return {
      room: { width: at.width, height: at.height },
      wrap: place(wrap, ride),
      box: place(box, ride),
      notices,
      parts,
      cards,
      talk: readTalk(scroller, at.top),
      settled,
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
    const dealt = was.settled ? [...now.cards.keys()].filter((el) => !was.cards.has(el)) : [];
    const answered = [...was.cards.values()].filter(({ el }) => !now.cards.has(el));
    const refitted = [...now.cards.values()].some((c) => {
      const before = was.cards.get(c.el);
      return before && before.fields === c.fields && Math.abs(before.height - c.height) >= STILL_PX;
    });
    if (!changed.length && !dealt.length && !answered.length && !refitted) return;

    // Read everything, then write. The box is followed by its bottom edge: the field and the controls
    // hang from it, and room for images opens above them.
    const down = was.box.top + was.box.height - now.box.top - now.box.height;
    const moves: { el: HTMLElement; x: number; y: number }[] = [];
    const move = (el: HTMLElement | null | undefined, dy: number) => {
      if (!el || Math.abs(dy) < STILL_PX) return;
      const { x, y } = offsetOf(el);
      moves.push({ el, x, y: y + dy });
    };
    move(wrap, down);
    for (const [el, p] of now.notices) {
      const before = was.notices.get(el);
      if (before) move(el, before.top - p.top - down);
    }
    for (const [el, p] of now.parts) move(el, (was.parts.get(el) ?? p).top - p.top);
    for (const [el, c] of now.cards) move(el, (was.cards.get(el) ?? c).top - c.top);
    const up = was.talk && now.talk ? movedUp(was.talk, now.talk) : 0;
    const talkFrom = scroller ? offsetOf(scroller).y + up : 0;
    const fadeUp = was.wrap.top - now.wrap.top - down;
    const fadeFrom = offsetOf(wrap, "::before").y + fadeUp;
    const scale = (was.box.height * offsetOf(box, "::before").scale) / Math.max(1, now.box.height);
    const inBox = changed.some((el) => el.dataset.composerNotice === "box");

    const timing = { duration: MOVE_MS, easing: GLIDE_EASE };
    for (const m of moves) slide(m.el, m.x, m.y, MOVE_MS, GLIDE_EASE);
    if (scroller && now.talk && Math.abs(up) >= STILL_PX) {
      const floor = Math.max(was.wrap.top, now.wrap.top) - now.talk.bottom;
      slideTalk(scroller, talkFrom, floor, MOVE_MS, GLIDE_EASE);
    }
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
    for (const el of dealt) arriveCard(el, up >= STILL_PX);
    // React is done with these: they fade where they were, and ride along with the composer.
    const inWrap = (p: Place) => ({
      ...p,
      left: p.left - now.wrap.left,
      top: p.top - down - now.wrap.top,
    });
    for (const [el, p] of gone) leave(wrap, el, inWrap(p), { opacity: 0 });
    for (const c of answered) {
      c.el.style.clipPath = c.cut;
      const shrunk = { opacity: 0, transform: "scale(0.98)" };
      leave(wrap, c.el, inWrap({ ...c, top: c.top - c.scrolled }), shrunk);
    }
  }

  // Both report after the change and before the paint: rows that come and go, and rows that resize.
  const rows = new MutationObserver(() => {
    check();
    watchLists();
  });
  for (const el of [wrap, box, wrap.querySelector("[data-composer-notices]")])
    if (el) rows.observe(el, { childList: true });
  const sizes = new ResizeObserver(check);
  for (const el of [room, wrap, box]) sizes.observe(el);
  // The lists of cards come and go in the room.
  function watchLists() {
    for (const list of room?.querySelectorAll(LISTS) ?? []) {
      if (watched.has(list)) continue;
      watched.add(list);
      rows.observe(list, { childList: true });
      sizes.observe(list);
    }
  }
  rows.observe(room, { childList: true, attributeFilter: ["data-composer-settled"] });
  watchLists();
  // What the agent writes grows the conversation between two glides, on its own. What an answer leaves
  // in it is measured just after the glide began, and joins that.
  const drawn = () => {
    if (last?.talk && scroller) last.talk.content = contentOf(scroller);
  };
  const grew = new MutationObserver(() => {
    if (last?.talk && scroller && joinTalk(scroller, last.talk.content)) drawn();
  });
  const text = new ResizeObserver(drawn);
  const scrolls = () => {
    if (last?.talk && scroller) last.talk.scrolled = scrolledIn(scroller);
  };
  scroller?.addEventListener("scroll", scrolls, { passive: true });
  const list = scroller?.firstElementChild;
  if (list) {
    grew.observe(list, { attributeFilter: ["style"] });
    text.observe(list);
  }
  return () => {
    rows.disconnect();
    sizes.disconnect();
    grew.disconnect();
    text.disconnect();
    scroller?.removeEventListener("scroll", scrolls);
  };
}

function leave(wrap: HTMLElement, el: HTMLElement, at: Place, to: Keyframe) {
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
  // From however it looks now: it may still have been arriving.
  el.animate([{}, to], { duration: OUT_MS, fill: "forwards" }).onfinish = () => el.remove();
}
