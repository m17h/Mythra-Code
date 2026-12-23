import { offsetOf, slide } from "./flip.ts";

/**
 * The conversation's part of composerGlide.ts: when something above or in the composer takes room or
 * gives it back, the conversation keeps its end in view, and slides there from where it was drawn.
 *
 * Its scroller slides inside a clip that stays put, so nothing crosses the toolbar. While it slides up
 * it's also taller by what it has left to go, or a tall request card would leave a hole at the top.
 * That height comes off when the slide ends, with the scroll position moved by the same amount, so
 * nothing on screen changes then, even if the user has scrolled up in the meantime.
 */
export interface Talk {
  /** The height the layout gives it, and where its bottom edge is. */
  view: number;
  bottom: number;
  /** How tall everything in it is. */
  content: number;
  /** It follows its end: the user hasn't scrolled up. */
  following: boolean;
  /** How far down it's scrolled. */
  scrolled: number;
}

interface Slide {
  /** How much taller it is until it ends. */
  by: number;
  move: Animation;
  again: (from: number) => void;
}
const sliding = new WeakMap<HTMLElement, Slide>();
/** A slide this young hasn't visibly started (a frame or two): what comes now is part of it. */
const YOUNG_MS = 50;

export const talkOf = (room: HTMLElement) =>
  room.querySelector<HTMLElement>("[data-conversation-scroll]");

export const contentOf = (scroller: HTMLElement) =>
  (scroller.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0;

/** `top`: what places are measured from. */
export function readTalk(scroller: HTMLElement | null, top: number): Talk | null {
  const at = scroller?.parentElement?.getBoundingClientRect();
  if (!scroller || !at) return null;
  return {
    view: at.height,
    bottom: at.bottom - top,
    content: contentOf(scroller),
    following: scroller.hasAttribute("data-following"),
    scrolled: scrolledIn(scroller),
  };
}

/** As if it had the height the layout gives it, also while it's taller. */
export const scrolledIn = (scroller: HTMLElement) =>
  scroller.scrollTop + (sliding.get(scroller)?.by ?? 0);

type Extent = Pick<Talk, "view" | "content">;
const endOf = (t: Extent) => Math.max(0, t.content - t.view);

/** How far following its end moves the conversation up. One shorter than its view doesn't move. */
export const followed = (was: Extent, now: Extent) => endOf(now) - endOf(was);

/**
 * How far it has moved up. One the user has scrolled up stays where they're reading, unless its end
 * would now be above the bottom of the view: then it comes down to it.
 */
export function movedUp(was: Talk, now: Talk): number {
  if (was.following && now.following) {
    const by = followed(was, now);
    // Further than the view is tall, it isn't making room: its messages just loaded, and there's
    // nothing to slide from. It's at its end already.
    return Math.abs(by) > Math.max(was.view, now.view) ? 0 : by;
  }
  return Math.min(0, endOf(now) - was.scrolled);
}

/**
 * Slides it from `from` px below its place (above, if negative), drawing down to `floor` px under its
 * bottom edge: as far as the composer, which draws over it.
 */
export function slideTalk(
  scroller: HTMLElement,
  from: number,
  floor: number,
  ms: number,
  easing: string,
) {
  const by = Math.ceil(Math.max(0, from));
  const clip = scroller.parentElement;
  scroller.style.marginTop = by ? `${-by}px` : "";
  if (clip) clip.style.clipPath = `inset(0 0 ${-Math.max(0, floor)}px)`;
  scroller.scrollTop = scroller.scrollHeight;
  const move = slide(scroller, 0, from, ms, easing);
  const again = (next: number) => slideTalk(scroller, next, floor, ms, easing);
  sliding.set(scroller, { by, move, again });
  const settle = () => {
    // A newer slide has taken over, height and all.
    if (sliding.get(scroller)?.move !== move) return;
    sliding.delete(scroller);
    const top = scroller.scrollTop;
    scroller.style.marginTop = "";
    if (clip) clip.style.clipPath = "";
    scroller.scrollTop = top + by;
  };
  move.addEventListener("finish", settle);
  move.addEventListener("cancel", settle);
}

/** The conversation grew from `content` just as a slide began: it slides that much further. */
export function joinTalk(scroller: HTMLElement, content: number): boolean {
  const now = sliding.get(scroller);
  if (!now || Number(now.move.currentTime ?? 0) > YOUNG_MS) return false;
  // A slide starts at the end; the user may already have left it.
  if (content - scroller.clientHeight - scroller.scrollTop > 1) return false;
  const view = scroller.parentElement?.clientHeight ?? 0;
  const by = followed({ content, view }, { content: contentOf(scroller), view });
  if (by) now.again(offsetOf(scroller).y + by);
  return true;
}
