// Land's button and its look at the remote (decisions/0010). Guards: no second Land while the
// engine reports one running or this window's start is in flight; a commit that landed (or has its
// pull request open) isn't offered again, but a newer kept commit is; the remote is looked at only
// when that can tell something (an open pull request, a push or pull request Mythra couldn't
// confirm), so opening a thread doesn't run gh for nothing.
import { describe, expect, it } from "vitest";
import { type Land, landButton, landLine, needsLook, openStill } from "./land.ts";

const K1 = "1".repeat(40);
const K2 = "2".repeat(40);
const land = (o: Partial<Land>): Land => ({
  id: "lnd_1",
  mode: "merge",
  target: "main",
  state: "checking",
  step: "checks",
  source: K1,
  startedAt: "2026-12-19T10:00:00.000Z",
  updatedAt: "2026-12-19T10:00:00.000Z",
  ...o,
});
const thread = (l?: Land, keptCommit = K1) => ({
  review: "kept" as const,
  state: "open" as const,
  activeTurnId: null,
  keptCommit: keptCommit as never,
  land: l,
});
const on = { supported: true, canCall: true, starting: false };

describe("the Land button", () => {
  it("is never offered twice for one commit", () => {
    expect(landButton({ ...on, thread: thread() })).toEqual({ phase: "available" });
    expect(landButton({ ...on, thread: thread(), starting: true }).phase).toBe("running");
    expect(landButton({ ...on, thread: thread(land({ state: "landing" })) }).phase).toBe("running");
    const landed = land({ state: "landed", step: null, commit: K2 });
    expect(landButton({ ...on, thread: thread(landed) }).phase).toBe("hidden");
    expect(landButton({ ...on, thread: thread(land({ state: "prOpen" })) }).phase).toBe("hidden");
    // After a conflict or a failed check it can be tried again; a newer kept commit lands anew.
    expect(landButton({ ...on, thread: thread(land({ state: "conflict" })) }).phase).toBe(
      "available",
    );
    const next = thread(land({ state: "landed", step: null, commit: K1 }), K2);
    expect(landButton({ ...on, thread: next }).phase).toBe("available");
  });
});

describe("looking at the remote again", () => {
  it("happens only when it can tell something", () => {
    expect(needsLook(land({ state: "prOpen", step: null }))).toBe(true);
    const push = { remote: "origin", branch: "mythra/x", state: "unknown" as const };
    expect(needsLook(land({ state: "failed", step: null, push }))).toBe(true);
    expect(needsLook(land({ state: "landing", step: "push", push }))).toBe(false);
    expect(needsLook(land({ state: "landed", step: null }))).toBe(false);
    expect(needsLook(land({ state: "conflict", step: null }))).toBe(false);
    expect(needsLook(undefined)).toBe(false);
    // An earlier Land's pull request, still open while this one stopped: looked at, and said.
    const pr = { state: "open" as const, repo: "acme/web", base: "main", number: 2 };
    const stopped = land({ mode: "pr", state: "checksFailed", step: null, pr });
    expect(needsLook(stopped)).toBe(true);
    expect(openStill(stopped)).toBe("Pull request #2 is still open on GitHub.");
    expect(openStill(land({ mode: "pr", state: "prOpen", step: null, pr }))).toBeNull();
  });

  it("finishes a pull request GitHub merged when the rest stopped here, instead of landing it again", () => {
    const pr = { state: "merged" as const, repo: "acme/web", base: "main", number: 2 };
    for (const state of ["failed", "interrupted"] as const) {
      const l = land({ mode: "pr", state, step: null, pr, error: "Git said: offline." });
      expect(needsLook(l)).toBe(true);
      expect(landButton({ ...on, thread: thread(l) }).phase).toBe("hidden");
      expect(landButton({ ...on, thread: thread(l, K2) }).phase).toBe("available");
      expect(landLine(l).text).toContain("#2 was merged on GitHub");
      expect(landLine(l).text).toContain("Git said: offline. Look again");
    }
    expect(needsLook(land({ mode: "pr", state: "landing", step: "baseUpdate", pr }))).toBe(false);
    expect(needsLook(land({ mode: "pr", state: "landed", step: null, pr }))).toBe(false);
  });
});
