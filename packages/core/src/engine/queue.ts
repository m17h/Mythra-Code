// The thread's queue (lifecycle.md §4): entries capture their binding when queued, and the head is
// revalidated against the thread's current binding in the same transaction that dispatches it
// (Q3–Q7). A held entry moves only when the user releases it with a rebind (I-Q1). "Send now"
// (`queue.steer`, Q13–Q17) claims an entry once and steers it into the running turn, or starts a
// turn with it when nothing runs.
import type {
  Binding,
  QueueEntry,
  QueueEntryId,
  ThreadId,
  TurnId,
  TurnInput,
  TurnOrigin,
} from "@mythra/protocol";
import {
  enqueue,
  type QueueEntryState,
  type QueueEvent,
  reduceQueueEntry,
} from "../lifecycle/queue.ts";
import { isTerminalTurn } from "../lifecycle/turn-types.ts";
import { blobUnref } from "../store/blobs.ts";
import {
  ATTACHMENT_OWNER,
  addUserMessage,
  holdAttachments,
  requireImages,
} from "../visuals/attachments.ts";
import { bindingInput, resolveBinding } from "./binding.ts";
import { EngineError, fromRejection, invalidState, notFound } from "./errors.ts";
import type { ActorIo } from "./io.ts";
import type { EnginePorts } from "./ports.ts";
import { clean } from "./support.ts";
import { createTurnInStep } from "./turn-create.ts";
import type { ThreadStep } from "./view.ts";

export function queueState(q: QueueEntry): QueueEntryState {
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
    steerTurnId: q.steer?.turnId,
  });
}

