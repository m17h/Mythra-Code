// A task's life after launch (lifecycle.md C2–C9): the child's turn drives it, a cancel or Stop
// latches and cascades, and a settled task records its result and plans a wake. Every function
// here runs on the engine's global lane; provider I/O only happens in hooks after commit.
import type { SlotLimit, Turn, TurnStatus } from "@mythra/protocol";
import type { TurnChangedEvent } from "../engine/ports.ts";
import { loadThread } from "../engine/rows.ts";
import { turnEvent } from "../engine/turns.ts";
import { Tx } from "../engine/tx.ts";
import {
  type ChildTaskEffect,
  type ChildTaskEvent,
  type ChildTaskState,
  type ChildTurnOutcome,
  isChildTerminal,
  reduceChildTask,
} from "../lifecycle/child-task.ts";
import { accessRank } from "./access.ts";
import { taskState } from "./blocked.ts";
import { taskRequests } from "./child-requests.ts";
import { activeTurn, commit, type DelegationCtx, ToolError } from "./context.ts";
import { touchDesk } from "./desk-refresh.ts";
import { startApprovedChild } from "./launch.ts";
import { expireLaunchRequest } from "./requests.ts";
import { computeResult } from "./results.ts";
import {
  latestTaskOf,
  loadTask,
  loadTasks,
  type TaskRecord,
  TERMINAL_SQL,
  updateTask,
} from "./tasks.ts";

/** Lane follow-ups the settle steps ask for; the service runs them after the current lane task. */
export interface FollowUps {
  planWake(parentThreadId: string, held: boolean): void;
}

/** Applies events in order, writes the task once, then runs the effects. */
export async function applyTaskEvents(
  ctx: DelegationCtx,
  fx: FollowUps,
  task: TaskRecord,
  events: readonly ChildTaskEvent[],
  lastTurn: Turn | null = null,
  seed: Partial<ChildTaskState> = {},
): Promise<TaskRecord> {
  let state: ChildTaskState = { ...taskState(task, 0), ...seed };
  const effects: ChildTaskEffect[] = [];
  for (const e of events) {
    const r = reduceChildTask(state, e);
    if (!r.ok) {
      if (r.rejection.code === "outside_ceiling") {
        throw new ToolError(
          "outside_ceiling",
          "The user gave this child more access than you have.",
        );
      }
      continue; // a stale event (the task moved on); nothing to do
    }
    state = r.state;
    effects.push(...r.effects);
  }
  const at = new Date(ctx.core.ports.clock.now()).toISOString();
  let next: TaskRecord = {
    ...task,
    status: state.status,
    delivery: state.delivery,
    launchApproval: state.launchApproval,
  };
  if (next.status !== "queued") delete next.waitsForSlot;
  const cause = state.stopCause ?? state.stopPending;
  if (cause) next.stopCause = cause;
  if (next.status !== "queued" && next.status !== "awaitingLaunchApproval" && !next.startedAt) {
    next.startedAt = at;
  }
  if (isChildTerminal(next.status) && !isChildTerminal(task.status)) {
    next.endedAt = at;
    next = { ...next, result: await computeResult(ctx.core.store, next, lastTurn) };
  }
  if (JSON.stringify(next) === JSON.stringify(task)) return task;
  const tx = new Tx();
  const written = updateTask(tx, task, next);
  // Its parent is at work until it ends, or until it's cancelled and its result comes back to nobody.
  if (isChildTerminal(next.status) || next.delivery !== task.delivery) {
    touchDesk(tx, task.parentThreadId);
  }
  await commit(ctx, tx);
  await runEffects(ctx, fx, written, effects);
  if (isChildTerminal(written.status) && !isChildTerminal(task.status)) {
    await settleAncestor(ctx, fx, written.parentThreadId);
  }
  return written;
}

/** What holds the thread's queued run back changed (slots.ts). */
export async function setSlotWait(
  ctx: DelegationCtx,
  childThreadId: string,
  limit: SlotLimit | null,
): Promise<void> {
  const task = await latestTaskOf(ctx.core.store, childThreadId);
  if (task?.status !== "queued" || (task.waitsForSlot ?? null) === limit) return;
  const { waitsForSlot: _, ...rest } = task;
  const tx = new Tx();
  updateTask(tx, task, limit ? { ...rest, waitsForSlot: limit } : rest);
  await commit(ctx, tx);
}

