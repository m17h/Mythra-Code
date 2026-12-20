// Queue entries and dispatch (lifecycle.md §4.1–§4.3). Rows Q1…Q12, and "Send now" (Q13–Q17).
import {
  BINDING_KEYS,
  type Binding,
  type QueueEntry,
  type QueueEntryId,
  type ThreadId,
  type TurnId,
  type TurnStatus,
} from "@mythra/protocol";
import { type CommonEffect, ok, reject, type Step } from "./types.ts";

export type QueueHold = NonNullable<QueueEntry["hold"]>;
export type BindingDiff = NonNullable<QueueHold["diff"]>;

export interface QueueEntryState {
  readonly id: QueueEntryId;
  readonly threadId: ThreadId;
  /** Checked against `expectRev`; the store bumps it on commit. */
  readonly rev: number;
  readonly position: number;
  readonly binding: Binding;
  readonly requires: QueueEntry["requires"];
  readonly state: QueueEntry["state"];
  readonly hold?: QueueHold;
  readonly allowOnce?: boolean;
  /** Set while `queue.steer` delivers the entry into this running turn (Q13). */
  readonly steerTurnId?: TurnId;
}

export type QueueEvent =
  | { readonly type: "edit"; readonly expectRev: number }
  | { readonly type: "move"; readonly expectRev: number; readonly position: number }
  /** Q3: the engine offers the head of the queue for dispatch. */
  | {
      readonly type: "dispatch";
      readonly isHead: boolean;
      readonly threadHasActiveTurn: boolean;
      readonly threadHasHold: boolean;
    }
  /** Q4–Q7: the revalidation facts, read in the same transaction as Q3. */
  | {
      readonly type: "revalidated";
      readonly currentBinding: Binding;
      /** Status of `requires.afterTurnId`; null when the entry follows no turn. */
      readonly priorTurnStatus: TurnStatus | null;
      /** The budget that is `reached`, when billing is `apiKey`; else null. */
      readonly reachedBudgetId: string | null;
    }
  | {
      readonly type: "release";
      readonly expectRev: number;
      readonly currentBinding: Binding;
      /** The thread's non-terminal turn, if any: the released entry still waits for it to complete. */
      readonly activeTurnId: TurnId | null;
    }
  | { readonly type: "allowOnce"; readonly expectRev: number }
  | { readonly type: "remove"; readonly expectRev: number }
  /** Q13: "Send now" while a turn runs on a provider that steers: claimed for this turn. */
  | {
      readonly type: "steer";
      readonly expectRev: number;
      readonly turnId: TurnId;
      /** The running turn's binding: the entry joins it only with the context it was queued in. */
      readonly turnBinding: Binding;
    }
  /** Q14–Q16: how the steer went. `unknown`: written, never confirmed or refused. */
  | { readonly type: "steerOutcome"; readonly outcome: "accepted" | "refused" | "unknown" }
  /** Q17: "Send now" on an idle thread: dispatched now, past the head, revalidated as at Q4. */
  | {
      readonly type: "sendNow";
      readonly expectRev: number;
      readonly threadHasActiveTurn: boolean;
      readonly threadHasHold: boolean;
    }
  | {
      readonly type: "engineRecovered";
      readonly cleanShutdown: boolean;
      readonly threadHadNonTerminalTurn: boolean;
    };

export type QueueEffect =
  | CommonEffect
  | { readonly type: "revalidate" }
  | { readonly type: "createTurn"; readonly origin: "queue"; readonly queueEntryId: QueueEntryId }
  | { readonly type: "steer"; readonly turnId: TurnId }
  /** The steer was taken: the user's message joins the running turn. */
  | { readonly type: "addUserItem"; readonly turnId: TurnId };

type QueueStep = Step<QueueEntryState, QueueEffect>;
const M = "queueEntry";

export interface EnqueueInput {
  readonly id: QueueEntryId;
  readonly threadId: ThreadId;
  readonly position: number;
  readonly binding: Binding;
  readonly afterTurnId: TurnId | null;
  readonly thread: {
    readonly hasActiveTurn: boolean;
    readonly hasHold: boolean;
    readonly queueLength: number;
  };
  readonly reachedBudgetId: string | null;
}

/** Q1 / Q1b. An idle thread with an open gate gets no entry: the send goes straight to T1. */
export function enqueue(input: EnqueueInput): QueueStep {
  const t = input.thread;
  const base: QueueEntryState = {
    id: input.id,
    threadId: input.threadId,
    rev: 0,
    position: input.position,
    binding: input.binding,
    requires: { afterTurnId: input.afterTurnId, status: "completed" },
    state: "pending",
  };
  if (t.hasActiveTurn || t.hasHold || t.queueLength > 0) return ok(base); // Q1
  if (input.binding.billing === "apiKey" && input.reachedBudgetId !== null) {
    return ok({ ...base, state: "held", hold: spending(input.reachedBudgetId) }, [
      { type: "addDeskEntry", kind: "spendingLimit" },
    ]); // Q1b
  }
  return reject(M, "—", "enqueue", "guardFailed", "thread is idle; send directly (T1)");
}

