// Fired follow-ups ride the same wakes as child results (followups.md §4.2): one open wake per
// owner thread, claimed into `parent_wakes.follow_up_ids`, delivered or disposed with the wake.
// These helpers keep delegation/wakes.ts to a few calls. Lane only.
import type { Thread } from "@mythra/protocol";
import { parseDocs } from "../engine/rows.ts";
import type { Tx } from "../engine/tx.ts";
import { reduceFollowUp } from "../lifecycle/follow-up.ts";
import { updateRows } from "../store/sql.ts";
import type { Store } from "../store/store.ts";
import { followUpWakeText } from "./outcome.ts";
import { type FollowUpRecord, loadFollowUps, updateFollowUp } from "./records.ts";

interface WakeIds {
  id: string;
  state: string;
  task_ids: string;
  follow_up_ids?: string;
  request_ids?: string;
}

export const followUpIdsOf = (w: { follow_up_ids?: string }): string[] =>
  JSON.parse(w.follow_up_ids ?? "[]") as string[];

const inList = (ids: readonly string[]) => `id IN (${ids.map(() => "?").join(", ") || "''"})`;

/** Fired follow-ups of this owner that no wake has claimed yet, oldest first. */
export function pendingFollowUps(store: Store, ownerThreadId: string): Promise<FollowUpRecord[]> {
  return loadFollowUps(
    store,
    "owner_thread_id = ? AND status = 'fired' AND delivery = 'pending' ORDER BY fired_at, id",
    [ownerThreadId],
  );
}

export function followUpsOfWake(store: Store, w: { follow_up_ids?: string }) {
  const ids = followUpIdsOf(w);
  return ids.length
    ? loadFollowUps(store, `${inList(ids)} AND status = 'fired'`, ids)
    : Promise.resolve([]);
}

/** FU3: the new wake claims them. */
export function claimFollowUps(tx: Tx, fus: readonly FollowUpRecord[], wakeId: string): void {
  for (const f of fus) {
    const r = reduceFollowUp(f, { type: "claimed" });
    if (r.ok) updateFollowUp(tx, f, { ...f, ...r.state, wakeId });
  }
}

/** FU4/FU5: the wake was accepted (delivered), or dismissed / its owner is gone (disposed). */
export async function settleWakeFollowUps(
  tx: Tx,
  store: Store,
  wakeId: string,
  how: "delivered" | "disposed",
  at: string,
): Promise<void> {
  const fus = await loadFollowUps(store, "wake_id = ? AND status = 'fired'", [wakeId]);
  for (const f of fus) {
    const r = reduceFollowUp(f, { type: how });
    if (r.ok) updateFollowUp(tx, f, { ...f, ...r.state, endedAt: at });
  }
}

/** The follow-up part of a wake's text; each is labelled with its thread's title and binding. */
export async function followUpWakeBlock(
  store: Store,
  fus: readonly FollowUpRecord[],
): Promise<string> {
  const ids = [...new Set(fus.map((f) => f.threadId))];
  const threads = parseDocs<Thread>(
    await store.all(`SELECT doc FROM threads WHERE ${inList(ids)}`, ids),
  );
  const byId = new Map(threads.map((t) => [t.id, t]));
  return followUpWakeText(fus, (f) => {
    const t = byId.get(f.threadId);
    return t ? `"${t.title}", ${t.binding.provider} · ${t.binding.model}` : "thread gone";
  });
}

/**
 * Removes a follow-up from the planned or held wake that claimed it. A wake left with nothing is
 * superseded and never sent. Returns whether that happened.
 */
export function dropFollowUpFromWake(tx: Tx, w: WakeIds, followUpId: string, at: string): boolean {
  const rest = followUpIdsOf(w).filter((id) => id !== followUpId);
  const others = [w.task_ids, w.request_ids ?? "[]"].map((j) => (JSON.parse(j) as string[]).length);
  const empty = rest.length === 0 && others.every((n) => n === 0);
  tx.write(
    updateRows(
      "parent_wakes",
      empty
        ? { state: "superseded", follow_up_ids: "[]", updated_at: at }
        : { follow_up_ids: JSON.stringify(rest), updated_at: at },
      { id: w.id, state: w.state },
      1,
    ),
  );
  return empty;
}
