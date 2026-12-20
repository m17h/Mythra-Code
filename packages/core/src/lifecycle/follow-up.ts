// Follow-ups (followups.md §4, PLAN M3.19): a record owned by the launching thread that fires once,
// when its condition is met, and is delivered to that thread by a wake. Pure: the conditions and
// the status machine. Time and the watched thread's state arrive as facts.
import type { FollowUpDelivery, FollowUpStatus, FollowUpWhen } from "@mythra/protocol";
import { ok, reject, type Step } from "./types.ts";

// ── conditions ──────────────────────────────────────────────────────────────────────────────

/** The watched thread, read in one consistent state. */
export interface WatchedFacts {
  readonly threadState: "open" | "handedOff" | "archived";
  /** A turn that isn't terminal yet (queued, starting, running, stopping or unresolved). */
  readonly liveTurn: boolean;
  /** Queue entries that will start on their own (`pending`, `dispatching`). */
  readonly queuedWork: boolean;
  /** Its own delegated children still working: the thread isn't finished until they settle. */
  readonly activeChildren: boolean;
  /** The highest seq among its terminal turns, or null. */
  readonly lastEndedSeq: number | null;
}

/**
 * `finished`: the watched thread's run (the one live when the follow-up was made, or the next one
 * if it was idle) has ended, nothing more will start on its own, and its children settled. A thread
 * that was archived or handed off won't run again, so that counts as finished too.
 */
export function finishedMet(afterSeq: number, f: WatchedFacts): boolean {
  if (f.threadState !== "open") return true;
  if (f.liveTurn || f.queuedWork || f.activeChildren) return false;
  return f.lastEndedSeq !== null && f.lastEndedSeq >= afterSeq;
}

/** What the watched thread's checks said when they last settled. */
export type ChecksVerdict = "passed" | "failed" | "noChecks";

/**
 * `checksPassed`: the watched thread is finished as for `finished` (with `endedSince` standing in
 * for the run whose end counts: a run of it ended at or after the follow-up was made), and its
 * checks, settled after that run, all passed. `checks` is null until they settle; `noChecks` (the
 * project can't run any) falls back to `finished`. A failed set leaves it waiting for a later pass.
 * A thread archived or handed off won't run or check again, so that fires it, as for `finished`.
 */
export function checksPassedMet(
  endedSince: boolean,
  f: WatchedFacts,
  checks: ChecksVerdict | null,
): boolean {
  if (f.threadState !== "open") return true;
  if (f.liveTurn || f.queuedWork || f.activeChildren || !endedSince) return false;
  return checks === "passed" || checks === "noChecks";
}

/** `afterDelay`: due once the clock reaches `dueAt` (milliseconds). */
export function dueMet(dueAtMs: number, nowMs: number): boolean {
  return nowMs >= dueAtMs;
}

/** The first turn whose end counts: the live one, else the next one to start. */
export function finishedAfterSeq(liveTurnSeq: number | null, maxTurnSeq: number): number {
  return liveTurnSeq ?? maxTurnSeq + 1;
}

// ── policy ──────────────────────────────────────────────────────────────────────────────────

export interface LaunchPolicyInput {
  readonly agentsMayLaunch: boolean;
  /** Open (waiting or fired) follow-ups the launching thread already owns. */
  readonly openFollowUps: number;
  readonly maxPending: number;
  /** Whether this launch would create a follow-up. */
  readonly withFollowUp: boolean;
  /** The launching thread's own chain (0 when Morgan started it). */
  readonly launcherChain: number;
  readonly maxChain: number;
  readonly launchesThisRun: number;
  readonly maxLaunchesPerRun: number;
}

export type PolicyRefusal =
  "launch_disabled" | "followup_limit" | "depth_limit" | "run_launch_limit";

