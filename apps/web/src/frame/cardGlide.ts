import { readToken } from "../theme/tokens.ts";

/**
 * The cards' part of composerGlide.ts: a request, a question or a "Waiting for you" card, each in a
 * `[data-composer-card]` slot inside a `[data-composer-cards]` list above the composer. The times
 * stand here and not in the motion tokens: like every move at the composer, they play the same
 * whatever the motion setting says (decisions/0017, decisions 5 and 15).
 *
 * A card is live from its first frame: it's in its place, and its buttons and keys answer, while it's
 * still fading in.
 */
const IN_MS = 200;
const DROP_MS = 280;
/** The conversation is most of the way out of the card's place by then. */
const ROOM_DELAY_MS = 180;
const DROP_PX = 12;
const RING_MS = 1100;
const RING_PX = 6;

export const LISTS = "[data-composer-cards]";
export const CARDS = "[data-composer-card]";

/**
 * A list as tall as it may get scrolls, and cuts what's outside it. Any other list lets its cards move
 * past its edges.
 */
export function letOut(list: HTMLElement) {
  const max = Number.parseFloat(getComputedStyle(list).maxHeight);
  list.toggleAttribute("data-fits", !(list.clientHeight >= max - 1));
}

/** What of a card its scrolling list cuts off, as a clip-path. */
export function cutBy(list: HTMLElement | null, card: DOMRect): string {
  if (!list || list.hasAttribute("data-fits")) return "";
  const at = list.getBoundingClientRect();
  const top = Math.max(0, at.top - card.top);
  const bottom = Math.max(0, card.bottom - at.bottom);
  return top || bottom ? `inset(${top}px 0 ${bottom}px)` : "";
}

/** The height of a card's text fields: the user drags their edge, and that's no glide. */
export function fieldsIn(card: HTMLElement): number {
  let sum = 0;
  for (const field of card.querySelectorAll("textarea")) sum += field.offsetHeight;
  return sum;
}

/** `wait`: the conversation is moving out of the way first. */
export function arriveCard(card: HTMLElement, wait: boolean) {
  const { offsetWidth: w, offsetHeight: h } = card;
  const delay = wait ? ROOM_DELAY_MS : 0;
  card.animate([{ opacity: 0 }, {}], {
    duration: IN_MS,
    delay,
    easing: "ease-out",
    fill: "backwards",
  });
  card.animate([{ transform: `translateY(${-DROP_PX}px)` }, { transform: "none" }], {
    duration: DROP_MS,
    delay,
    easing: readToken("spring-snap") || "ease-out",
    fill: "backwards",
  });
  // One ring leaves its edge, the same distance on every side.
  const grown = `scale(${1 + (2 * RING_PX) / Math.max(1, w)}, ${1 + (2 * RING_PX) / Math.max(1, h)})`;
  card.animate(
    [
      { opacity: 0, transform: "none" },
      { opacity: 0.6, transform: "none", offset: 0.15 },
      { opacity: 0, transform: grown },
    ],
    { duration: RING_MS, delay, easing: "ease-out", pseudoElement: "::after" },
  );
}
