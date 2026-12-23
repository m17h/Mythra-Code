// The wait every engine test uses, here and in apps/engine (`@mythra/core/testing`).
import { TestRunner } from "vitest";

/**
 * Polls `fn` until it returns a truthy value (never a fixed sleep). Inside a test, and without
 * `timeoutMs`, it has no clock of its own: the test's limit (vitest.config.ts) is the one hang
 * detector, and when it ends the test this names the wait that never came true. These waits span
 * Git and processes, which a busy machine slows several times over; a fixed budget per wait failed
 * there although every step arrived (PROGRESS.md, the load flakes). `timeoutMs` is for waits that
 * end in a known time; outside a test the default is 10 s.
 */
export async function until<T>(
  fn: () => Promise<T> | T,
  timeoutMs?: number,
): Promise<NonNullable<T>> {
  // A bounded wait keeps its own clock, also in an afterEach that runs after the test timed out.
  const signal = timeoutMs === undefined ? TestRunner.getCurrentTest()?.context.signal : undefined;
  const end = Date.now() + (timeoutMs ?? (signal ? Number.POSITIVE_INFINITY : 10_000));
  const at = new Error("until() was called here");
  let last: T | undefined;
  for (;;) {
    last = await fn();
    if (last) return last as NonNullable<T>;
    if (signal?.aborted) {
      // Vitest reports only "Test timed out", so say which wait it was.
      console.error(`The test ended while waiting for: ${String(fn)}\n${at.stack ?? ""}`);
      throw new Error("the test ended while waiting");
    }
    if (Date.now() > end) throw new Error(`timed out; last value: ${JSON.stringify(last)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
