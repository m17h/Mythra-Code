// Sub-agents after the engine died (lifecycle.md §10.4 C9, subagents.md §4.6): on the lane, once
// every thread has recovered. A child's turn, its task, the wake that claims its result, and an
// approved launch's run are commits of their own, so this also takes the step the engine's last
// commit had left. Nothing is sent: what would run waits for the user, and so do results (I-C5).
import { loadRequest } from "../engine/rows.ts";
import { turnEvent } from "../engine/turns.ts";
import { recoverRoutes } from "./child-requests.ts";
import type { DelegationCtx } from "./context.ts";
import { startApprovedChild } from "./launch.ts";
import { briefOf, openLaunchRequest } from "./requests.ts";
import { applyTaskEvents, type FollowUps, lastTurnOf, onChildTurn, setSlotWait } from "./settle.ts";
import { loadTask, loadTasks, type TaskRecord } from "./tasks.ts";
import { holdWakes } from "./wakes.ts";

export async function recoverTasks(ctx: DelegationCtx, fx: FollowUps): Promise<void> {
  const tasks = (statuses: string) =>
    loadTasks(ctx.core.store, `status IN (${statuses}) ORDER BY created_at, id`, []);
  // Routed requests died with the child's session; none is re-delivered.
  await recoverRoutes(ctx);
  for (const t of await tasks("'awaiting_launch_approval'")) await recoverLaunch(ctx, fx, t);
  for (const t of await tasks("'queued', 'starting', 'running', 'blocked'")) {
    await followTurn(ctx, fx, t);
  }
  await holdWakes(ctx);
}

/** C2: the launch goes on waiting for its approval, unless that was given and not yet acted on. */
async function recoverLaunch(ctx: DelegationCtx, fx: FollowUps, t: TaskRecord): Promise<void> {
  const { store } = ctx.core;
  const request = t.launchRequestId ? await loadRequest(store, t.launchRequestId) : null;
  const answer = request?.claim?.answer;
  if (answer?.kind === "childLaunch") {
    await applyTaskEvents(ctx, fx, t, [{ type: "launchDecision", approved: answer.approve }]);
  } else if (request?.state !== "open") {
    await openLaunchRequest(ctx, t, (await briefOf(store, t.childThreadId))?.text ?? "");
  }
}

/** C9: the task follows what became of its child's turn. */
async function followTurn(ctx: DelegationCtx, fx: FollowUps, t: TaskRecord): Promise<void> {
  // No turn: the launch was approved, and its run hadn't been created.
  const turn = (await lastTurnOf(ctx, t.childThreadId)) ?? (await startApprovedChild(ctx, t));
  if (!turn) return;
  if (turn.status === "queued") {
    await holdRun(ctx, t);
    await setSlotWait(ctx, t.childThreadId, null); // it waits for the user now
    const now = (await loadTask(ctx.core.store, t.id)) ?? t;
    await applyTaskEvents(ctx, fx, now, [{ type: "engineRecovered", turnEnded: false }]);
  } else if (turn.status === "unresolved" || turn.endReason === "engineLost") {
    await applyTaskEvents(ctx, fx, t, [{ type: "engineRecovered", turnEnded: true }]);
  } else {
    await onChildTurn(ctx, fx, turn); // it had ended before, and the task hadn't heard
  }
}

/** A run created here waits for the user, like every turn the restart found queued. */
async function holdRun(ctx: DelegationCtx, t: TaskRecord): Promise<void> {
  const actor = ctx.core.actor(t.childThreadId);
  await actor.step(async (s) => {
    const turn = s.view.activeTurn;
    if (turn?.status !== "queued" || s.thread.hold) return;
    await turnEvent(s, actor, turn, { type: "engineRecovered", providerAlive: false });
  });
}

/** The parents with a result, or a follow-up that fired, that no wake has claimed. */
export async function owedParents(ctx: DelegationCtx): Promise<string[]> {
  const rows = await ctx.core.store.all<{ p: string }>(
    `SELECT parent_thread_id AS p FROM delegated_tasks WHERE delivery = 'pending'
     UNION SELECT owner_thread_id FROM follow_ups WHERE status = 'fired' AND delivery = 'pending'`,
  );
  return rows.map((r) => r.p);
}
