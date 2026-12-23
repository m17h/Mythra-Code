// Parent wakes: delivering child results to the parent (subagents.md §4, lifecycle.md §8).
// The wakes themselves are rows of `parent_wakes` (delegation/wakes.ts): one open at a time.
import type { ChildTaskId } from "@mythra/protocol";

export interface PendingTask {
  readonly id: ChildTaskId;
  readonly wakePolicy: "always" | "whenIdle";
}

/** §4.1 step 3: which pending tasks a new wake claims; null when no wake is planned now. */
export function planWake(
  pending: readonly PendingTask[],
  openWakeExists: boolean,
  parentRunning: boolean,
): readonly ChildTaskId[] | null {
  if (openWakeExists) return null; // the next generation picks them up
  // `whenIdle` (a blocking wait is active) must not race the tool result with a steer.
  const ids = pending.filter((t) => t.wakePolicy === "always" || !parentRunning).map((t) => t.id);
  return ids.length > 0 ? ids : null;
}