/** Why a launch is refused, or null. Checked in the handler and the transaction, never the prompt. */
export function launchRefusal(p: LaunchPolicyInput): PolicyRefusal | null {
  if (!p.agentsMayLaunch) return "launch_disabled";
  if (p.launcherChain + 1 > p.maxChain) return "depth_limit";
  if (p.launchesThisRun >= p.maxLaunchesPerRun) return "run_launch_limit";
  if (p.withFollowUp && p.openFollowUps >= p.maxPending) return "followup_limit";
  return null;
}

/**
 * The condition a follow-up gets: the one asked for, else the project's default. `checksPassed`
 * falls back to `finished` (and says so) when the project has no checks Mythra can run.
 */
export function defaultCondition(
  when: FollowUpWhen,
  checksAvailable: boolean,
): { when: FollowUpWhen; fellBack: boolean } {
  if (when === "checksPassed" && !checksAvailable) {
    return { when: "finished", fellBack: true };
  }
  return { when, fellBack: false };
}

// ── status machine ──────────────────────────────────────────────────────────────────────────

export interface FollowUpState {
  readonly status: FollowUpStatus;
  readonly delivery: FollowUpDelivery;
}

/** The state of the wake that claimed this follow-up, when it has one. */
export type ClaimingWake = "planned" | "dispatched" | "held" | "other" | null;

export type FollowUpEvent =
  /** FU2: the condition was met. `late`: found during engine recovery (its wake is held). */
  | { readonly type: "conditionMet"; readonly late: boolean }
  /** FU3: a wake claimed it. */
  | { readonly type: "claimed" }
  /** FU4: the owner accepted the wake (steer acknowledged or run started). */
  | { readonly type: "delivered" }
  /** FU5: Desk Dismiss of a held wake, or the owner thread is gone. */
  | { readonly type: "disposed" }
  /** FU6: the agent or Morgan cancels it. */
  | { readonly type: "cancel"; readonly by: "agent" | "user"; readonly wake: ClaimingWake };

export type FollowUpEffect =
  | { readonly type: "disarmTimer" }
  /** Wake the owner (held after a restart: Morgan delivers or dismisses it). */
  | { readonly type: "planWake"; readonly held: boolean }
  /** Leave the planned or held wake that claimed it (an empty wake is superseded). */
  | { readonly type: "dropFromWake" };

export type FollowUpStep = Step<FollowUpState, FollowUpEffect>;

const M = "followUp";

export function isFollowUpTerminal(s: FollowUpStatus): boolean {
  return s === "done" || s === "cancelled";
}

export function reduceFollowUp(s: FollowUpState, e: FollowUpEvent): FollowUpStep {
  const bad = (code: "illegalTransition" | "INVALID_STATE" = "illegalTransition") =>
    reject<FollowUpState, FollowUpEffect>(M, `${s.status}/${s.delivery}`, e.type, code);
  switch (e.type) {
    case "conditionMet":
      if (s.status !== "waiting") return bad(); // fires once (I-F1)
      return ok({ status: "fired", delivery: "pending" }, [
        { type: "disarmTimer" },
        { type: "planWake", held: e.late },
      ]);
    case "claimed":
      if (s.status !== "fired" || s.delivery !== "pending") return bad();
      return ok({ status: "fired", delivery: "claimed" });
    case "delivered":
      if (s.status !== "fired" || s.delivery !== "claimed") return bad();
      return ok({ status: "done", delivery: "delivered" });
    case "disposed":
      if (s.status !== "fired") return bad();
      return ok({ status: "done", delivery: "disposed" });
    case "cancel": {
      if (s.status === "waiting") {
        return ok({ status: "cancelled", delivery: "none" }, [{ type: "disarmTimer" }]);
      }
      if (s.status !== "fired") return bad("INVALID_STATE");
      if (s.delivery === "pending") return ok({ status: "cancelled", delivery: "disposed" });
      // Claimed: only while its wake hasn't gone out (planned, or held for Morgan).
      if (e.wake === "planned" || e.wake === "held") {
        return ok({ status: "cancelled", delivery: "disposed" }, [{ type: "dropFromWake" }]);
      }
      return bad("INVALID_STATE");
    }
  }
}
