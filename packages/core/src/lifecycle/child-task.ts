// Child (delegated) tasks (lifecycle.md §8; subagents.md §3.4–§5 is authoritative). Rows C1…C9.
import type { Billing, ChildTask, TurnStatus } from "@mythra/protocol";
import { type CommonEffect, ok, reject, type Step } from "./types.ts";

export type ChildStatus = ChildTask["status"];
export type ChildDelivery = ChildTask["delivery"];
export type ChildStopCause = NonNullable<ChildTask["stopCause"]>;
/** The child thread's turn outcome, as §2 reports it. */
export type ChildTurnOutcome = "completed" | "failed" | "interrupted" | "cancelled" | "abandoned";

export interface ChildTaskState {
  readonly status: ChildStatus;
  readonly delivery: ChildDelivery;
  readonly launchApproval: ChildTask["launchApproval"];
  readonly paid: boolean;
  readonly stopCause?: ChildStopCause;
  /** A cancel or Stop is latched until the child's turn is terminal (C8). */
  readonly stopPending?: ChildStopCause;
  /** Open requests on the child (C4/C5). */
  readonly openRequests: number;
  /** The turn's outcome, kept while the subtree settles (C6 → C7). */
  readonly turnOutcome?: ChildTurnOutcome;
}

export const CHILD_TERMINAL: readonly ChildStatus[] = [
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "launchDenied",
];
export const isChildTerminal = (s: ChildStatus): boolean => CHILD_TERMINAL.includes(s);

export interface LaunchInput {
  readonly parentTurnStatus: TurnStatus;
  readonly depthOk: boolean;
  readonly fanoutOk: boolean;
  readonly runLaunchesOk: boolean;
  readonly billing: Billing;
  readonly billingAmbiguous: boolean;
  readonly budgetReached: boolean;
  readonly paidLaunchPolicy: "confirm" | "notify";
}

export type ChildTaskEvent =
  | { readonly type: "launchDecision"; readonly approved: boolean }
  | { readonly type: "turnStarting" }
  | { readonly type: "turnStarted" }
  /** F9/F11: worktree creation or the child's provider failed before the run started. */
  | { readonly type: "launchFailed" }
  | { readonly type: "requestOpened"; readonly kind: "approval" | "question" }
  | { readonly type: "requestSettled" }
  | {
      readonly type: "turnEnded";
      readonly outcome: ChildTurnOutcome;
      readonly descendantsActive: boolean;
    }
  | { readonly type: "subtreeSettled" }
  /** C8. `ceilingOk` is checked on every node first; only agent paths (`toolCancel`) enforce it. */
  | {
      readonly type: "cancel";
      readonly cause: "toolCancel" | "userStop" | "cascade";
      readonly ceilingOk: boolean;
    }
  /** §4.2: the parent read the terminal result itself. */
  | { readonly type: "acknowledge" }
  | { readonly type: "wakeClaimed" }
  | { readonly type: "wakeAccepted" }
  /** Desk "Dismiss", or the parent was archived/deleted (F24). */
  | { readonly type: "dispose" }
  /** C9. `turnEnded` = recovery ended the child's turn (§10.4). */
  | { readonly type: "engineRecovered"; readonly turnEnded: boolean };

export type ChildTaskEffect =
  | CommonEffect
  | { readonly type: "openChildLaunchRequest" }
  | { readonly type: "expireChildLaunchRequest" }
  | { readonly type: "showNoticeCard" }
  | { readonly type: "startChildRun" }
  /** C4: the request goes to the parent agent (decisions/0006), never to the Desk. */
  | { readonly type: "routeToParent"; readonly kind: "approval" | "question" }
  | { readonly type: "stopChildTurn"; readonly cause: ChildStopCause }
  | { readonly type: "cascadeStop"; readonly cause: "cascade" }
  | { readonly type: "recordResult" }
  /** Run the wake planner for the parent (subagents.md §4.1). `held` after a restart (I-C5). */
  | { readonly type: "planWake"; readonly held: boolean };

type ChildStep = Step<ChildTaskState, ChildTaskEffect>;
const M = "childTask";

/** C1. Refusals create no task row (subagents.md §8 F2–F5). */
export function launchChildTask(i: LaunchInput): ChildStep {
  const refuse = (code: Parameters<typeof reject>[3]): ChildStep => reject(M, "—", "launch", code);
  if (i.parentTurnStatus !== "running") return refuse("parent_not_active");
  if (!i.depthOk) return refuse("depth_limit");
  if (!i.fanoutOk) return refuse("fanout_limit");
  if (!i.runLaunchesOk) return refuse("run_launch_limit");
  if (i.billingAmbiguous) return refuse("billing_ambiguous"); // I-C3
  const paid = i.billing === "apiKey" || i.billing === "unknown";
  if (paid && i.budgetReached) return refuse("spending_limit");
  const base = { delivery: "none", paid, openRequests: 0 } as const;
  if (paid && i.paidLaunchPolicy === "confirm") {
    return ok({ ...base, status: "awaitingLaunchApproval", launchApproval: "pending" }, [
      { type: "openChildLaunchRequest" },
    ]);
  }
  return ok({ ...base, status: "queued", launchApproval: "notRequired" }, [
    { type: "showNoticeCard" },
    { type: "startChildRun" },
  ]);
}

