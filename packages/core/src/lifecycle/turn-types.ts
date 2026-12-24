// State, events and effects of the turn machine (lifecycle.md §2).
import type { Billing, Delivery, ThreadId, Turn, TurnId, TurnStatus } from "@mythra/protocol";
import type { CommonEffect } from "./types.ts";

export type TurnEndReason = NonNullable<Turn["endReason"]>;
type TurnErrorKind = NonNullable<Turn["error"]>["kind"];
type TurnOrigin = Turn["origin"];
type StopSource = "user" | "parent";
export type ProviderOutcome = "completed" | "failed" | "interrupted";

const TERMINAL_TURN_STATUSES = [
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "abandoned",
] as const satisfies readonly TurnStatus[];

export function isTerminalTurn(s: TurnStatus): boolean {
  return (TERMINAL_TURN_STATUSES as readonly TurnStatus[]).includes(s);
}

/** The subset of a `Turn` row the machine reads and writes, plus two engine-side facts. */
export interface TurnState {
  readonly id: TurnId;
  readonly threadId: ThreadId;
  readonly origin: TurnOrigin;
  readonly status: TurnStatus;
  readonly delivery: Delivery;
  readonly stopRequested: boolean;
  /** Who pressed Stop; picks `userStop` or `parentStop` at T19. */
  readonly stopBy?: StopSource;
  readonly waitingFor?: "lease" | "provider" | "dispatchGate" | "agentSlot";
  readonly endReason?: TurnEndReason;
  readonly errorKind?: TurnErrorKind;
  readonly runtime: {
    readonly generation: number;
    readonly sessionId?: string;
    readonly providerTurnId?: string;
  };
  /** The thread is a delegated child (§2.1 step 4). */
  readonly isChild: boolean;
  /** The checkout is Git (§2.1 step 6). */
  readonly gitCheckout: boolean;
}

export type TurnEvent =
  /** T2/T3: the engine reports which resources are ready. */
  | {
      readonly type: "resources";
      /** False: a sub-agent's run that has to wait for others to end (slots.ts). */
      readonly agentSlot?: boolean;
      readonly leaseHeld: boolean;
      readonly providerReady: boolean;
      readonly dispatchGateOpen: boolean;
    }
  | { readonly type: "stop"; readonly by: StopSource }
  | { readonly type: "threadArchived" }
  | { readonly type: "billingRefused"; readonly kind: "billingRefused" | "auth" }
  /** T6: internal, persisted before any byte is written. */
  | { readonly type: "writeBegin" }
  /** T9/T10: start ack or `turn.started`. */
  | {
      readonly type: "started";
      readonly generation: number;
      readonly sessionId?: string;
      readonly providerTurnId: string;
    }
  /** Any other provider event carrying this turn's id: proves acceptance (§3). */
  | { readonly type: "providerActivity"; readonly generation: number }
  | {
      readonly type: "ended";
      readonly generation: number;
      readonly status: ProviderOutcome;
      readonly errorKind?: TurnErrorKind;
    }
  /** T12: the start RPC returned a definite error. */
  | {
      readonly type: "startRejected";
      readonly generation: number;
      readonly errorKind: TurnErrorKind;
      /** True only when the quirk registry says this error proves non-acceptance. */
      readonly provesNotAccepted: boolean;
    }
  | { readonly type: "transportBroken"; readonly generation: number }
  | { readonly type: "processExited"; readonly generation: number }
  | { readonly type: "timer"; readonly name: "T_startAck" | "T_stopGrace" }
  | { readonly type: "resolve"; readonly choice: "retry" | "markDelivered" | "discard" }
  /** T28 / §10.4: crash recovery. `providerAlive` = the recorded provider process is verified alive. */
  | { readonly type: "engineRecovered"; readonly providerAlive: boolean };

export type TurnEffect =
  | CommonEffect
  | { readonly type: "setActiveTurn" }
  | { readonly type: "acquireResources" }
  | { readonly type: "captureStartSnapshot" }
  | { readonly type: "openProviderSession" }
  | { readonly type: "checkBilling" }
  | { readonly type: "sendToProvider" }
  | { readonly type: "sendInterrupt"; readonly providerTurnId: string }
  | { readonly type: "cascadeStop" }
  | { readonly type: "killProviderJob" }
  | { readonly type: "bumpGeneration" }
  | { readonly type: "setThreadHold"; readonly reason: "deliveryUnknown" | "engineRestart" }
  | { readonly type: "clearThreadHold" }
  | { readonly type: "quarantineCheckout" }
  | { readonly type: "createRetryTurn"; readonly retryOf: TurnId }
  // §2.1 terminal effects, in order.
  | { readonly type: "settleOpenItems" }
  | { readonly type: "expireOpenRequests" }
  | { readonly type: "captureEndSnapshot" }
  | { readonly type: "advanceChildTask"; readonly outcome: TurnStatus }
  | { readonly type: "leaveWriterGroup" }
  | { readonly type: "buildReceipt" }
  | { readonly type: "triggerPostRunChecks" }
  | { readonly type: "clearActiveTurn" }
  | { readonly type: "dispatchNextQueueEntry" };

/** Facts T1's guard reads. */
export interface TurnCreateInput {
  readonly id: TurnId;
  readonly threadId: ThreadId;
  readonly origin: TurnOrigin;
  readonly generation: number;
  readonly isChild: boolean;
  readonly gitCheckout: boolean;
  readonly thread: {
    readonly open: boolean;
    readonly hasActiveTurn: boolean;
    readonly hasHold: boolean;
    readonly queueLength: number;
  };
  readonly billing: Billing;
  readonly paidGateOpen: boolean;
}
