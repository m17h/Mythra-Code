// The turn machine (lifecycle.md §2): queued → starting → running → stopping → terminal, plus
// unresolved → abandoned. Row numbers (T1…T31) match the spec's table.
import type { TurnStatus } from "@mythra/protocol";
import { type DeliveryEvent, reduceDelivery } from "./delivery.ts";
import {
  isTerminalTurn,
  type ProviderOutcome,
  type ReconcileEvidence,
  type TurnCreateInput,
  type TurnEffect,
  type TurnEndReason,
  type TurnEvent,
  type TurnState,
} from "./turn-types.ts";
import { armTimer, ok, reject, type Step } from "./types.ts";

export * from "./turn-types.ts";

type TurnStep = Step<TurnState, TurnEffect>;
const M = "turn";

/** T1: a new turn, or a typed rejection when the guard fails. */
export function createTurn(input: TurnCreateInput): TurnStep {
  const t = input.thread;
  // The queue (Q4) and a retry (T25) may create a turn while entries wait; see NOTES.md.
  const bypassQueue = input.origin === "queue" || input.origin === "retry";
  const why = !t.open
    ? "thread is not open"
    : t.hasActiveTurn
      ? "thread has an active turn"
      : t.hasHold
        ? "thread has a dispatch hold"
        : t.queueLength > 0 && !bypassQueue
          ? "queue is not empty"
          : input.billing === "apiKey" && !input.paidGateOpen
            ? "paid gate is closed"
            : null;
  if (why !== null) return reject(M, "—", "create", "guardFailed", why);
  const state: TurnState = {
    id: input.id,
    threadId: input.threadId,
    origin: input.origin,
    status: "queued",
    delivery: "notSent",
    stopRequested: false,
    runtime: { generation: input.generation },
    inputDigest: input.inputDigest,
    isChild: input.isChild,
    gitCheckout: input.gitCheckout,
  };
  return ok(state, [{ type: "setActiveTurn" }, { type: "acquireResources" }]);
}

