import { type RefObject, useLayoutEffect, useRef } from "react";
import { arrive, IN_MS, leave, MOVE_MS, OUT_MS, ROW } from "../frame/agentsGlide.ts";
import { offsetOf, slide } from "../frame/flip.ts";
import { GLIDE_EASE } from "../frame/glide.ts";

/**
 * How the agents at work move in the conversation (motion.md › Moments inside a thread). It's the Agents
 * panel's motion (frame/agentsGlide.ts) for places side by side, in a card that hangs from its bottom edge:
 *
 * - A new agent fades in as it comes down into its place; one that leaves fades where it was.
 * - One whose place moves along its row, or with its row, glides there. One that changes rows would cross
 *   the others on the way, so it fades out of the old place and into the new one.
 * - The card's surface grows and shrinks from its bottom edge, and "Jump to latest" rides on its top.
 *
 * Like the panel's, it plays the same whatever the motion setting says (decisions/0017).
 */
interface Tile {
  el: HTMLElement;
  width: number;
  left: number;
  /** From the card's bottom edge, which stays put: negative. */
  top: number;
}
interface Drawn {
  tiles: Map<string, Tile>;
  height: number;
  width: number;
}

const RISE_PX = 8;
/** A place is a tile wide, so one that slides out of it takes this long to clear it. */
const ASIDE_MS = 220;

export interface Parts {
  card: RefObject<HTMLDivElement | null>;
  surface: RefObject<HTMLDivElement | null>;
  ghosts: RefObject<HTMLDivElement | null>;
  jump: RefObject<HTMLElement | null>;
}

function read(card: HTMLElement): Drawn {
  const height = card.offsetHeight;
  const tiles = new Map<string, Tile>();
  for (const el of card.querySelectorAll<HTMLElement>(`[${ROW}]`))
    tiles.set(el.getAttribute(ROW) ?? "", {
      el,
      width: el.offsetWidth,
      left: el.offsetLeft,
      top: el.offsetTop - height,
    });
  return { tiles, height, width: card.offsetWidth };
}

/**
 * Plays what changed since the last commit. `ready`: this window knows all the agents, so one it hasn't
 * drawn is new. `gap`: between the card and what rides on it.
 */
export function useTilesGlide({ card, surface, ghosts, jump }: Parts, ready: boolean, gap: number) {
  /** null: nothing is known yet, and what's there first was there already. */
  const last = useRef<Drawn | "none" | null>(null);
  useLayoutEffect(() => {
    const was = last.current;
    const now = card.current ? read(card.current) : "none";
    last.current = ready ? now : null;
    if (!ready || !was) return;
    const before = was === "none" ? 0 : was.height + gap;
    const after = now === "none" ? 0 : now.height + gap;
    if (before !== after) ride(jump.current, after - before);
    if (now === "none" || !card.current || !surface.current || !ghosts.current) return;
    if (was === "none") {
      card.current.animate([{ opacity: 0 }, {}], { duration: IN_MS, easing: "ease-out" });
      card.current.animate([{ transform: `translateY(${RISE_PX}px)` }, { transform: "none" }], {
        duration: MOVE_MS,
        easing: GLIDE_EASE,
      });
      return;
    }
    // Another width is the window's doing: everything is simply in its new place.
    if (was.width !== now.width) return;
    if (was.height !== now.height) {
      const { scale } = offsetOf(surface.current);
      surface.current.animate(
        [{ transform: `scaleY(${(was.height * scale) / now.height})` }, { transform: "none" }],
        { duration: MOVE_MS, easing: GLIDE_EASE },
      );
    }
    const gone = (tile: Tile) =>
      leave(ghosts.current as HTMLElement, tile.el, { ...tile, top: tile.top + now.height });
    const aside = [...now.tiles].some(([key, tile]) => {
      const old = was.tiles.get(key);
      return old && old.left !== tile.left;
    });
    const come = (el: HTMLElement) => (aside ? arrive(el, ASIDE_MS) : arrive(el));
    for (const [key, tile] of now.tiles) {
      const old = was.tiles.get(key);
      const dx = old ? old.left - tile.left : 0;
      const dy = old ? old.top - tile.top : 0;
      if (!old) come(tile.el);
      else if (dx && dy) {
        gone(old);
        come(tile.el);
      } else if (dx || dy) {
        const { x, y } = offsetOf(tile.el);
        slide(tile.el, dx + x, dy + y, MOVE_MS, GLIDE_EASE);
      }
    }
    for (const [key, tile] of was.tiles) if (!now.tiles.has(key)) gone(tile);
  });
}

/** "Jump to latest" is `up` px higher now: it glides there, on top of its own move in or out. */
function ride(el: HTMLElement | null, up: number) {
  el?.animate([{ transform: `translateY(${up}px)` }, { transform: "translateY(0)" }], {
    duration: up > 0 ? MOVE_MS : MOVE_MS - OUT_MS,
    easing: GLIDE_EASE,
    composite: "add",
  });
}
