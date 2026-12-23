import { TestRunner } from "vitest";

/**
 * Polls `check` with no clock of its own: the test's limit (vitest.config.ts) ends a wait that
 * hangs. Process starts and kills run several times slower on a busy machine.
 */
export async function until(check: () => boolean): Promise<void> {
  const signal = TestRunner.getCurrentTest()?.context.signal;
  while (!check()) {
    if (signal?.aborted) throw new Error(`the test ended while waiting for: ${String(check)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
