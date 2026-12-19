// Builders shared by the turn table tests (not engine code).
import { makeId } from "@mythra/protocol";
import type { TurnEvent, TurnState } from "./turn.ts";
export const id = makeId("TurnId", "t1");
export const threadId = makeId("ThreadId", "th1");

export const turn = (o: Partial<TurnState> = {}): TurnState => ({
  id,
  threadId,
  origin: "user",
  status: "queued",
  delivery: "notSent",
  stopRequested: false,
  runtime: { generation: 1, sessionId: "s1" },
  inputDigest: "d1",
  isChild: false,
  gitCheckout: true,
  ...o,
});
export const starting = (o: Partial<TurnState> = {}) => turn({ status: "starting", ...o });
export const inFlight = (o: Partial<TurnState> = {}) => starting({ delivery: "inFlight", ...o });
export const running = (o: Partial<TurnState> = {}) =>
  turn({
    status: "running",
    delivery: "accepted",
    runtime: { generation: 1, sessionId: "s1", providerTurnId: "p1" },
    ...o,
  });
export const stopping = (o: Partial<TurnState> = {}) =>
  running({ status: "stopping", stopRequested: true, stopBy: "user", ...o });
export const unresolved = (o: Partial<TurnState> = {}) =>
  turn({
    status: "unresolved",
    delivery: "unknown",
    runtime: { generation: 1, sessionId: "s1", providerTurnId: "p1" },
    ...o,
  });

// §2.1 for a Git checkout, in order.
export const END_ACCEPTED = [
  "settleOpenItems",
  "expireOpenRequests",
  "captureEndSnapshot",
  "leaveWriterGroup",
  "buildReceipt",
  "triggerPostRunChecks",
  "clearActiveTurn",
  "dispatchNextQueueEntry",
];
export const END_NOT_SENT = [
  "settleOpenItems",
  "expireOpenRequests",
  "captureEndSnapshot",
  "leaveWriterGroup",
  "clearActiveTurn",
  "dispatchNextQueueEntry",
];
export const END_QUEUED = [
  "settleOpenItems",
  "expireOpenRequests",
  "leaveWriterGroup",
  "clearActiveTurn",
  "dispatchNextQueueEntry",
];
export const END_UNKNOWN_NO_RECEIPT = [
  "settleOpenItems",
  "expireOpenRequests",
  "captureEndSnapshot",
  "leaveWriterGroup",
  "triggerPostRunChecks",
  "clearActiveTurn",
];

/** Terminal effects with `extra` before the final queue hand-over. */
export const plus = (base: string[], ...extra: string[]) => [
  ...base.slice(0, -1),
  ...extra,
  "dispatchNextQueueEntry",
];

export const ended = (
  status: "completed" | "failed" | "interrupted",
  errorKind?: "usageLimit",
): TurnEvent =>
  errorKind
    ? { type: "ended", generation: 1, status, errorKind }
    : { type: "ended", generation: 1, status };
export const started: TurnEvent = { type: "started", generation: 1, providerTurnId: "p1" };
export const evidence = { generation: 1, sessionId: "s1", providerTurnId: "p1" };

export interface Row {
  row: string;
  from: TurnState;
  event: TurnEvent;
  to: Partial<TurnState>;
  effects: string[];
}
