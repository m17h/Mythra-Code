// Stick-to-bottom: the ways it goes wrong in chat UIs are moving what you're reading as text streams
// in, yanking you back down from older messages, and losing the end because a measurement or a clamp
// moved the scroll position.
import { describe, expect, it } from "vitest";
import type { Row } from "./rowTypes.ts";
import { initialStick, lastWritten, type StickEvent, type StickState, stick } from "./stick.ts";

const run = (events: StickEvent[], from: StickState = initialStick) => events.reduce(stick, from);
const at = (top: number, previousTop = top, height = 2000): StickEvent => ({
  type: "scroll",
  metrics: { top, height, client: 500 },
  previousTop,
});

describe("stick to bottom", () => {
  it("lets go of the end when the agent writes, even at the very bottom", () => {
    const grew: StickEvent = { type: "grew", metrics: { top: 1500, height: 2300, client: 500 } };
    const s = run([at(1500), { type: "agent" }, grew]);
    expect(s).toMatchObject({ stuck: false, below: true });
    // Jump goes to the latest once; the next words don't take the view along.
    const jumped = run([{ type: "jump" }, at(1800, 1500, 2300)], s);
    expect(jumped).toMatchObject({ stuck: true, below: false });
    expect(run([{ type: "agent" }], jumped).stuck).toBe(false);
  });

  it("offers no jump while everything still fits", () => {
    const fits: StickEvent = { type: "grew", metrics: { top: 0, height: 400, client: 500 } };
    expect(run([{ type: "agent" }, fits]).below).toBe(false);
  });

  it("knows the agent's words from what else happens at the end", () => {
    const text = (t: string) => ({ kind: "text", key: "a", item: { text: t } }) as Row;
    const ended = { kind: "ended", key: "end" } as Row;
    expect(lastWritten([text("One")])).not.toBe(lastWritten([text("One two")]));
    expect(lastWritten([text("One"), ended])).toBe(lastWritten([text("One")]));
  });

  it("stays stuck while a thread that opened settles, and through layout scrolls", () => {
    // An image decodes: the end moves 300 px away, and a virtualizer correction scrolls up 40 px.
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
