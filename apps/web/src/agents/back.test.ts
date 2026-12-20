import { createMemoryHistory } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { goBack, parentPathOf, trailOf } from "./back.ts";

// Round 3.2 fixed "two kinds of Back": in 3.1 the pill went to the agent's thread while Alt+←
// retraced history, so an agent opened from elsewhere sent them to different places. The pill, Esc
// and Alt+← now all call goBack.
const THREAD = "/projects/prj_1/threads/thr_1";
const AGENT = `${THREAD}/agents/thr_2`;

const history = (...entries: string[]) => {
  const h = createMemoryHistory({ initialEntries: [entries[0] ?? "/"] });
  trailOf(h);
  for (const e of entries.slice(1)) h.push(e);
  return h;
};

describe("Back from a sub-agent", () => {
  it("opened from its thread: pops to it, and Alt+→ goes into the agent again", () => {
    const h = history("/inbox", THREAD, AGENT);
    goBack(h);
    expect(h.location.pathname).toBe(THREAD);
    h.forward();
    expect(h.location.pathname).toBe(AGENT);
  });

  it("opened from elsewhere: goes to its thread, not where you were, and history stays clean", () => {
    const h = history("/inbox", AGENT);
    goBack(h);
    expect(h.location.pathname).toBe(THREAD);
    // One more Back (Alt+← on the thread) retraces to where you were before the agent.
    goBack(h);
    expect(h.location.pathname).toBe("/inbox");
  });

  it("outside a sub-agent, Alt+← retraces history", () => {
    const h = history("/inbox", THREAD);
    goBack(h);
    expect(h.location.pathname).toBe("/inbox");
    expect(parentPathOf(THREAD)).toBeNull();
  });
});
