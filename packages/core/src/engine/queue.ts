// The thread's queue (lifecycle.md §4): entries capture their binding when queued, and the head is
// revalidated against the thread's current binding in the same transaction that dispatches it
// (Q3–Q7). A held entry moves only when the user releases it with a rebind (I-Q1).
import type { Binding, QueueEntry, QueueEntryId, ThreadId, TurnInput } from "@mythra/protocol";
import {
  enqueue,
  type QueueEntryState,
  type QueueEvent,
  reduceQueueEntry,
} from "../lifecycle/queue.ts";
import { isTerminalTurn } from "../lifecycle/turn-types.ts";
import { bindingInput, resolveBinding } from "./binding.ts";
import { EngineError, fromRejection, notFound } from "./errors.ts";
import type { ActorIo } from "./io.ts";
import type { EnginePorts } from "./ports.ts";
import { clean } from "./support.ts";
import { createTurnInStep } from "./turn-create.ts";
import type { ThreadStep } from "./view.ts";

function queueState(q: QueueEntry): QueueEntryState {
  return clean({
    id: q.id,
    threadId: q.threadId,
    rev: q.rev,
    position: q.position,
    binding: q.binding,
    requires: q.requires,
    state: q.state,
    hold: q.hold,
    allowOnce: q.allowOnce,
  });
}

function mergeQueue(q: QueueEntry, s: QueueEntryState): QueueEntry {
  const { hold: _h, allowOnce: _a, ...rest } = q;
  return clean({
    ...rest,
    position: s.position,
    binding: s.binding,
    requires: s.requires,
    state: s.state,
    ...(s.hold === undefined ? {} : { hold: s.hold }),
    ...(s.allowOnce === undefined ? {} : { allowOnce: s.allowOnce }),
  });
}

/** The budget holding a new paid turn on this binding (Q1b, Q7); null for anything not `apiKey`. */
export function reachedBudget(ports: EnginePorts, b: Binding, threadId: ThreadId): string | null {
  if (b.billing !== "apiKey") return null;
  return ports.features.usage.reachedBudgetId?.({ billing: b.billing, threadId }) ?? null;
}

/** Q1: a busy or held thread queues the send; Q1b: an idle one over a reached budget holds it. */
export function enqueueInStep(
  step: ThreadStep,
  input: TurnInput,
  binding: Binding,
  reachedBudgetId: string | null = null,
): QueueEntry {
  const v = step.view;
  const id = step.env.next("QueueEntryId");
  const position = Math.max(-1, ...v.queue.map((q) => q.position)) + 1;
  const r = enqueue({
    id,
    threadId: v.thread.id,
    position,
    binding,
    afterTurnId: v.activeTurn?.id ?? v.latestTurn?.id ?? null,
    thread: {
      hasActiveTurn: v.activeTurn !== null,
      hasHold: v.thread.hold !== null,
      queueLength: v.queue.length,
    },
    reachedBudgetId,
  });
  if (!r.ok) throw fromRejection(r.rejection);
  const entry = mergeQueue(
    {
      id,
      rev: 0,
      threadId: v.thread.id,
      position,
      input,
      binding,
      requires: r.state.requires,
      state: r.state.state,
      createdAt: step.at,
    },
    r.state,
  );
  step.create("queueEntry", entry);
  step.setQueueEntry(entry);
  return entry;
}

/** The thread's binding as it would be captured right now (Q4's `currentBinding`). */
function currentBinding(step: ThreadStep, io: ActorIo): Binding | null {
  try {
    return resolveBinding(
      io.ports.providers,
      bindingInput(step.thread.binding),
      step.view.checkout,
    );
  } catch {
    return null; // provider unavailable: the entry waits, it isn't held
  }
}

/** Q3–Q7: offers the head of the queue for dispatch. No-op unless the thread is idle. */
export function dispatchQueue(step: ThreadStep, io: ActorIo): void {
  const v = step.view;
  const head = v.queue[0];
  if (head?.state !== "pending" || v.activeTurn || v.thread.hold) return;
  if (v.thread.state !== "open") return;
  const offered = reduceQueueEntry(queueState(head), {
    type: "dispatch",
    isHead: true,
    threadHasActiveTurn: false,
    threadHasHold: false,
  });
  if (!offered.ok) return;
  const binding = currentBinding(step, io);
  if (!binding) return;
  const checked = reduceQueueEntry(offered.state, {
    type: "revalidated",
    currentBinding: binding,
    priorTurnStatus: v.latestTurn?.status ?? null,
    reachedBudgetId: reachedBudget(io.ports, head.binding, v.thread.id),
  });
  if (!checked.ok) return;
  const entry = mergeQueue(head, checked.state);
  step.setQueueEntry(entry);
  if (!checked.effects.some((e) => e.type === "createTurn")) return;
  const turn = createTurnInStep(step, io, {
    input: entry.input,
    origin: "queue",
    binding: entry.binding,
    queueEntryId: entry.id,
  });
  step.setQueueEntry({ ...entry, dispatchedTurnId: turn.id });
}

export type QueueAction =
  | { type: "edit"; input: TurnInput }
  | { type: "move"; toIndex: number }
  | { type: "remove" }
  | { type: "release" }
  | { type: "allowOnce" };

/** Q2, Q8, Q9, Q10 from a command; then the queue gets a chance to move. */
export function queueCommand(
  step: ThreadStep,
  io: ActorIo,
  entryId: QueueEntryId,
  expectRev: number,
  action: QueueAction,
): void {
  const v = step.view;
  const entry = v.queue.find((q) => q.id === entryId);
  if (!entry) throw notFound("queue entry", entryId);
  const s = queueState(entry);
  let event: QueueEvent;
  switch (action.type) {
    case "edit":
      event = { type: "edit", expectRev };
      break;
    case "move":
      event = { type: "move", expectRev, position: entry.position };
      break;
    case "remove":
      event = { type: "remove", expectRev };
      break;
    case "allowOnce":
      event = { type: "allowOnce", expectRev };
      break;
    case "release": {
      const binding = currentBinding(step, io);
      if (!binding) {
        throw new EngineError("PROVIDER_UNAVAILABLE", "the thread's provider is not available", {
          details: { provider: v.thread.binding.provider },
        });
      }
      const latest = v.latestTurn && isTerminalTurn(v.latestTurn.status) ? v.latestTurn.id : null;
      event = { type: "release", expectRev, currentBinding: binding, latestTerminalTurnId: latest };
      break;
    }
  }
  const r = reduceQueueEntry(s, event);
  if (!r.ok) throw fromRejection(r.rejection, entry);
  let next = mergeQueue(entry, r.state);
  if (action.type === "edit") next = { ...next, input: action.input };
  step.setQueueEntry(next);
  if (action.type === "move") reorder(step, next, action.toIndex);
  dispatchQueue(step, io);
}

/** Renumbers positions so `moved` sits at `toIndex` among the live entries. */
function reorder(step: ThreadStep, moved: QueueEntry, toIndex: number): void {
  const rest = step.view.queue.filter((q) => q.id !== moved.id);
  const at = Math.min(toIndex, rest.length);
  const order = [...rest.slice(0, at), moved, ...rest.slice(at)];
  order.forEach((q, i) => {
    if (q.position !== i) step.setQueueEntry({ ...q, position: i });
  });
}
