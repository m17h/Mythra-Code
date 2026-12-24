// Follow-ups, wakes and sub-agents' tasks are written on the global lane, outside any thread's step, but the Desk
// derives the owning thread's entries from them in that thread's steps (engine/desk-follow-ups.ts).
// So a lane transaction that writes them names the owner threads (`touchDesk`); `commit` reads
// their follow-up Desk state before it commits and then runs a step on each owner that publishes
// the difference. Two refreshes of one owner run in order on its actor, so the last one wins.
import type { ThreadId } from "@mythra/protocol";
import { readFollowUpDesk } from "../engine/desk-follow-ups.ts";
import type { Tx } from "../engine/tx.ts";
import type { ThreadStep } from "../engine/view.ts";
import type { Store } from "../store/store.ts";

/** What this needs of the engine core (not `EngineCore` itself: records.ts imports this file). */
export interface DeskCore {
  readonly store: Store;
  commit(tx: Tx): Promise<unknown>;
  actor(threadId: ThreadId): { step(fn: (s: ThreadStep) => void): Promise<unknown> };
  log(message: string, err?: unknown): void;
}

const touched = new WeakMap<Tx, Set<string>>();

/** This transaction changes a follow-up or a wake that `threadId` owns, or ends or cancels a sub-agent of its. */
export function touchDesk(tx: Tx, threadId: string): void {
  const set = touched.get(tx) ?? new Set<string>();
  set.add(threadId);
  touched.set(tx, set);
}

/** Commits `tx`; then each owner it touched republishes its Desk entries if they changed. */
export async function commitWithDesk(core: DeskCore, tx: Tx): Promise<void> {
  await refreshingDesk(core, [...(touched.get(tx) ?? [])], () => core.commit(tx));
}

/** The same around a write that isn't a lane transaction of its own (another thread's step). */
export async function refreshingDesk<T>(
  core: DeskCore,
  owners: readonly string[],
  write: () => Promise<T>,
): Promise<T> {
  const before = await Promise.all(owners.map((id) => readFollowUpDesk(core.store, id)));
  const written = await write();
  owners.forEach((id, i) => {
    const prev = before[i];
    if (!prev) return;
    core
      .actor(id as ThreadId)
      .step((s) => s.deskSince(prev))
      .catch((err) => {
        if ((err as Error)?.name !== "Halted") core.log("follow-up Desk refresh failed", err);
      });
  });
  return written;
}
