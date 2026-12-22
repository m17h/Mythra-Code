import { slide } from "./flip.ts";

/**
 * The first send (motion.md › Moments inside a thread): the composer glides from the middle of the
 * new-thread screen to where it sits in the thread, while the mark and the heading lift away. It's
 * flip.ts's move across a change of page:
 *
 * 1. `armGlide`: the engine made the thread, and the new-thread screen is about to go to it.
 * 2. `holdGlide`: that screen leaves the page. A still copy takes its place under the view, so nothing
 *    blinks for the frames it takes the thread to arrive.
 * 3. `landGlide`: the thread is drawn. Its own composer, which works from its first frame, slides in
 *    from where the copy's was, and the rest of the copy fades.
 *
 * Nothing waits for any of it. If the thread takes longer than HOLD_MS to arrive, the copy goes and the
 * thread's loading shape shows as it does anywhere else.
 */
const HOLD_MS = 400;
/**
 * This moment plays the same for everyone, whatever the motion setting says: Morgan's call
 * (decisions/0017). So its times and distances stand here and don't come from the motion tokens,
 * which that setting shortens. Please don't "fix" it.
 */
const GLIDE_MS = 480;
/**
 * Eases in and out, so the composer is seen to travel. The app's --ease-glide starts fast, which
 * over this distance covered most of the way in the first 60 ms and read as a jump.
 */
export const GLIDE_EASE = "cubic-bezier(0.45, 0, 0.15, 1)";
const FADE_MS = 220;
/** The conversation comes in once the mark and heading are mostly gone, not on top of them. */
const ARRIVE_DELAY_MS = 180;
const CLEAR_MS = 120;
const LIFT_PX = 12;
const RISE_PX = 8;

interface Held {
  threadId: string;
  view: HTMLElement;
  copy: HTMLElement;
  /** The composer's place on screen: its centre and bottom edge, which look still as it shrinks. */
  from: { x: number; bottom: number };
  /** The user was in the message box, so they stay in it. */
  typing: boolean;
  limit: number;
}

let armed: string | null = null;
let held: Held | null = null;

const box = (root: HTMLElement) => root.querySelector<HTMLElement>("[data-composer-box]");
const parts = (root: HTMLElement, part: string) =>
  root.querySelectorAll<HTMLElement>(`[data-glide-part="${part}"]`);

export function armGlide(threadId: string) {
  armed = threadId;
}

/** Called as the new-thread screen unmounts, while it's still in the document. */
export function holdGlide(page: HTMLElement | null) {
  const threadId = armed;
  armed = null;
  const view = page?.parentElement;
  const at = page && box(page)?.getBoundingClientRect();
  if (!threadId || !view || !at || !location.hash.includes(threadId)) return;
  release();
  const copy = page.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  // A copied field doesn't take what was typed in it.
  const typed = page.querySelector("textarea");
  const field = copy.querySelector("textarea");
  if (typed && field) field.value = typed.value;
  view.prepend(copy);
  copy.scrollTop = page.scrollTop;
  view.setAttribute("data-gliding", "");
  held = {
    threadId,
    view,
    copy,
    from: { x: at.left + at.width / 2, bottom: at.bottom },
    typing: typed !== null && document.activeElement === typed,
    limit: window.setTimeout(release, HOLD_MS),
  };
}

/** The thread's view is drawn: `root` holds its composer. */
export function landGlide(threadId: string, root: HTMLElement) {
  if (held?.threadId !== threadId) return;
  const { copy, from, typing } = held;
  const to = box(root);
  if (!to) return release();
  const at = to.getBoundingClientRect();
  letGo();

  const appear = { duration: FADE_MS, easing: "ease-out" };
  const composer = to.closest<HTMLElement>("[data-docked]") ?? to;
  const old = box(copy)?.closest<HTMLElement>("[data-new]");
  if (old) old.style.visibility = "hidden";
  slide(composer, from.x - (at.left + at.width / 2), from.bottom - at.bottom, GLIDE_MS, GLIDE_EASE);
  // The conversation arrives in the room the heading leaves.
  root
    .querySelector("[data-conversation-scroll]")
    ?.animate([{ opacity: 0, transform: `translateY(${RISE_PX}px)` }, { opacity: 1 }], {
      ...appear,
      delay: ARRIVE_DELAY_MS,
      fill: "backwards",
    });
  if (typing && document.activeElement === document.body)
    to.querySelector("textarea")?.focus({ preventScroll: true });

  // What the composer passes over clears first; the mark and the heading lift away from it.
  const gone = { opacity: 0 };
  for (const el of parts(copy, "clear"))
    el.animate([{}, gone], { duration: CLEAR_MS, fill: "both" });
  const lift = { ...gone, transform: `translateY(${-LIFT_PX}px) scale(0.96)` };
  for (const el of parts(copy, "lift")) el.animate([{}, lift], { ...appear, fill: "both" });
  copy.animate([{ opacity: 1 }, { opacity: 1 }], FADE_MS).onfinish = () => copy.remove();
}

/** The thread left the page before it was drawn. (StrictMode's rehearsed unmount leaves nowhere.) */
export function dropGlide(threadId: string) {
  if (held?.threadId === threadId && !location.hash.includes(threadId)) release();
}

/** Ends the hold; the copy, if it stays, is the caller's to remove. */
function letGo() {
  if (!held) return;
  window.clearTimeout(held.limit);
  held.view.removeAttribute("data-gliding");
  held = null;
}

function release() {
  held?.copy.remove();
  letGo();
}