export function mergeQueue(q: QueueEntry, s: QueueEntryState): QueueEntry {
  const { hold: _h, allowOnce: _a, steer: _s, ...rest } = q;
  return clean({
    ...rest,
    position: s.position,
    binding: s.binding,
    requires: s.requires,
    state: s.state,
    ...(s.hold === undefined ? {} : { hold: s.hold }),
    ...(s.allowOnce === undefined ? {} : { allowOnce: s.allowOnce }),
    ...(s.steerTurnId === undefined ? {} : { steer: { turnId: s.steerTurnId } }),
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
  holdAttachments(step.tx, owner(id), input.attachments, step.at);
  return entry;
}

/**
 * A message the user sends: a run now (T1), or a queue entry while the thread is busy, held or has a
 * queue (Q1), or is over a reached API-key budget (Q1b).
 */
export function sendInStep(
  step: ThreadStep,
  io: ActorIo,
  m: { input: TurnInput; origin: TurnOrigin; binding: Binding },
): { turnId: TurnId } | { queueEntryId: QueueEntryId } {
  const v = step.view;
  const reached = reachedBudget(io.ports, m.binding, v.thread.id);
  if (v.activeTurn || v.thread.hold || v.queue.length > 0 || reached !== null) {
    return { queueEntryId: enqueueInStep(step, m.input, m.binding, reached).id };
  }
  return { turnId: createTurnInStep(step, io, m).id };
}

const owner = (id: QueueEntryId) => ({ type: ATTACHMENT_OWNER.queueEntry, id });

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
  if (offered.ok) revalidateAndDispatch(step, io, head, offered.state);
}

/** Q4–Q7 on an entry in `dispatching`: a turn, or a hold. Null when it waits (no provider). */
function revalidateAndDispatch(
  step: ThreadStep,
  io: ActorIo,
  q: QueueEntry,
  offered: QueueEntryState,
): QueueEntry | null {
  const v = step.view;
  const binding = currentBinding(step, io);
  if (!binding) return null;
  const checked = reduceQueueEntry(offered, {
    type: "revalidated",
    currentBinding: binding,
    priorTurnStatus: v.latestTurn?.status ?? null,
    reachedBudgetId: reachedBudget(io.ports, q.binding, v.thread.id),
  });
  if (!checked.ok) return null;
  const entry = mergeQueue(q, checked.state);
  step.setQueueEntry(entry);
  if (!checked.effects.some((e) => e.type === "createTurn")) return entry;
  const turn = createTurnInStep(step, io, {
    input: entry.input,
    origin: "queue",
    binding: entry.binding,
    queueEntryId: entry.id,
  });
  const dispatched = { ...entry, dispatchedTurnId: turn.id };
  step.setQueueEntry(dispatched);
  return dispatched;
}

/** What `queue.steer` answers. */
export type SteerQueuedResult = { via: "steer" | "turn" | "held"; turnId?: TurnId };

/**
 * `queue.steer` (Q13, Q17). With a running turn on a provider that steers, the entry is claimed
 * for that turn in this transaction and the steer goes out once, after commit (`steerQueued`);
 * its outcome is a later step (`steerQueuedOutcome`). With nothing running, the entry dispatches
 * now, revalidated like the head of the queue.
 */
export function steerQueuedInStep(
  step: ThreadStep,
  io: ActorIo,
  entryId: QueueEntryId,
  expectRev: number,
): SteerQueuedResult {
  const v = step.view;
  const entry = v.queue.find((q) => q.id === entryId);
  if (!entry) throw notFound("queue entry", entryId);
  if (v.thread.state !== "open") throw invalidState(v.thread.state, "the thread isn't open");
  // One steer out at a time (`queue_one_dispatching`): the next waits for the first's outcome.
  if (v.queue.some((q) => q.id !== entryId && q.state === "dispatching")) {
    throw invalidState("dispatching", "another queued message is being sent; try again shortly");
  }
  const t = v.activeTurn;
  if (t) {
    if (t.status !== "running") {
      throw invalidState(t.status, "a message can join a run only while it's running");
    }
    const info = io.ports.providers.info(t.binding.provider);
    if (!info?.capabilities.steer) {
      throw new EngineError(
        "CAPABILITY_UNSUPPORTED",
        `${info?.displayName ?? t.binding.provider} can't take a message during a run`,
      );
    }
    requireImages(io.ports, t.binding.provider, entry.input);
    const r = reduceQueueEntry(queueState(entry), {
      type: "steer",
      expectRev,
      turnId: t.id,
      turnBinding: t.binding,
    });
    if (!r.ok) throw fromRejection(r.rejection, entry);
    step.setQueueEntry(mergeQueue(entry, r.state));
    step.tx.afterCommit(() => io.steerQueued(entry.id, t.id, entry.input));
    return { via: "steer", turnId: t.id };
  }
  const r = reduceQueueEntry(queueState(entry), {
    type: "sendNow",
    expectRev,
    threadHasActiveTurn: false,
    threadHasHold: v.thread.hold !== null,
  });
  if (!r.ok) throw fromRejection(r.rejection, entry);
  requireImages(io.ports, entry.binding.provider, entry.input);
  const next = revalidateAndDispatch(step, io, entry, r.state);
  if (!next) {
    throw new EngineError("PROVIDER_UNAVAILABLE", "the thread's provider is not available", {
      details: { provider: v.thread.binding.provider },
    });
  }
  return next.dispatchedTurnId ? { via: "turn", turnId: next.dispatchedTurnId } : { via: "held" };
}

/** Q14–Q16: records how the steer went. A refused entry is still queued and may dispatch now. */
export function steerQueuedOutcome(
  step: ThreadStep,
  io: ActorIo,
  entryId: QueueEntryId,
  outcome: "accepted" | "refused" | "unknown",
): void {
  const entry = step.view.queue.find((q) => q.id === entryId);
  if (!entry?.steer) return; // recovery got there first
  const r = reduceQueueEntry(queueState(entry), { type: "steerOutcome", outcome });
  if (!r.ok) return;
  let next = mergeQueue(entry, r.state);
  const turnId = entry.steer.turnId;
  if (outcome === "accepted") {
    next = { ...next, dispatchedTurnId: turnId };
    addUserMessage(step, { turnId, input: entry.input, origin: "queue" });
  } else {
    step.addItem({
      type: "notice",
      turnId: step.view.activeTurn?.id ?? null,
      notice: "info",
      text:
        outcome === "refused"
          ? "The provider didn't take the message, so it's still queued."
          : "The provider didn't confirm the message. It's held so it can't be sent twice: " +
            "release it to send it again, or remove it.",
    });
  }
  step.setQueueEntry(next);
  dispatchQueue(step, io);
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
      const active = v.latestTurn && !isTerminalTurn(v.latestTurn.status) ? v.latestTurn.id : null;
      event = { type: "release", expectRev, currentBinding: binding, activeTurnId: active };
      break;
    }
  }
  const r = reduceQueueEntry(s, event);
  if (!r.ok) throw fromRejection(r.rejection, entry);
  let next = mergeQueue(entry, r.state);
  if (action.type === "edit") {
    requireImages(io.ports, entry.binding.provider, action.input);
    next = { ...next, input: action.input };
    holdAttachments(step.tx, owner(entry.id), action.input.attachments, step.at, { replace: true });
  }
  if (action.type === "remove") step.tx.write(blobUnref(ATTACHMENT_OWNER.queueEntry, entry.id));
  step.setQueueEntry(next);
  if (action.type === "move") reorder(step, next, action.toIndex);
  dispatchQueue(step, io);
  if (action.type === "remove" && step.view.queue.length === 0 && !step.view.activeTurn) {
    step.tx.afterCommit(() => io.ports.features.delegation.queueCleared?.(entry.threadId));
  }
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
