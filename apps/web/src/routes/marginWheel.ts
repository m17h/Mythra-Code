// The conversation scrolls in a centred column, so a wheel over the margins beside it (or the
// column's own padding) would do nothing. Those wheels go to the conversation: the timeline hears
// the wheel first (it stops following the end on a wheel up), then scrolls by the same amount.

const LINE_PX = 40;

/** The thread view's wheel, for a pointer beside the conversation rather than over it. */
export function forwardMarginWheel(
  view: HTMLElement,
  column: HTMLElement | null,
  e: Pick<WheelEvent, "target" | "deltaX" | "deltaY" | "deltaMode">,
): boolean {
  if (e.target !== view && e.target !== column) return false;
  const scroller = view.querySelector<HTMLElement>("[data-conversation-scroll]");
  if (!scroller || e.deltaY === 0) return false;
  const px =
    e.deltaMode === 1
      ? e.deltaY * LINE_PX
      : e.deltaMode === 2
        ? e.deltaY * scroller.clientHeight
        : e.deltaY;
  scroller.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: px }));
  scroller.scrollBy({ top: px });
  return true;
}
