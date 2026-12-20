// Stick-to-bottom: the two ways it goes wrong in chat UIs are yanking the reader back down while
// they read older messages, and losing the end while text streams in because a measurement or a
// clamp moved the scroll position.
import { describe, expect, it } from "vitest";
import { initialStick, type StickEvent, type StickState, stick } from "./stick.ts";

const run = (events: StickEvent[], from: StickState = initialStick) => events.reduce(stick, from);
const at = (top: number, previousTop = top, height = 2000): StickEvent => ({
  type: "scroll",
  metrics: { top, height, client: 500 },
  previousTop,
});

describe("stick to bottom", () => {
  it("stays stuck while content grows under it, and through layout scrolls", () => {
    // Text streams in: the end moves 300 px away, and a virtualizer correction scrolls up 40 px.
    expect(run([at(1500), at(1500, 1500, 2300), at(1460, 1500, 2300)]).stuck).toBe(true);
  });

  it("unsticks on a wheel or key up, and stays unstuck while content keeps growing", () => {
    for (const gesture of [
      { type: "wheel", deltaY: -40 },
      { type: "key", key: "PageUp" },
    ] as StickEvent[]) {
      const s = run([gesture, at(1400, 1500), at(1400, 1400, 2600)]);
      expect(s.stuck).toBe(false);
    }
    expect(run([{ type: "wheel", deltaY: 40 }, at(1500)]).stuck).toBe(true);
  });

  it("unsticks when the scrollbar is dragged up, not when it is only pressed", () => {
    expect(run([{ type: "pointer", down: true }, at(1500, 1500, 2300)]).stuck).toBe(true);
    expect(run([{ type: "pointer", down: true }, at(900, 1500)]).stuck).toBe(false);
  });

  it("sticks again on reaching the end, or on Jump to latest", () => {
    const up = run([{ type: "wheel", deltaY: -40 }, at(800, 1500)]);
    expect(run([at(1490, 800)], up).stuck).toBe(true);
    expect(run([{ type: "jump" }], up).stuck).toBe(true);
  });
});
