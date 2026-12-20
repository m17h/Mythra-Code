// Deliver or Dismiss on a held wake (subagents.md §4.6, F14): Morgan's choice for child results that
// waited, after a restart or while the parent couldn't take work. A held wake never carries a
// child's request: those are denied when the wake is held (decisions/0006).
import type { TurnId } from "@mythra/protocol";
import { EngineError } from "../engine/errors.ts";
import { Tx } from "../engine/tx.ts";
import { settleWakeFollowUps } from "../followups/wake-items.ts";
import { updateRows } from "../store/sql.ts";
import { commit, type DelegationCtx } from "./context.ts";
import { touchDesk } from "./desk-refresh.ts";
import { loadTasks, updateTask } from "./tasks.ts";
import { type Route, route, settleWake, startWakeRun, type WakeRow } from "./wakes.ts";

export async function heldWake(
  ctx: DelegationCtx,
  parentThreadId: string,
  action: "deliver" | "dismiss",
  dispatch: (r: Route) => Promise<void>,
): Promise<{ turnId?: TurnId }> {
  const { store } = ctx.core;
  const w = await store.get<WakeRow>(
    "SELECT * FROM parent_wakes WHERE parent_thread_id = ? AND state = 'held' ORDER BY generation DESC LIMIT 1",
    [parentThreadId],
  );
  if (!w) throw new EngineError("INVALID_STATE", "there are no held child results");
  const at = new Date(ctx.core.ports.clock.now()).toISOString();
  const tx = new Tx();
  touchDesk(tx, parentThreadId);
  const tasks = await loadTasks(store, "wake_id = ?", [w.id]);
  if (action === "dismiss") {
    tx.write(
      updateRows(
        "parent_wakes",
        { state: "superseded", updated_at: at },
        { id: w.id, state: "held" },
        1,
      ),
    );
    for (const t of tasks) updateTask(tx, t, { ...t, delivery: "disposed" });
    await settleWakeFollowUps(tx, store, w.id, "disposed", at);
    await commit(ctx, tx);
    return {};
  }
  tx.write(
    updateRows(
      "parent_wakes",
      { state: "planned", updated_at: at },
      { id: w.id, state: "held" },
      1,
    ),
  );
  await commit(ctx, tx);
  const r = await route(ctx, w.id);
  if (r.kind === "newRun") {
    const turnId = await startWakeRun(ctx, r.wake, r.text);
    if (turnId) {
      await settleWake(ctx, r.wake.id, "dispatched", turnId);
      return { turnId };
    }
  } else await dispatch(r);
  return {};
}