export function reduceTurn(s: TurnState, e: TurnEvent): TurnStep {
  const bad = (code?: "guardFailed", detail?: string): TurnStep =>
    reject(M, s.status, e.type, code, detail);

  // Events from an older runtime generation are a diagnostic, nothing more (§1).
  if ("generation" in e && e.generation !== s.runtime.generation) {
    return ok(s, [{ type: "recordDiagnostic", reason: `staleGeneration:${e.type}` }]);
  }
  // I-T7: a late start reply (or other provider chatter) after the end is ignored.
  if (isTerminalTurn(s.status)) {
    if (e.type === "started" || e.type === "providerActivity" || e.type === "timer") return ok(s);
    return bad();
  }

  switch (e.type) {
    case "resources": {
      if (s.status !== "queued") return bad();
      const waitingFor = !e.leaseHeld
        ? "lease"
        : !e.providerReady
          ? "provider"
          : !e.dispatchGateOpen
            ? "dispatchGate"
            : null;
      if (waitingFor !== null) return ok({ ...s, waitingFor }); // T3
      const { waitingFor: _, ...rest } = s;
      return ok({ ...rest, status: "starting" }, [
        { type: "captureStartSnapshot" },
        { type: "openProviderSession" },
        { type: "checkBilling" },
      ]); // T2
    }

    case "stop":
      if (s.status === "queued") return dropQueued(s); // T4
      if (s.status === "starting") {
        if (s.delivery === "notSent") return end(s, "cancelled", {}); // T7
        if (s.delivery === "inFlight" && !s.stopRequested) {
          return ok({ ...s, stopRequested: true, stopBy: e.by }); // T8 (latched)
        }
        return ok(s); // already latched
      }
      if (s.status === "running") {
        return ok({ ...s, status: "stopping", stopRequested: true, stopBy: e.by }, [
          ...interrupt(s),
          armTimer("T_stopGrace"),
          { type: "cascadeStop" },
        ]); // T14
      }
      if (s.status === "stopping") return ok(s); // T22
      return bad();

    case "threadArchived":
      return s.status === "queued" ? dropQueued(s) : bad(); // T4

    case "billingRefused": // T5
      if (s.status !== "starting" || s.delivery !== "notSent") return bad();
      return end(s, "failed", { errorKind: e.kind });

    case "writeBegin": // T6
      if (s.status !== "starting") return bad();
      return withDelivery(s, { type: "writeBegin" }, (d) =>
        ok({ ...s, delivery: d }, [{ type: "sendToProvider" }, armTimer("T_startAck")]),
      );

    case "started":
    case "providerActivity": {
      const runtime =
        e.type === "started"
          ? {
              ...s.runtime,
              providerTurnId: e.providerTurnId,
              ...(e.sessionId === undefined ? {} : { sessionId: e.sessionId }),
            }
          : s.runtime;
      if (s.status === "running" || s.status === "stopping") {
        // T9b: other activity came before the start reply, which names the turn a Stop interrupts.
        if (e.type !== "started" || s.runtime.providerTurnId !== undefined) return ok(s);
        const named: TurnState = { ...s, runtime };
        return ok(named, s.status === "stopping" ? interrupt(named) : []);
      }
      const late = s.status === "unresolved"; // T29: the provider was only slow to start
      if (!late && (s.status !== "starting" || s.delivery !== "inFlight")) return bad();
      const next: TurnState = { ...s, delivery: "accepted", runtime };
      const freed: TurnEffect[] = late ? [{ type: "clearThreadHold" }] : [];
      if (!s.stopRequested) return ok({ ...next, status: "running" }, freed); // T9
      return ok({ ...next, status: "stopping" }, [
        ...freed,
        ...interrupt(next),
        armTimer("T_stopGrace"),
      ]); // T10
    }

    case "ended":
      if (s.status === "starting") {
        // T11: completion before the start ack proves receipt.
        if (s.delivery !== "inFlight") return bad();
        return end({ ...s, delivery: "accepted" }, e.status, outcomeFields(s, e.status, e));
      }
      if (s.status === "running") return end(s, e.status, outcomeFields(s, e.status, e)); // T15–T17
      if (s.status === "stopping") return end(s, e.status, outcomeFields(s, e.status, e)); // T19/T20
      if (s.status === "unresolved") {
        // T30: its own live session says how it ended, so the message had arrived.
        const done: TurnState = { ...s, delivery: "accepted" };
        return end(done, e.status, outcomeFields(s, e.status, e), [{ type: "clearThreadHold" }]);
      }
      return bad();

    case "startRejected": // T12
      if (s.status === "unresolved" && e.provesNotAccepted) {
        return end({ ...s, delivery: "notSent" }, "failed", { errorKind: e.errorKind }, [
          { type: "clearThreadHold" },
        ]); // T31
      }
      if (s.status !== "starting" || s.delivery !== "inFlight") return bad();
      if (!e.provesNotAccepted) return toUnresolved(s);
      return end({ ...s, delivery: "notSent" }, "failed", { errorKind: e.errorKind });

    case "transportBroken":
      if (s.status === "starting" && s.delivery === "inFlight") return toUnresolved(s); // T13
      if (s.status === "running" || s.status === "stopping") return processGone(s);
      return bad();

    case "processExited":
      if (s.status === "starting") {
        if (s.delivery === "inFlight") return toUnresolved(s); // T13 (transport break)
        if (s.delivery === "notSent") return end(s, "failed", { errorKind: "crash" }); // see NOTES.md
        return bad();
      }
      if (s.status === "running" || s.status === "stopping") return processGone(s); // T18
      return bad();

    case "timer":
      if (e.name === "T_startAck") {
        return s.status === "starting" && s.delivery === "inFlight" ? toUnresolved(s) : ok(s); // T13
      }
      if (s.status !== "stopping") return ok(s); // stale timer
      return end(s, "interrupted", { endReason: "forcedStop" }, [
        { type: "killProviderJob" },
        { type: "bumpGeneration" },
      ]); // T21

    case "reconciled": // T23
      if (s.status !== "unresolved") return bad();
      if (!matches(s, e.evidence)) return bad("guardFailed", "evidence does not match the turn");
      return end({ ...s, delivery: "accepted" }, e.outcome, { endReason: "reconciled" }, [
        { type: "clearThreadHold" },
      ]);

    case "reconciledAbsent": // T24: the hold stays until the user releases it.
      if (s.status !== "unresolved") return bad();
      if (!sameSession(s, e.evidence)) return bad("guardFailed", "evidence is for another session");
      return end({ ...s, delivery: "notSent" }, "cancelled", {});

    case "resolve":
      if (s.status !== "unresolved") return bad();
      if (e.choice === "retry") {
        return end(s, "abandoned", {}, [...LET_GO, { type: "createRetryTurn", retryOf: s.id }]); // T25
      }
      if (e.choice === "markDelivered") {
        const sent: TurnState = { ...s, delivery: "accepted" };
        return end(sent, "interrupted", { endReason: "resolvedByUser" }, LET_GO); // T26
      }
      return end(s, "abandoned", {}, LET_GO); // T27

    case "engineRecovered":
      return recover(s, e.providerAlive);
  }
}

/** The user settled it: a session that may still start the turn mustn't work on unseen. */
const LET_GO: readonly TurnEffect[] = [
  { type: "killProviderJob" },
  { type: "bumpGeneration" },
  { type: "clearThreadHold" },
];

/** T4: never sent. The hold a restart left was about this turn, so it goes with it. */
function dropQueued(s: TurnState): TurnStep {
  return end(s, "cancelled", {}, [{ type: "clearThreadHold" }]);
}

