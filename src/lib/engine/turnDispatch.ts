import { startClaudeTurn as nativeClaudeTurn } from "../claude";
import { startCursorTurn as nativeCursorTurn } from "../cursor";
import { rpc, type JsonObject } from "../codex";
import { useTaskStore, type ThreadTaskState } from "../taskStore";

export const NOT_DISPATCHED_PREFIX = "MYTHRA_NOT_DISPATCHED:";

/** A local refusal before provider I/O. Never retry or stop the other owner. */
export class TurnDispatchConflict extends Error {
  constructor() {
    super(NOT_DISPATCHED_PREFIX + " Another prompt is still starting in this thread. Wait for its provider to respond before trying again.");
    this.name = "TurnDispatchConflict";
  }
}

interface PendingStart {
  priorActive?: string;
  priorCompleted?: string;
  promptOrder?: number;
  observed?: string;
  unsubscribe: () => void;
}

// One engine owns the native starts for this machine. Thread IDs are shared
// across its UI, remote host, schedules, recipes and managed agents.
const pending = new Map<string, PendingStart>();

function release(threadId: string, owner: PendingStart) {
  // A fast terminal event can have released this owner before its reply.
  if (pending.get(threadId) !== owner) return;
  pending.delete(threadId);
  owner.unsubscribe();
}

function observe(threadId: string, owner: PendingStart, task?: ThreadTaskState) {
  if (!task || pending.get(threadId) !== owner) return;
  if (task.activeTurnId) {
    if (task.activeTurnId !== owner.priorActive && task.activeTurnId !== owner.priorCompleted) {
      owner.observed ??= task.activeTurnId;
    }
    return;
  }
  // A replay of the previous receipt, a status-only disconnect or an
  // ID-less stop cannot prove this start finished. Some providers deliver
  // completion before both the start event and the start reply. Accept a
  // fresh terminal receipt in that case, but never one for a different
  // turn after we have observed the activation.
  const id = task.lastCompletedTurnId;
  if (id && id !== owner.priorCompleted && id !== owner.priorActive
    && (!owner.observed || owner.observed === id)
    && (task.lastCompletedTurnStatus === "completed" || task.lastCompletedTurnStatus === "interrupted" || task.lastCompletedTurnStatus === "error")) {
    // A delayed historical receipt can predate even the previous completion.
    // Only inspect the retained timeline in this unusual ACK race.
    const order = owner.promptOrder;
    if (order !== undefined && (task.messages.some((row) => row.turnId === id && (row.timelineOrder ?? Infinity) < order)
      || task.activities.some((row) => row.turnId === id && (row.timelineOrder ?? Infinity) < order))) return;
    release(threadId, owner);
  }
}

/** Preflight before publishing optimistic ownership. A subscriber can start a
 * follow-up inside completeTurn, before this gate's own listener runs. */
export function turnDispatchPending(threadId: string): boolean {
  const owner = pending.get(threadId);
  if (owner) observe(threadId, owner, useTaskStore.getState().tasks[threadId]);
  return pending.has(threadId);
}

export function assertTurnDispatchAvailable(threadId: string) {
  if (turnDispatchPending(threadId)) throw new TurnDispatchConflict();
}

// Reserve synchronously. No await or queue may intervene between the caller's
// final validation (permissions, billing, cancellation, remote receipt) and
// the original adapter call. Once acknowledged the existing runtime owners
// govern the active turn. Failures pass through unchanged for their original
// uncertainty and recovery handling.
async function dispatch<T>(threadId: string, start: () => Promise<T>): Promise<T> {
  if (!threadId?.trim()) throw new Error(NOT_DISPATCHED_PREFIX + " A thread is required to start a turn.");
  assertTurnDispatchAvailable(threadId);
  const task = useTaskStore.getState().tasks[threadId];
  const owner: PendingStart = {
    priorActive: task?.activeTurnId,
    priorCompleted: task?.lastCompletedTurnId,
    promptOrder: task?.pendingTurnStartOrder,
    unsubscribe: useTaskStore.subscribe((state, previous) => {
      if (state.tasks[threadId] !== previous.tasks[threadId]) observe(threadId, owner, state.tasks[threadId]);
    }),
  };
  pending.set(threadId, owner);
  try {
    return await start();
  } finally {
    release(threadId, owner);
  }
}

export const startClaudeTurn: typeof nativeClaudeTurn = (options) =>
  dispatch(options.threadId, () => nativeClaudeTurn(options));

export const startCursorTurn: typeof nativeCursorTurn = (options) =>
  dispatch(options.threadId, () => nativeCursorTurn(options));

export function startCodexTurn<T = JsonObject>(params: JsonObject): Promise<T> {
  return dispatch(typeof params.threadId === "string" ? params.threadId : "", () => rpc<T>("turn/start", params));
}
