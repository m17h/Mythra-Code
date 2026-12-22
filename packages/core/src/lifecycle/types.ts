// Shared shapes for the lifecycle reducers (lifecycle.md §1). Every reducer is pure:
// `reduce(state, event) → Step`. No I/O, no timers, no clock; time arrives inside events.
import type { ErrorCode } from "@mythra/protocol";
import type { McpErrorCode } from "@mythra/protocol/mcp";

/** Named timers and their default durations (lifecycle.md §1). Settings may raise, never lower, them. */
export const TIMERS = {
  T_startAck: 120_000,
  T_stopGrace: 10_000,
  T_runStopGrace: 5_000,
  T_checkTimeout: 600_000,
  T_review: 1_800_000,
  T_treeDebounce: 300,
  T_treeMaxWait: 2_000,
  T_idle: 600_000,
  T_quarantinePoll: 5_000,
  T_ticket: 60_000,
} as const;
export type TimerName = keyof typeof TIMERS;

/** Why a reducer refused an event. Never thrown; the caller maps it to a protocol error. */
export type RejectionCode =
  /** No row of the machine's table matches (state, event). */
  | "illegalTransition"
  /** A row matches the event but its guard fails. */
  | "guardFailed"
  | ErrorCode
  /** Delegation refusals (subagents.md §8); they create no task row. */
  | McpErrorCode;

export interface Rejection {
  readonly machine: string;
  readonly code: RejectionCode;
  readonly from: string;
  readonly event: string;
  readonly detail?: string;
}

export type Step<S, F> =
  | { readonly ok: true; readonly state: S; readonly effects: readonly F[] }
  | { readonly ok: false; readonly rejection: Rejection };

export function ok<S, F>(state: S, effects: readonly F[] = []): Step<S, F> {
  return { ok: true, state, effects };
}

export function reject<S, F>(
  machine: string,
  from: string,
  event: string,
  code: RejectionCode = "illegalTransition",
  detail?: string,
): Step<S, F> {
  const rejection: Rejection =
    detail === undefined ? { machine, code, from, event } : { machine, code, from, event, detail };
  return { ok: false, rejection };
}

/** Effects several machines share. Each machine's effect union adds its own. */
export type CommonEffect =
  | { readonly type: "armTimer"; readonly timer: TimerName; readonly ms: number }
  | { readonly type: "recordDiagnostic"; readonly reason: string }
  | { readonly type: "addDeskEntry"; readonly kind: string }
  | { readonly type: "removeDeskEntry"; readonly kind: string };

export function armTimer(timer: TimerName): CommonEffect {
  return { type: "armTimer", timer, ms: TIMERS[timer] };
}