export function reduceQueueEntry(s: QueueEntryState, e: QueueEvent): QueueStep {
  const bad = (code?: "guardFailed" | "REVISION_CONFLICT", detail?: string): QueueStep =>
    reject(M, s.state, e.type, code, detail);
  if ("expectRev" in e && e.expectRev !== s.rev && editable(s)) return bad("REVISION_CONFLICT");

  switch (e.type) {
    case "edit":
      return editable(s) ? ok(s) : bad(); // Q2
    case "move":
      return editable(s) ? ok({ ...s, position: e.position }) : bad(); // Q2

    case "dispatch": // Q3
      if (s.state !== "pending") return bad();
      if (!e.isHead || e.threadHasActiveTurn || e.threadHasHold) return bad("guardFailed");
      return ok({ ...s, state: "dispatching" }, [{ type: "revalidate" }]);

    case "revalidated": {
      if (s.state !== "dispatching" || s.steerTurnId !== undefined) return bad();
      const diff = bindingDiff(s.binding, e.currentBinding);
      if (diff !== null) {
        return held(s, { reason: "contextChanged", diff }, "queueHeld"); // Q5
      }
      if (s.requires.afterTurnId !== null && e.priorTurnStatus !== "completed") {
        return held(s, { reason: "priorTurnNotCompleted" }, "queueHeld"); // Q6
      }
      if (s.binding.billing === "apiKey" && e.reachedBudgetId !== null && !s.allowOnce) {
        return held(s, spending(e.reachedBudgetId), "spendingLimit"); // Q7
      }
      const { allowOnce: _, ...rest } = s; // allowOnce is consumed here
      return ok({ ...rest, state: "dispatched" }, [
        { type: "createTurn", origin: "queue", queueEntryId: s.id },
      ]); // Q4
    }

    case "release": {
      // Q8: rebinding is the only way past a context change (I-Q1). Releasing also accepts how the
      // turns that already ended came out, so the entry follows only a turn still active: after an
      // interrupted or failed turn, Q6 would otherwise hold it again on every release.
      if (s.state !== "held") return bad();
      const { hold: _, ...rest } = s;
      return ok({
        ...rest,
        state: "pending",
        binding: e.currentBinding,
        requires: { afterTurnId: e.activeTurnId, status: "completed" },
      });
    }

    case "allowOnce": {
      // Q9
      if (s.state !== "held" || s.hold?.reason !== "spendingLimit") return bad();
      const { hold: _, ...rest } = s;
      return ok({ ...rest, state: "pending", allowOnce: true });
    }

    case "remove": // Q10
      return editable(s) ? ok({ ...s, state: "removed" }) : bad();

    case "steer": // Q13: claimed once; nothing else can take, edit or remove it meanwhile
      if (s.state !== "pending") return bad();
      if (bindingDiff(s.binding, e.turnBinding) !== null) {
        return bad("guardFailed", "it was queued with other settings than the running turn's");
      }
      return ok({ ...s, state: "dispatching", steerTurnId: e.turnId }, [
        { type: "steer", turnId: e.turnId },
      ]);

    case "steerOutcome": {
      const turnId = s.steerTurnId;
      if (s.state !== "dispatching" || turnId === undefined) return bad();
      const { steerTurnId: _, ...rest } = s;
      if (e.outcome === "accepted") {
        return ok({ ...rest, state: "dispatched" }, [{ type: "addUserItem", turnId }]); // Q14
      }
      if (e.outcome === "refused") return ok({ ...rest, state: "pending" }); // Q15: still queued
      // Q16: never resent on its own (I-D2); the user releases or removes it.
      return held(rest, { reason: "deliveryUnknown" }, "queueHeld");
    }

    case "sendNow": // Q17: the user's choice accepts how the turns before it ended (as Q8 does)
      if (s.state !== "pending") return bad();
      if (e.threadHasActiveTurn || e.threadHasHold) return bad("guardFailed");
      return ok(
        { ...s, state: "dispatching", requires: { afterTurnId: null, status: "completed" } },
        [{ type: "revalidate" }],
      );

    case "engineRecovered":
      if (s.state === "dispatching" && s.steerTurnId !== undefined) {
        // §10.4: the steer may have been written before the engine died. Q16.
        const { steerTurnId: _, ...rest } = s;
        return ok({ ...rest, state: "held", hold: { reason: "deliveryUnknown" } });
      }
      if (s.state === "dispatching") return ok({ ...s, state: "pending" }); // §10.4: never committed
      if (s.state !== "pending") return ok(s);
      if (!e.cleanShutdown && e.threadHadNonTerminalTurn) {
        return ok({ ...s, state: "held", hold: { reason: "engineRestart" } }); // Q11
      }
      return ok(s); // Q12
  }
}

function editable(s: QueueEntryState): boolean {
  return s.state === "pending" || s.state === "held";
}

function spending(budgetId: string): QueueHold {
  return { reason: "spendingLimit", budgetId };
}

function held(s: QueueEntryState, hold: QueueHold, desk: string): QueueStep {
  return ok({ ...s, state: "held", hold }, [{ type: "addDeskEntry", kind: desk }]);
}

/** Keys whose value differs between the queued and the current binding; null when equal (I-Q1). */
export function bindingDiff(queued: Binding, current: Binding): BindingDiff | null {
  const diff: Record<string, { queued: unknown; current: unknown }> = {};
  for (const k of BINDING_KEYS) {
    const a = queued[k] ?? null;
    const b = current[k] ?? null;
    if (a !== b) diff[k] = { queued: a, current: b };
  }
  return Object.keys(diff).length === 0 ? null : (diff as BindingDiff);
}

/** §4.3: the engine-wide gate. Closed only delays (`waitingFor = dispatchGate`); it never holds. */
export function dispatchGate(f: {
  readonly engine: "ready" | "draining" | "stopping";
  readonly diskFull: boolean;
  readonly providerReady: boolean;
}): { readonly open: true } | { readonly open: false; readonly reason: string } {
  if (f.engine !== "ready") return { open: false, reason: "draining" };
  if (f.diskFull) return { open: false, reason: "diskFull" };
  if (!f.providerReady) return { open: false, reason: "providerNotReady" };
  return { open: true };
}
