// Keep's states on the Receipt (product.md §2.9). Guards the bugs that would make a second commit
// or hide why Keep can't run: Keep is closed while it commits, while the agent or a check is still
// running, and once the engine reports the attempt kept; a refusal shows the engine's reason.
import { describe, expect, it } from "vitest";
import { canStart, keepState } from "./keep.ts";

const thread = {
  review: "unreviewed" as const,
  keptCommit: undefined,
  activeTurnId: null,
  state: "open" as const,
  latestReceiptId: "rcp_1" as never,
};
const base = {
  thread,
  receiptId: "rcp_1",
  checkRuns: [{ status: "passed" as const }, { status: "failed" as const }],
  canCall: true,
  committing: false,
  error: undefined,
};

describe("Keep", () => {
  it("is available on an idle, unreviewed attempt, failed checks or not", () => {
    expect(keepState(base)).toEqual({ phase: "available" });
  });

  it("is closed while committing, so one gesture makes one commit", () => {
    const s = keepState({ ...base, committing: true });
    expect(s.phase).toBe("committing");
    expect(canStart(s)).toBe(false);
  });

  it("says kept, with the commit, as soon as the engine reports it", () => {
    const s = keepState({
      ...base,
      committing: true,
      thread: { ...thread, review: "kept", keptCommit: "abc1234def" as never },
    });
    expect(s).toEqual({ phase: "kept", commit: "abc1234def" });
    expect(canStart(s)).toBe(false);
  });

  it("is blocked while the agent works or a check runs, saying which", () => {
    const working = keepState({ ...base, thread: { ...thread, activeTurnId: "trn_1" as never } });
    expect(working).toMatchObject({ phase: "blocked", reason: expect.stringMatching(/working/) });
    const checking = keepState({ ...base, checkRuns: [{ status: "running" }] });
    expect(checking).toMatchObject({ phase: "blocked", reason: "Checks are still running" });
    expect(canStart(working) || canStart(checking)).toBe(false);
  });

  it("shows the engine's reason after a refusal and can be tried again", () => {
    const s = keepState({
      ...base,
      error: "HEAD moved since this Receipt (a commit or a checkout)",
    });
    expect(s).toEqual({
      phase: "failed",
      reason: "HEAD moved since this Receipt (a commit or a checkout)",
    });
    expect(canStart(s)).toBe(true);
  });
});
