// A thread bulk cleanup removed is gone from Mythra (protocol.md §5.3b): a command about it is
// refused as not found, so nothing unarchives it, sends to it or builds on it. Commands that only
// end something are still let through, though nothing should be left running in a removed thread.
import type { Store } from "../../store/store.ts";
import { notFound } from "../errors.ts";

const ENDS_WORK: ReadonlySet<string> = new Set([
  "turn.stop",
  "child.cancel",
  "followUp.cancel",
  "runSession.stop",
  "checks.cancel",
  "review.cancel",
  "terminal.close",
  "request.answer",
  "cleanup.remove",
]);

const THREAD_ARGS = ["threadId", "sourceThreadId", "parentThreadId"] as const;

export async function refuseRemoved(store: Store, method: string, args: unknown): Promise<void> {
  if (ENDS_WORK.has(method) || !args || typeof args !== "object") return;
  for (const key of THREAD_ARGS) {
    const id = (args as Record<string, unknown>)[key];
    if (typeof id !== "string") continue;
    const row = await store.get<{ removed: string | null }>(
      "SELECT json_extract(doc, '$.removedAt') AS removed FROM threads WHERE id = ?",
      [id],
    );
    if (row?.removed) throw notFound("thread", id);
  }
}
