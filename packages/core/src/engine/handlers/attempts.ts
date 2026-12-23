// Attempt commands from a Receipt (product.md §2.4, §2.6): mark reviewed, discard and Keep. Each
// changes the thread's review state in its actor, so the Desk follows in the same transaction.
// Opening a Receipt never marks it reviewed; only these commands do.
import type { ReceiptId, Task, ThreadId } from "@mythra/protocol";
import { checkRev, EngineError, invalidState } from "../errors.ts";
import { finishKeep } from "../finish-keep.ts";
import { keep } from "../keep.ts";
import { parseDocs } from "../rows.ts";
import { type HandlerTable, onThread } from "./context.ts";

export const attemptHandlers: HandlerTable = {
  "attempt.markReviewed": (ctx, a: { threadId: ThreadId; receiptId: ReceiptId }) =>
    onThread(ctx, a.threadId, (s) => {
      checkRev(s.thread.rev, ctx.expectRev);
      if (s.thread.latestReceiptId !== a.receiptId) {
        throw invalidState("notLatest", "a newer Receipt replaced this one");
      }
      // Kept and discarded attempts stay as they are.
      if (s.thread.review === "unreviewed") s.view.thread = { ...s.thread, review: "reviewed" };
    }),

  /** Records the choice; nothing is deleted (the worktree goes with `checkout.remove`). */
  "attempt.discard": (ctx, a: { threadId: ThreadId }) =>
    onThread(ctx, a.threadId, async (s) => {
      checkRev(s.thread.rev, ctx.expectRev);
      if (s.view.activeTurn) throw new EngineError("THREAD_BUSY", "stop the running turn first");
      if (s.thread.review === "kept") throw invalidState("kept", "this attempt was kept");
      if (s.thread.review === "discarded") return;
      s.view.thread = { ...s.thread, review: "discarded" };
      // The task is abandoned once every attempt at it is discarded (product.md §2.2).
      const rows = await ctx.core.store.all(
        "SELECT doc FROM threads WHERE task_id = ? AND id != ?",
        [s.thread.taskId, s.thread.id],
      );
      const others = parseDocs<{ review: string }>(rows);
      if (others.some((t) => t.review !== "discarded")) return;
      const task = parseDocs<Task>(
        await ctx.core.store.all("SELECT doc FROM tasks WHERE id = ?", [s.thread.taskId]),
      )[0];
      if (task?.state === "open") {
        s.track("task", task);
        s.put("task", { ...task, state: "abandoned" });
      }
    }),

  "attempt.keep": keep,
  "attempt.finishKeep": finishKeep,
};