async function runEffects(
  ctx: DelegationCtx,
  fx: FollowUps,
  task: TaskRecord,
  effects: readonly ChildTaskEffect[],
): Promise<void> {
  for (const e of effects) {
    switch (e.type) {
      case "planWake":
        fx.planWake(task.parentThreadId, e.held);
        break;
      case "stopChildTurn":
        await stopThreadTurn(ctx, task.childThreadId);
        break;
      case "cascadeStop":
        await cascadeChildren(ctx, fx, task.childThreadId);
        break;
      case "expireChildLaunchRequest":
        if (task.launchRequestId) await expireLaunchRequest(ctx, task.launchRequestId);
        break;
      case "startChildRun":
        await startApprovedChild(ctx, task);
        break;
      default:
        break; // Desk entries and timeline cards are derived from the rows
    }
  }
}

/** Stops the child thread's live turn as its parent (T14 with `parentStop`; latched while starting). */
async function stopThreadTurn(ctx: DelegationCtx, threadId: string): Promise<void> {
  const actor = ctx.core.actor(threadId as TaskRecord["childThreadId"]);
  await actor.step(async (s) => {
    const t = s.view.activeTurn;
    if (t && t.status !== "unresolved")
      await turnEvent(s, actor, t, { type: "stop", by: "parent" });
  });
}

const OUTCOME: Partial<Record<TurnStatus, ChildTurnOutcome>> = {
  completed: "completed",
  failed: "failed",
  interrupted: "interrupted",
  cancelled: "cancelled",
  abandoned: "abandoned",
};

async function descendantsActive(ctx: DelegationCtx, threadId: string): Promise<boolean> {
  const r = await ctx.core.store.get(
    `SELECT 1 AS x FROM delegated_tasks WHERE parent_thread_id = ? AND status NOT IN ${TERMINAL_SQL} LIMIT 1`,
    [threadId],
  );
  return r !== undefined;
}

/** C3/C6/C7: the child's turn moved; its task follows. */
export async function onChildTurn(
  ctx: DelegationCtx,
  fx: FollowUps,
  e: Pick<TurnChangedEvent, "threadId" | "status">,
): Promise<void> {
  const task = await latestTaskOf(ctx.core.store, e.threadId);
  if (!task || isChildTerminal(task.status) || task.status === "awaitingLaunchApproval") return;
  const events: ChildTaskEvent[] = [];
  const startFrom = (s: string) => {
    if (s === "queued") events.push({ type: "turnStarting" });
    if (s === "queued" || s === "starting") events.push({ type: "turnStarted" });
  };
  const outcome = OUTCOME[e.status];
  if (e.status === "starting") {
    if (task.status === "queued") events.push({ type: "turnStarting" });
  } else if (e.status === "running" || e.status === "stopping") {
    startFrom(task.status);
  } else if (outcome) {
    if (task.status === "queued") events.push({ type: "turnStarting" });
    if (task.status === "waitingChildren") return;
    events.push({
      type: "turnEnded",
      outcome,
      descendantsActive: await descendantsActive(ctx, e.threadId),
    });
  }
  if (events.length === 0) return;
  const turn = outcome ? await lastTurnOf(ctx, e.threadId) : null;
  await applyTaskEvents(ctx, fx, task, events, turn);
}

export async function lastTurnOf(ctx: DelegationCtx, threadId: string): Promise<Turn | null> {
  const r = await ctx.core.store.get<{ doc: string }>(
    "SELECT doc FROM turns WHERE thread_id = ? ORDER BY seq DESC LIMIT 1",
    [threadId],
  );
  return r ? (JSON.parse(r.doc) as Turn) : null;
}

/** C7: a child waiting on its own children settles once the last of them does. */
async function settleAncestor(ctx: DelegationCtx, fx: FollowUps, threadId: string): Promise<void> {
  const task = await latestTaskOf(ctx.core.store, threadId);
  if (task?.status !== "waitingChildren") return;
  if (await descendantsActive(ctx, threadId)) return;
  const turn = await lastTurnOf(ctx, threadId);
  // The reducer kept the turn's outcome only in memory (C6); restate it from the turn row.
  const turnOutcome = (turn && OUTCOME[turn.status]) ?? "failed";
  await applyTaskEvents(ctx, fx, task, [{ type: "subtreeSettled" }], turn, { turnOutcome });
}

