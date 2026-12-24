// The Receipt a thread stands on after an undo. The latest one describes work that's gone from the files:
// keeping it would commit what was just undone, and there would be no way to keep or land what's left.
// So the thread goes back to the Receipt of the last turn that isn't undone, and it's kept again when
// the files are exactly the commit it was kept as. Redo returns to the Receipt from before.
import type { Receipt, ReceiptId, Thread, ThreadId, Turn, UndoRecord } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { parseReview, type ReviewView, reviewReadsFor } from "../engine/review.ts";
import { parseDoc } from "../engine/rows.ts";
import type { ThreadStep } from "../engine/view.ts";

export interface Standing {
  receipt: Receipt;
  review: Thread["review"];
  view: ReviewView;
}

/** Turn `t` was undone, by itself or with an earlier one, and that wasn't redone. */
const UNDONE = `EXISTS (SELECT 1 FROM items i JOIN turns u ON u.id = json_extract(i.doc, '$.undo.turnId')
  WHERE i.thread_id = t.thread_id AND i.type = 'notice' AND json_extract(i.doc, '$.undo.state') = 'done'
    AND u.seq <= t.seq AND t.created_at < i.at)`;

/**
 * Null: the thread stays on its latest Receipt. That's so for its first turn, and when a commit since
 * the earlier Receipt means that one couldn't be kept either.
 */
export async function receiptAfterUndo(
  core: EngineCore,
  thread: Thread,
  turn: Turn,
  at: { path: string; head: string; tree: string },
): Promise<Standing | null> {
  if (thread.review === "discarded") return null;
  const row = await core.store.get<{ id: string; head: string }>(
    `SELECT r.id, s.head FROM receipts r JOIN turns t ON t.id = r.turn_id
       JOIN snapshots s ON s.id = json_extract(r.doc, '$.snapshotId')
     WHERE r.thread_id = ? AND t.seq < ? AND s.checkout_id = ? AND NOT ${UNDONE}
     ORDER BY t.seq DESC LIMIT 1`,
    [thread.id, turn.seq, thread.checkoutId],
  );
  if (!row) return null;
  const id = row.id as ReceiptId;
  if (thread.keptCommit === at.head) {
    const { tree } = await core.ports.git.commitInfo(at.path, at.head);
    if (tree === at.tree) return standingOf(core, thread.id, id, "kept");
  }
  return row.head === at.head ? standingOf(core, thread.id, id, "unreviewed") : null;
}

export async function standingOf(
  core: EngineCore,
  threadId: ThreadId,
  id: ReceiptId,
  review: Thread["review"],
): Promise<Standing | null> {
  const params = { thread: threadId, receipt: id };
  const one = "SELECT * FROM receipts WHERE thread_id = :thread AND id = :receipt";
  const [doc, ...reads] = await Promise.all([
    core.store.get("SELECT doc FROM receipts WHERE thread_id = ? AND id = ?", [threadId, id]),
    ...reviewReadsFor(":thread", one).map((r) => core.store.all(r.sql, params)),
  ]);
  const receipt = parseDoc<Receipt>(doc);
  const [receipts = [], runs = []] = reads;
  return receipt && { receipt, review, view: parseReview(threadId, receipts, runs) };
}

/** Puts the thread on it, and gives what it stood on before, for Redo. */
export function standOn(
  s: ThreadStep,
  to: Standing,
): NonNullable<UndoRecord["receiptBefore"]> | null {
  const { latestReceiptId: id, review } = s.thread;
  s.receiptIs(to.receipt, to.review, to.view);
  return id ? { id, review } : null;
}