export function reduceChildTask(s: ChildTaskState, e: ChildTaskEvent): ChildStep {
  const bad = (code?: "outside_ceiling"): ChildStep => reject(M, s.status, e.type, code);
  const terminal = isChildTerminal(s.status);

  switch (e.type) {
    case "launchDecision": // C2
      if (s.status !== "awaitingLaunchApproval") return bad();
      if (e.approved) {
        return ok({ ...s, status: "queued", launchApproval: "approved" }, [
          { type: "startChildRun" },
        ]);
      }
      return settle({ ...s, launchApproval: "denied" }, "launchDenied", undefined);

    case "turnStarting": // C3
      return s.status === "queued" ? ok({ ...s, status: "starting" }) : bad();
    case "turnStarted":
      return s.status === "starting" ? ok({ ...s, status: "running" }) : bad();

    case "launchFailed":
      if (s.status !== "queued" && s.status !== "starting") return bad();
      return settle(s, "failed", "launchFailed");

    case "requestOpened":
      // C4: blocked until the parent agent (or the engine, failing closed) answers.
      if (s.status !== "running" && s.status !== "blocked") return bad();
      return ok({ ...s, status: "blocked", openRequests: s.openRequests + 1 }, [
        { type: "routeToParent", kind: e.kind },
      ]);
    case "requestSettled": {
      // C5
      if (s.status !== "blocked") return bad();
      const n = s.openRequests - 1;
      return ok({ ...s, openRequests: n, status: n > 0 ? "blocked" : "running" });
    }

    case "turnEnded": {
      // C6 / C7, and F12: completion straight from `starting`.
      if (!["starting", "running", "blocked"].includes(s.status)) return bad();
      const next: ChildTaskState = { ...s, openRequests: 0, turnOutcome: e.outcome };
      if (e.descendantsActive) return ok({ ...next, status: "waitingChildren" });
      return finish(next);
    }
    case "subtreeSettled":
      return s.status === "waitingChildren" ? finish(s) : bad(); // C7

    case "cancel": {
      if (terminal) return ok(s); // F18: report the terminal status, stop nothing.
      if (e.cause === "toolCancel" && !e.ceilingOk) return bad("outside_ceiling");
      // A tool cancel and a cascade wake nobody (§5.3); a Stop pressed on the child does.
      const delivery: ChildDelivery = e.cause === "userStop" ? s.delivery : "disposed";
      const latched: ChildTaskState = { ...s, delivery, stopPending: e.cause };
      if (s.status === "awaitingLaunchApproval") {
        return settle({ ...latched, launchApproval: "denied" }, "launchDenied", e.cause, [
          { type: "expireChildLaunchRequest" },
        ]);
      }
      const stop: ChildTaskEffect[] = [
        { type: "stopChildTurn", cause: e.cause },
        { type: "cascadeStop", cause: "cascade" },
      ];
      if (s.status === "queued") return settle(latched, stopStatus(e.cause), e.cause, stop);
      if (s.status === "waitingChildren")
        return ok(latched, [{ type: "cascadeStop", cause: "cascade" }]);
      return ok(latched, stop);
    }

    case "acknowledge":
      // Only a terminal result can be read; a status read of a live task acknowledges nothing.
      if (terminal && (s.delivery === "pending" || s.delivery === "claimed")) {
        return ok({ ...s, delivery: "acknowledged" });
      }
      return ok(s);
    case "wakeClaimed":
      return s.delivery === "pending" ? ok({ ...s, delivery: "claimed" }) : bad();
    case "wakeAccepted":
      return s.delivery === "claimed" ? ok({ ...s, delivery: "delivered" }) : bad();
    case "dispose":
      if (s.delivery === "delivered" || s.delivery === "acknowledged") return ok(s);
      return ok({ ...s, delivery: "disposed" });

    case "engineRecovered":
      // C9 / I-C5: ended ones are interrupted; their wake is planned held, never dispatched. One
      // whose turn is queued again, because nothing had been sent, is queued with it.
      if (!["queued", "starting", "running", "blocked"].includes(s.status)) return ok(s);
      if (e.turnEnded) {
        return settle({ ...s, openRequests: 0 }, "interrupted", "engineRestart", [], true);
      }
      return s.status === "starting" ? ok({ ...s, status: "queued" }) : ok(s);
  }
}

function stopStatus(cause: ChildStopCause): ChildStatus {
  return cause === "toolCancel" ? "cancelled" : "interrupted";
}

/** C7: the subtree has settled; the status follows the turn, or a latched stop. */
function finish(s: ChildTaskState): ChildStep {
  const o = s.turnOutcome ?? "failed";
  if (s.stopPending !== undefined && o !== "completed") {
    return settle(s, stopStatus(s.stopPending), s.stopPending);
  }
  const status: ChildStatus =
    o === "abandoned" ? "interrupted" : o === "cancelled" ? "cancelled" : o;
  return settle(s, status, s.stopPending);
}

/** Terminal: record the result, then plan a wake unless the result was read or disposed (§4.1). */
function settle(
  s: ChildTaskState,
  status: ChildStatus,
  cause: ChildStopCause | undefined,
  extra: readonly ChildTaskEffect[] = [],
  held = false,
): ChildStep {
  const { stopPending: _, turnOutcome: __, ...rest } = s;
  const quiet = s.delivery === "acknowledged" || s.delivery === "disposed";
  const next: ChildTaskState = {
    ...rest,
    status,
    openRequests: 0,
    delivery: quiet ? s.delivery : "pending",
    ...(cause === undefined ? {} : { stopCause: cause }),
  };
  const fx: ChildTaskEffect[] = [...extra, { type: "recordResult" }];
  if (!quiet) fx.push({ type: "planWake", held });
  return ok(next, fx);
}
