import { describe, expect, it } from "vitest";
import {
  REVIEW_ENGINE_STOPPED,
  REVIEW_TIMED_OUT,
  type ReviewEvent,
  type ReviewState,
  reduceReview,
  type StartReviewInput,
  startReview,
} from "./review.ts";
import { must, types } from "./test-support.ts";

const input: StartReviewInput = {
  byUser: true,
  attempt: {
    provider: "codex",
    child: false,
    discarded: false,
    newestReceipt: true,
    changedFiles: true,
    filesKept: true,
    underReview: false,
  },
  reviewer: {
    provider: "claude",
    ready: true,
    readOnlyMode: true,
    billing: "subscription",
    atPlanLimit: false,
    spendingLimitReached: false,
  },
  shownBilling: "subscription",
};
const attempt = (o: Partial<StartReviewInput["attempt"]>) => ({
  ...input,
  attempt: { ...input.attempt, ...o },
});
const reviewer = (o: Partial<StartReviewInput["reviewer"]>) => ({
  ...input,
  reviewer: { ...input.reviewer, ...o },
});

describe("second opinions (lifecycle.md §9.6)", () => {
  it("O1 copies the files and opens one reviewer", () => {
    const step = must(startReview(input));
    expect(step.state).toEqual({ status: "running" });
    expect(types(step.effects)).toEqual(["copyFiles", "openReviewer", "armTimer"]);
  });

  it.each<[string, StartReviewInput, string, string?]>([
    ["an agent asked", { ...input, byUser: false }, "FORBIDDEN"],
    ["a sub-agent's work", attempt({ child: true }), "INVALID_STATE", "child"],
    ["a discarded attempt", attempt({ discarded: true }), "INVALID_STATE", "discarded"],
    ["a newer Receipt", attempt({ newestReceipt: false }), "INVALID_STATE", "newReceipt"],
    ["nothing to read", attempt({ changedFiles: false }), "INVALID_STATE", "noChanges"],
    ["files not kept", attempt({ filesKept: false }), "INVALID_STATE", "noTree"],
    ["one is running", attempt({ underReview: true }), "INVALID_STATE", "reviewRunning"],
    ["the author itself", reviewer({ provider: "codex" }), "INVALID_STATE", "sameProvider"],
    ["signed out", reviewer({ ready: false }), "PROVIDER_UNAVAILABLE"],
    ["it could write", reviewer({ readOnlyMode: false }), "CAPABILITY_UNSUPPORTED"],
    ["someone else pays", reviewer({ billing: "apiKey" }), "BILLING_AMBIGUOUS"],
    ["no plan left", reviewer({ atPlanLimit: true }), "INVALID_STATE", "atLimit"],
    ["spending limit", reviewer({ spendingLimitReached: true }), "SPENDING_LIMIT_REACHED"],
  ])("O1 refuses: %s", (_, i, code, detail) => {
    const step = startReview(i);
    expect(step.ok ? null : step.rejection).toMatchObject({ code, ...(detail ? { detail } : {}) });
  });

  const running: ReviewState = { status: "running" };
  const timeout: ReviewEvent = { type: "timer", name: "T_review" };
  it.each<[string, ReviewEvent, ReviewState, string[]]>([
    ["O2", { type: "answered" }, { status: "done" }, ["closeReviewer", "keepFindings"]],
    [
      "O3",
      { type: "failed", error: "It broke." },
      { status: "failed", error: "It broke." },
      ["closeReviewer", "keepFindings"],
    ],
    [
      "O3 timeout",
      timeout,
      { status: "failed", error: REVIEW_TIMED_OUT },
      ["closeReviewer", "keepFindings"],
    ],
    ["O4", { type: "cancel" }, { status: "cancelled" }, ["closeReviewer"]],
    [
      "O5",
      { type: "engineStopped" },
      { status: "failed", error: REVIEW_ENGINE_STOPPED },
      ["closeReviewer", "keepFindings"],
    ],
  ])("%s", (_, event, to, effects) => {
    const step = must(reduceReview(running, event));
    expect(step.state).toEqual(to);
    expect(types(step.effects)).toEqual(effects);
  });

  it("changes nothing once a review ended, and has nothing left to cancel", () => {
    for (const status of ["done", "failed", "cancelled"] as const) {
      for (const e of [{ type: "answered" }, timeout, { type: "engineStopped" }] as const) {
        expect(must(reduceReview({ status }, e))).toMatchObject({ state: { status }, effects: [] });
      }
      expect(reduceReview({ status }, { type: "cancel" }).ok).toBe(false);
    }
  });
});