/** Every active task below `threadId`, depth-first (the cancel's ceiling check covers them all). */
async function subtree(
  ctx: DelegationCtx,
  threadId: string,
  out: TaskRecord[] = [],
): Promise<TaskRecord[]> {
  const kids = await loadTasks(
    ctx.core.store,
    `parent_thread_id = ? AND status NOT IN ${TERMINAL_SQL}`,
    [threadId],
  );
  for (const k of kids) {
    out.push(k);
    await subtree(ctx, k.childThreadId, out);
  }
  return out;
}

/** C8 from an agent: every node is checked against the caller's ceiling before anything stops. */
export async function cancelByAgent(
  ctx: DelegationCtx,
  fx: FollowUps,
  task: TaskRecord,
  ceiling: TaskRecord["access"],
): Promise<TaskRecord> {
  if (isChildTerminal(task.status)) return task; // F18
  for (const node of [task, ...(await subtree(ctx, task.childThreadId))]) {
    const t = await loadThread(ctx.core.store, node.childThreadId);
    if (t && accessRank(t.binding.accessLevel) > accessRank(ceiling)) {
      throw new ToolError(
        "outside_ceiling",
        `The user raised ${node.id} above your access; only the user can stop it now.`,
      );
    }
  }
  return cancelTask(ctx, fx, task, "toolCancel");
}

export async function cancelTask(
  ctx: DelegationCtx,
  fx: FollowUps,
  task: TaskRecord,
  cause: "toolCancel" | "userStop" | "cascade",
): Promise<TaskRecord> {
  const fresh = (await loadTask(ctx.core.store, task.id)) ?? task;
  if (isChildTerminal(fresh.status) || fresh.stopCause) return fresh; // already stopping
  return applyTaskEvents(ctx, fx, fresh, [{ type: "cancel", cause, ceilingOk: true }]);
}

/** Stop cascades depth-first to every active child of `threadId` (I-C2). */
async function cascadeChildren(ctx: DelegationCtx, fx: FollowUps, threadId: string): Promise<void> {
  const kids = await loadTasks(
    ctx.core.store,
    `parent_thread_id = ? AND status NOT IN ${TERMINAL_SQL}`,
    [threadId],
  );
  for (const k of kids) await cancelTask(ctx, fx, k, "cascade");
}

/** A user Stop on `threadId`'s running turn: its own task (if a child) and all its children. */
export async function onStop(ctx: DelegationCtx, fx: FollowUps, threadId: string): Promise<void> {
  const own = await latestTaskOf(ctx.core.store, threadId);
  if (own && !isChildTerminal(own.status) && !own.stopCause) {
    // Morgan pressed Stop inside the child: the parent is woken with the result (§5.3).
    await cancelTask(ctx, fx, own, "userStop");
  }
  await cascadeChildren(ctx, fx, threadId);
}

/** §4.2: the parent read a terminal result itself. */
export async function acknowledge(
  ctx: DelegationCtx,
  fx: FollowUps & { ackWake(wakeId: string, taskId: string): Promise<void> },
  task: TaskRecord,
): Promise<TaskRecord> {
  if (!isChildTerminal(task.status)) return task;
  if (task.delivery !== "pending" && task.delivery !== "claimed") return task;
  const wakeId = task.wakeId;
  const next = await applyTaskEvents(ctx, fx, task, [{ type: "acknowledge" }]);
  if (wakeId) await fx.ackWake(wakeId, task.id);
  return next;
}

/** Facts the TaskView derives: the child's live turn and open requests (for the parent to answer). */
export async function viewFacts(ctx: DelegationCtx, task: TaskRecord) {
  const turn = await activeTurn(ctx, task.childThreadId);
  // Only requests already routed to the parent count, so a `blocked` view always lists what to
  // answer (a request is routed on the lane just after the child's step opens it).
  const requests = await taskRequests(ctx.core.store, task.id);
  return {
    turnStatus: turn?.status ?? null,
    pendingQuestion: requests.some((r) => r.kind === "question"),
    pendingApproval: requests.some((r) => r.kind === "approval"),
    requests,
  };
}
