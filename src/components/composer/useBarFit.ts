import { useLayoutEffect, type RefObject } from "react";

/**
 * Keeps the composer bar on one line at the lg and md width buckets (03 P1).
 *
 * The width buckets alone can't know how many controls the bar holds: Fast
 * (OpenAI), a running turn's stop and Queue buttons or a long crew name all
 * add width. When the full labels don't fit, this writes `data-bar="tight"`
 * on the card so CSS drops the words to icons, as at the md bucket. At md,
 * where the words are already gone, "tight" shortens the reasoning rail, shows
 * the model by its mark only and drops Queue/Steer's word; the rail and its
 * level name always stay. Only labels and widths change; the bar never wraps
 * from this (only the sm bucket wraps), so the composer's height stays put. The model name counts as not fitting when the trigger has shrunk below
 * its own max width to make room.
 *
 * It re-checks when the card resizes and when the bar's controls change
 * (MutationObserver), not on every keystroke. Both observers call back
 * before the next paint, so the full labels never flash on screen.
 */
export function useBarFit(cardRef: RefObject<HTMLElement | null>, barRef: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const card = cardRef.current;
    const bar = barRef.current;
    if (!card || !bar) return;
    const check = () => {
      if (card.getAttribute("data-size") === "sm") {
        if (card.hasAttribute("data-bar")) card.removeAttribute("data-bar");
        return;
      }
      const wasTight = card.getAttribute("data-bar") === "tight";
      if (wasTight) card.removeAttribute("data-bar");
      if (overflows(bar)) card.setAttribute("data-bar", "tight");
    };
    check();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
    resize?.observe(card);
    // data-size is written by useWidthBucket on the card itself.
    const sizeWatch = new MutationObserver(check);
    sizeWatch.observe(card, { attributes: true, attributeFilter: ["data-size"] });
    const barWatch = new MutationObserver(check);
    barWatch.observe(bar, { childList: true, subtree: true, characterData: true });
    return () => {
      resize?.disconnect();
      sizeWatch.disconnect();
      barWatch.disconnect();
    };
  }, [barRef, cardRef]);
}

function overflows(bar: HTMLElement): boolean {
  if (bar.scrollWidth > bar.clientWidth + 1) return true;
  const start = bar.querySelector<HTMLElement>(".composer-bar-start");
  if (start && start.scrollWidth > start.clientWidth + 1) return true;
  const trigger = bar.querySelector<HTMLElement>(".model-switcher-trigger");
  const name = trigger?.querySelector<HTMLElement>(".model-switcher-name");
  if (!trigger || !name || name.scrollWidth <= name.clientWidth + 1) return false;
  const maxWidth = parseFloat(getComputedStyle(trigger).maxWidth);
  return !(Number.isFinite(maxWidth) && trigger.offsetWidth >= maxWidth - 1);
}
