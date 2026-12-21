// Keep's states on the Receipt (product.md §2.9). Guards the bugs that would make a second commit
// or hide why Keep can't run: Keep is closed while it commits, while the agent or a check is still
// running, and once the engine reports the attempt kept; a refusal shows the engine's reason. The
// draft message takes the thread's title (QA found it drafting the first message, cut off).
import { describe, expect, it } from "vitest";
import { canStart, keepDraft, keepState } from "./keep.ts";

const thread = {
  id: "thr_1" as never,
  review: "unreviewed" as const,
  keptCommit: undefined,
  activeTurnId: null,
  state: "open" as const,
  latestReceiptId: "rcp_1" as never,
};
const base = {
  thread,
  receiptId: "rcp_1",
  changedFiles: 2,
  checkRuns: [{ status: "passed" as const }, { status: "failed" as const }],
  lease: { state: "free" as const },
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

  it("waits for a sub-agent still writing in the checkout after the agent's own turn ended", () => {
    // The attempt's turn group keeps the lease until its last member ends (lifecycle.md §6).
    const group = { kind: "turnGroup" as const, threadId: "thr_1" as never };
    const s = keepState({ ...base, lease: { state: "held", writer: group } });
    expect(s).toEqual({
      phase: "blocked",
      reason: "A sub-agent is still working in this checkout",
    });
    expect(canStart(s)).toBe(false);
    const other = { kind: "turnGroup" as const, threadId: "thr_2" as never };
    const elsewhere = keepState({ ...base, lease: { state: "held", writer: other } });
    expect(elsewhere).toMatchObject({ phase: "blocked", reason: expect.stringMatching(/thread/) });
  });

  it("offers nothing to keep when the attempt changed no files, leaving the other actions open", () => {
    const s = keepState({ ...base, changedFiles: 0 });
    expect(s).toEqual({ phase: "nothing" });
    expect(canStart(s)).toBe(true);
    // Still blocked while the agent works: a new run may change files.
    const working = { ...thread, activeTurnId: "trn_1" as never };
    expect(keepState({ ...base, changedFiles: 0, thread: working }).phase).toBe("blocked");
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

describe("Keep's draft message", () => {
  it("takes the thread's own title as the subject, even one written after the Receipt", () => {
    const draft =
      "Add a subtract(a, b) function to math.js next to add, then run `node -e…\n\nDone.\n";
    const generated = {
      title: "Add subtract function to math.js",
      titleSource: "generated" as const,
    };
    expect(keepDraft(draft, generated)).toBe("Add subtract function to math.js\n\nDone.\n");
    const first = { title: "Add a subtract(a, b) function", titleSource: "firstMessage" as const };
    expect(keepDraft(draft, first)).toBe(draft);
  });
});
