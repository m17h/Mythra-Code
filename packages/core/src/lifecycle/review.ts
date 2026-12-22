// Second opinions (lifecycle.md §9.6, PLAN.md M4.7). Rows O1…O5.
import type { Billing, ReviewRunStatus } from "@mythra/protocol";
import {
  armTimer,
  type CommonEffect,
  ok,
  type RejectionCode,
  reject,
  type Step,
  TIMERS,
} from "./types.ts";

export interface ReviewState {
  readonly status: ReviewRunStatus;
  /** `failed`: why, for the user. */
  readonly error?: string;
}

/** Everything O1 looks at. */
export interface StartReviewInput {
  /** I-O1: the user asked for it. An agent never may, whatever its scopes. */
  readonly byUser: boolean;
  readonly attempt: {
    /** The agent that wrote what the Receipt describes. */
    readonly provider: string;
    /** A sub-agent's work is part of the thread that started it. */
    readonly child: boolean;
    readonly discarded: boolean;
    /** No newer Receipt came in since the one the user looked at. */
    readonly newestReceipt: boolean;
    /** The Receipt lists at least one changed file. */
    readonly changedFiles: boolean;
    /** The files it describes are still kept. */
    readonly filesKept: boolean;
    readonly underReview: boolean;
  };
  readonly reviewer: {
    readonly provider: string;
    /** Installed, and the sign-in it would use is ready. */
    readonly ready: boolean;
    /** It has a permission mode that only reads. */
    readonly readOnlyMode: boolean;
    /** Who that sign-in bills now. */
    readonly billing: Billing;
    readonly atPlanLimit: boolean;
    /** A reached spending limit pauses this attempt's paid turns. */
    readonly spendingLimitReached: boolean;
  };
  /** Who the user was told would pay. */
  readonly shownBilling: Billing;
}

export type ReviewEvent =
  /** The reviewer's turn ended by itself with something to read. */
  | { readonly type: "answered" }
  | { readonly type: "failed"; readonly error: string }
  | { readonly type: "timer"; readonly name: "T_review" }
  | { readonly type: "cancel" }
  | { readonly type: "engineStopped" };

export type ReviewEffect =
  | CommonEffect
  /** A copy of the Receipt's files, for the reviewer alone. */
  | { readonly type: "copyFiles" }
  /** One read-only session on that copy, and one message. */
  | { readonly type: "openReviewer" }
  | { readonly type: "closeReviewer" }
  /** Everything it wrote becomes findings, as one note if it can't be read as any (I-O3). */
  | { readonly type: "keepFindings" };

type ReviewStep = Step<ReviewState, ReviewEffect>;
const M = "review";

/** O1. The first guard that fails is the one the user is told about. */
export function startReview(i: StartReviewInput): ReviewStep {
  const { attempt, reviewer } = i;
  const no = (code: RejectionCode, detail?: string): ReviewStep =>
    reject(M, "—", "start", code, detail);
  if (!i.byUser) return no("FORBIDDEN"); // I-O1
  if (attempt.child) return no("INVALID_STATE", "child");
  if (attempt.discarded) return no("INVALID_STATE", "discarded");
  if (!attempt.newestReceipt) return no("INVALID_STATE", "newReceipt");
  if (!attempt.changedFiles) return no("INVALID_STATE", "noChanges");
  if (!attempt.filesKept) return no("INVALID_STATE", "noTree");
  if (attempt.underReview) return no("INVALID_STATE", "reviewRunning");
  if (reviewer.provider === attempt.provider) return no("INVALID_STATE", "sameProvider");
  if (!reviewer.ready) return no("PROVIDER_UNAVAILABLE");
  if (!reviewer.readOnlyMode) return no("CAPABILITY_UNSUPPORTED"); // I-O2
  if (reviewer.billing !== i.shownBilling) return no("BILLING_AMBIGUOUS");
  if (reviewer.atPlanLimit) return no("INVALID_STATE", "atLimit");
  if (reviewer.spendingLimitReached) return no("SPENDING_LIMIT_REACHED");
  return ok({ status: "running" }, [
    { type: "copyFiles" },
    { type: "openReviewer" },
    armTimer("T_review"),
  ]);
}

export const REVIEW_TIMED_OUT = `The review took longer than ${TIMERS.T_review / 60_000} minutes, so it was stopped.`;
export const REVIEW_ENGINE_STOPPED = "The engine stopped during the review.";

/**
 * O2…O5. The first event ends the run; a later one changes nothing, so a cancel and an answer that
 * cross can't both win.
 */
export function reduceReview(s: ReviewState, e: ReviewEvent): ReviewStep {
  if (s.status !== "running") return e.type === "cancel" ? reject(M, s.status, e.type) : ok(s);
  const failed = (error: string, effects: readonly ReviewEffect[]): ReviewStep =>
    ok({ status: "failed", error }, effects);
  switch (e.type) {
    case "answered": // O2
      return ok({ status: "done" }, [{ type: "closeReviewer" }, { type: "keepFindings" }]);
    case "failed": // O3
      return failed(e.error, [{ type: "closeReviewer" }, { type: "keepFindings" }]);
    case "timer": // O3
      return failed(REVIEW_TIMED_OUT, [{ type: "closeReviewer" }, { type: "keepFindings" }]);
    case "cancel": // O4
      return ok({ status: "cancelled" }, [{ type: "closeReviewer" }]);
    case "engineStopped": // O5: never started again (I-O1)
      return failed(REVIEW_ENGINE_STOPPED, [{ type: "closeReviewer" }]);
  }
}
