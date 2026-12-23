import { act } from "react";
import { TestRunner } from "vitest";

/**
 * Runs what is on its way (a reply, a frame, an effect) until `look` finds something, and returns it.
 * It has no clock of its own: the test's limit (vitest.config.ts) ends a wait that hangs.
 */
export async function until<T>(look: () => T | undefined | null | false): Promise<T> {
  const signal = TestRunner.getCurrentTest()?.context.signal;
  for (;;) {
    const found = look();
    if (found) return found;
    if (signal?.aborted) throw new Error(`the test ended while waiting for: ${String(look)}`);
    await act(() => new Promise((r) => setTimeout(r, 2)));
  }
}
