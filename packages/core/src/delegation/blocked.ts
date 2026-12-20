// A child whose request waits on its parent agent is `blocked` (lifecycle.md C4/C5), so the Agents
// panel and the toolbar can say "waiting" from engine state. Derived from the child's open routes
// each time one opens or closes, so a missed event can't leave a task stuck in either state.

import { Tx } from "../engine/tx.ts";
import {
  type ChildTaskEvent,
  type ChildTaskState,
  isChildTerminal,
  reduceChildTask,
} from "../lifecycle/child-task.ts";
import { commit, type DelegationCtx } from "./context.ts";
import { latestTaskOf, type TaskRecord, updateTask } from "./tasks.ts";

/** The reducer's view of a stored task. */
export function taskState(t: TaskRecord, openRequests: number): ChildTaskState {
  const live = !isChildTerminal(t.status);
  return {
    status: t.status,
    delivery: t.delivery,
    launchApproval: t.launchApproval,
    paid: t.billing.source === "apiKey" || t.billing.source === "unknown",
    ...(t.stopCause && !live ? { stopCause: t.stopCause } : {}),
    ...(t.stopCause && live ? { stopPending: t.stopCause } : {}),
    openRequests,
  };
}

/** Moves the child's task between `running` and `blocked` to match its open routed requests. */
export async function syncBlocked(
  ctx: DelegationCtx,
  childThreadId: string,
  kind: "approval" | "question" = "approval",
): Promise<void> {
  const { store } = ctx.core;
  const task = await latestTaskOf(store, childThreadId);
  if (task?.status !== "running" && task?.status !== "blocked") return;
  const row = await store.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM child_requests WHERE task_id = ? AND state != 'closed'",
    [task.id],
  );
  const open = Number(row?.n ?? 0);
  let event: ChildTaskEvent | null = null;
  let seed = 0;
  if (open > 0 && task.status === "running") {
    event = { type: "requestOpened", kind };
    seed = open - 1;
  } else if (open === 0 && task.status === "blocked") {
    event = { type: "requestSettled" };
    seed = 1;
  }
  if (!event) return;
  const r = reduceChildTask(taskState(task, seed), event);
  if (!r.ok) return;
  // Its only effect is `routeToParent`, which the route row already is.
  const tx = new Tx();
  updateTask(tx, task, { ...task, status: r.state.status });
  await commit(ctx, tx);
}
