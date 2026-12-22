// @vitest-environment happy-dom
// A wheel beside the conversation (in the margins of its centred column) scrolled nothing (M7.6).
// It goes to the conversation now, and the timeline hears it as a wheel, so scrolling up still
// stops it following the end. A wheel over the conversation or the composer is left alone.
import { expect, it, vi } from "vitest";
import { forwardMarginWheel } from "./marginWheel.ts";

function page() {
  const view = document.createElement("section");
  const column = document.createElement("div");
  const scroller = document.createElement("div");
  scroller.setAttribute("data-conversation-scroll", "");
  const composer = document.createElement("textarea");
  column.append(scroller, composer);
  view.append(column);
  document.body.append(view);
  const scrollBy = vi.fn();
  scroller.scrollBy = scrollBy as typeof scroller.scrollBy;
  const heard: number[] = [];
  scroller.addEventListener("wheel", (e) => heard.push(e.deltaY));
  return { view, column, scroller, composer, scrollBy, heard };
}

it("scrolls the conversation from its margins, and nowhere else", () => {
  const p = page();
  const wheel = (target: EventTarget, deltaY: number, deltaMode = 0) =>
    forwardMarginWheel(p.view, p.column, { target, deltaX: 0, deltaY, deltaMode });

  expect(wheel(p.view, -120)).toBe(true);
  expect(p.scrollBy).toHaveBeenLastCalledWith({ top: -120 });
  expect(wheel(p.column, 3, 1)).toBe(true); // lines, as some mice send
  expect(p.scrollBy).toHaveBeenLastCalledWith({ top: 120 });
  expect(p.heard).toEqual([-120, 120]);

  expect(wheel(p.scroller, 50)).toBe(false);
  expect(wheel(p.composer, 50)).toBe(false);
  expect(p.scrollBy).toHaveBeenCalledTimes(2);
  p.view.remove();
});