/** §10.4 rows for turns (T28). */
function recover(s: TurnState, providerAlive: boolean): TurnStep {
  const hold: TurnEffect = { type: "setThreadHold", reason: "engineRestart" };
  switch (s.status) {
    case "queued":
      return ok(s, [hold]);
    case "starting":
      if (s.delivery === "notSent") return ok({ ...s, status: "queued" }, [hold]);
      return toUnresolved(s);
    case "running":
    case "stopping": {
      const extra: TurnEffect[] = [{ type: "addDeskEntry", kind: "engineLost" }];
      if (providerAlive) extra.push({ type: "quarantineCheckout" });
      // Recovery runs before dispatch opens: the queue is not advanced here (I-E5).
      return end(s, "interrupted", { endReason: "engineLost" }, extra, false);
    }
    default:
      return ok(s); // unresolved stays unresolved
  }
}

function toUnresolved(s: TurnState): TurnStep {
  return withDelivery(s, { type: "lost" }, (d) =>
    ok({ ...s, status: "unresolved", delivery: d }, [
      { type: "setThreadHold", reason: "deliveryUnknown" },
      { type: "addDeskEntry", kind: "unresolved" },
    ]),
  );
}

function processGone(s: TurnState): TurnStep {
  if (s.status === "stopping") {
    return end(s, "interrupted", { endReason: "processExited" }, [{ type: "bumpGeneration" }]);
  }
  return end(s, "failed", { endReason: "processExited", errorKind: "crash" }, [
    { type: "bumpGeneration" },
  ]); // T18
}

function interrupt(s: TurnState): TurnEffect[] {
  // I-T6: the interrupt is addressed by providerTurnId, never "whatever is running".
  const id = s.runtime.providerTurnId;
  return id === undefined ? [] : [{ type: "sendInterrupt", providerTurnId: id }];
}

function outcomeFields(
  s: TurnState,
  status: ProviderOutcome,
  e: { readonly errorKind?: TurnState["errorKind"] },
): Pick<TurnState, "endReason" | "errorKind"> {
  if (status === "completed") return { endReason: "completed" };
  if (status === "failed")
    return { endReason: "providerError", errorKind: e.errorKind ?? "unknown" };
  if (s.status === "stopping" || s.stopRequested) {
    return { endReason: s.stopBy === "parent" ? "parentStop" : "userStop" };
  }
  return { endReason: "providerError" };
}

function matches(s: TurnState, ev: ReconcileEvidence): boolean {
  if (!sameSession(s, ev)) return false;
  if (s.runtime.providerTurnId !== undefined) return ev.providerTurnId === s.runtime.providerTurnId;
  return ev.inputDigest === s.inputDigest;
}

function sameSession(s: TurnState, ev: ReconcileEvidence): boolean {
  return ev.generation === s.runtime.generation && ev.sessionId === s.runtime.sessionId;
}

function withDelivery(
  s: TurnState,
  ev: DeliveryEvent,
  then: (d: TurnState["delivery"]) => TurnStep,
) {
  const step = reduceDelivery(s.delivery, ev);
  return step.ok ? then(step.state) : reject<TurnState, TurnEffect>(M, s.status, ev.type);
}

/** Any terminal transition: runs §2.1 fully (I-T5), then `extra`. */
function end(
  s: TurnState,
  to: TurnStatus,
  fields: Pick<TurnState, "endReason" | "errorKind"> | { endReason?: TurnEndReason },
  extra: readonly TurnEffect[] = [],
  advanceQueue = true,
): TurnStep {
  const { waitingFor: _, ...rest } = s;
  const next: TurnState = { ...rest, ...fields, status: to };
  const effects: TurnEffect[] = [{ type: "settleOpenItems" }, { type: "expireOpenRequests" }];
  const started = s.status !== "queued";
  if (started) effects.push({ type: "captureEndSnapshot" });
  if (s.isChild) effects.push({ type: "advanceChildTask", outcome: to });
  effects.push({ type: "leaveWriterGroup" });
  const receiptOutcome = to === "completed" || to === "interrupted" || to === "failed";
  if (receiptOutcome && s.gitCheckout && next.delivery === "accepted") {
    effects.push({ type: "buildReceipt" });
  }
  if (started && s.gitCheckout && next.delivery !== "notSent") {
    effects.push({ type: "triggerPostRunChecks" });
  }
  effects.push({ type: "clearActiveTurn" });
  // A retry goes ahead of queued entries; anything else hands over to the queue (Q3).
  const retry = extra.some((x) => x.type === "createRetryTurn");
  const dispatch: TurnEffect[] = advanceQueue && !retry ? [{ type: "dispatchNextQueueEntry" }] : [];
  return ok(next, [...effects, ...extra, ...dispatch]);
}
