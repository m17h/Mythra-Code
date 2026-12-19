// Parent wakes: delivering child results to the parent (subagents.md §4, lifecycle.md §8).
// One open wake (`planned`/`dispatched`) per parent thread at a time.
import type { ChildTaskId } from "@mythra/protocol";
import { type CommonEffect, ok, reject, type Step } from "./types.ts";

export type WakeStatus =
  "planned" | "dispatched" | "accepted" | "deliveryUnknown" | "superseded" | "held";

export type WakeRoute = "steer" | "queueHead" | "newTurn" | "resumeThenNewTurn" | "supersede";

export interface WakeState {
  readonly status: WakeStatus;
  readonly generation: number;
  readonly taskIds: readonly ChildTaskId[];
  readonly via?: "steer" | "newRun";
}

export interface PendingTask {
  readonly id: ChildTaskId;
  readonly wakePolicy: "always" | "whenIdle";
}

export interface ParentFacts {
  readonly archived: boolean;
  readonly running: boolean;
  readonly sessionAlive: boolean;
  /** The adapter's `capabilities.steer.midTurnSafe`. */
  readonly midTurnSafe: boolean;
}

/** §4.1 step 3: which pending tasks a new wake claims; null when no wake is planned now. */
export function planWake(
  pending: readonly PendingTask[],
  openWakeExists: boolean,
  parentRunning: boolean,
): readonly ChildTaskId[] | null {
  if (openWakeExists) return null; // the next generation picks them up
  // `whenIdle` (a blocking wait is active) must not race the tool result with a steer.
  const ids = pending.filter((t) => t.wakePolicy === "always" || !parentRunning).map((t) => t.id);
  return ids.length > 0 ? ids : null;
}

/** §4.3: how the wake reaches the parent. Reads capabilities, never provider names. */
export function chooseWakeRoute(p: ParentFacts, claimed: readonly PendingTask[]): WakeRoute {
  if (p.archived) return "supersede";
  if (p.running) {
    const allAlways = claimed.every((t) => t.wakePolicy === "always");
    return allAlways && p.midTurnSafe ? "steer" : "queueHead";
  }
  return p.sessionAlive ? "newTurn" : "resumeThenNewTurn";
}

export type WakeEvent =
  | { readonly type: "dispatch"; readonly route: Exclude<WakeRoute, "supersede"> }
  /** Codex `turnMismatch` on a steer: fall back to the head of the queue. */
  | { readonly type: "steerRejected" }
  /** Steer acknowledgement or the run's start reply. */
  | { readonly type: "accepted" }
  | { readonly type: "deliveryUnknown" }
  /** Resume failed, context changed or spending paused (F14). */
  | { readonly type: "hold" }
  /** §4.2: the parent read this task itself. */
  | { readonly type: "acknowledged"; readonly taskId: ChildTaskId }
  | { readonly type: "parentArchived" }
  /** Desk "Deliver". */
  | { readonly type: "deliver"; readonly route: Exclude<WakeRoute, "supersede"> }
  /** Desk "Dismiss". */
  | { readonly type: "dismiss" }
  | { readonly type: "engineRecovered" };

export type WakeEffect =
  | CommonEffect
  | { readonly type: "deliverWake"; readonly route: Exclude<WakeRoute, "supersede"> }
  | { readonly type: "markTasksDelivered"; readonly taskIds: readonly ChildTaskId[] }
  | { readonly type: "disposeTasks"; readonly taskIds: readonly ChildTaskId[] }
  /** Re-run the planner for pending siblings (generation n+1). */
  | { readonly type: "replan" };

type WakeStep = Step<WakeState, WakeEffect>;
const M = "wake";

export function reduceWake(s: WakeState, e: WakeEvent): WakeStep {
  const bad = (): WakeStep => reject(M, s.status, e.type);
  switch (e.type) {
    case "dispatch":
      if (s.status !== "planned") return bad();
      return ok({ ...s, status: "dispatched", via: e.route === "steer" ? "steer" : "newRun" }, [
        { type: "deliverWake", route: e.route },
      ]);
    case "steerRejected":
      if (s.status !== "dispatched" || s.via !== "steer") return bad();
      return ok({ ...s, via: "newRun" }, [{ type: "deliverWake", route: "queueHead" }]);
    case "accepted":
      if (s.status !== "dispatched") return bad();
      return ok({ ...s, status: "accepted" }, [
        { type: "markTasksDelivered", taskIds: s.taskIds },
        { type: "replan" },
      ]);
    case "deliveryUnknown":
      return s.status === "dispatched" ? ok({ ...s, status: "deliveryUnknown" }) : bad();
    case "hold":
      if (s.status !== "planned" && s.status !== "dispatched") return bad();
      return ok({ ...s, status: "held" }, [{ type: "addDeskEntry", kind: "heldChildResults" }]);
    case "acknowledged": {
      if (s.status !== "planned") return ok(s); // already on its way; the duplicate is harmless
      const taskIds = s.taskIds.filter((t) => t !== e.taskId);
      if (taskIds.length > 0) return ok({ ...s, taskIds });
      return ok({ ...s, taskIds, status: "superseded" }, [{ type: "replan" }]);
    }
    case "parentArchived":
      if (s.status !== "planned" && s.status !== "held") return bad();
      return ok({ ...s, status: "superseded" }, [{ type: "disposeTasks", taskIds: s.taskIds }]);
    case "deliver":
      if (s.status !== "held") return bad();
      return ok({ ...s, status: "dispatched", via: e.route === "steer" ? "steer" : "newRun" }, [
        { type: "removeDeskEntry", kind: "heldChildResults" },
        { type: "deliverWake", route: e.route },
      ]);
    case "dismiss":
      if (s.status !== "held") return bad();
      return ok({ ...s, status: "superseded" }, [
        { type: "removeDeskEntry", kind: "heldChildResults" },
        { type: "disposeTasks", taskIds: s.taskIds },
      ]);
    case "engineRecovered":
      // §4.6 / I-C5: nothing is dispatched by itself; an in-flight wake is never replayed.
      if (s.status === "planned") {
        return ok({ ...s, status: "held" }, [{ type: "addDeskEntry", kind: "heldChildResults" }]);
      }
      if (s.status === "dispatched") return ok({ ...s, status: "deliveryUnknown" });
      return ok(s);
  }
}

export const isOpenWake = (s: WakeStatus): boolean => s === "planned" || s === "dispatched";
