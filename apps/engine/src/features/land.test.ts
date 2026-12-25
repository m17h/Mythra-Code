// Land (PLAN M4.8, decisions/0010) through `dispatch`, with the fake provider and temp Git repositories.
// Each test guards a rule the item names: a conflict stops Land with both branches as they were;
// the project's checks run first and a failure stops it; a drain that waits (an update) lets a running
// Land finish; cleanup keeps the attempt while a terminal holds its lease or it has uncommitted work.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, tipOf } from "@mythra/git/testing";
import { afterEach, expect, it } from "vitest";
import {
  closeEngine,
  gateCheck,
  gitState,
  h,
  keptAttempt,
  land,
  landNotices,
  preview,
  settled,
  snap,
  start,
} from "./land-fixture.ts";
import { until } from "./test-harness.ts";

afterEach(closeEngine);

it("lands on the branch the task started from, whatever is checked out by then", async () => {
  const projectId = await start();
  const a = await keptAttempt(projectId, { "new.txt": "from the attempt\n" });
  git(h.projectDir, "checkout", "-q", "-b", "elsewhere");
  const here = tipOf(h.projectDir);
  // In the way only if this folder were on main: not a thing to ask about.
  writeFileSync(join(h.projectDir, "new.txt"), "the user's own\n");
  const p = await preview(a.threadId);
  expect(p).toMatchObject({ target: "main", merge: { available: true } });
  expect(p.mine).toBeUndefined();
  // Not trusted, as a fresh clone: no check runs, which mustn't stop it.
  const expectRev = await h.rev("projects", projectId);
  await h.ok("project.trust", { projectId, trusted: false }, { expectRev });
  // Files Keep left uncommitted in the attempt's folder: Land names them and what to do, and leaves them.
  writeFileSync(join(a.dir, "mine.txt"), "there before the task\n");
  const { blocked } = await preview(a.threadId);
  expect(blocked).toContain("mine.txt");
  expect(blocked).toContain(`Stash them in ${a.dir} (git stash -u)`);
  await expect(land(a.threadId, "merge")).rejects.toThrow(/mine\.txt/);
  expect(readFileSync(join(a.dir, "mine.txt"), "utf8")).toBe("there before the task\n");
  git(a.dir, "stash", "push", "-q", "-u");
  expect((await preview(a.threadId)).blocked).toBeNull();
  await land(a.threadId, "merge");
  await settled(a.threadId, "landed");
  expect(git(h.projectDir, "show", "main:new.txt")).toBe("from the attempt");
  // The folder the user is in, and its branch, didn't move.
  expect(tipOf(h.projectDir, "elsewhere")).toBe(here);
  expect(readFileSync(join(h.projectDir, "new.txt"), "utf8")).toBe("the user's own\n");
});

it("stops on a conflict before anything changes: both branches and both folders stay as they were", async () => {
  const projectId = await start();
  const a = await keptAttempt(projectId, { "notes.txt": "from the attempt\n" });
  writeFileSync(join(h.projectDir, "notes.txt"), "from main\n");
  git(h.projectDir, "commit", "-q", "-am", "main changes the notes too");

  const p = await preview(a.threadId);
  expect(p).toMatchObject({ target: "main", conflicts: ["notes.txt"], blocked: null });
  const before = gitState(h.projectDir, a.dir);
  await land(a.threadId, "merge");
  const l = await settled(a.threadId, "conflict", "failed", "landed");
  expect(l).toMatchObject({ state: "conflict", conflicts: ["notes.txt"] });
  expect(gitState(h.projectDir, a.dir)).toEqual(before);
  expect(readFileSync(join(h.projectDir, "notes.txt"), "utf8")).toBe("from main\n");
  expect((await snap(a.threadId)).checkout?.lease.state).toBe("free");
  expect((await landNotices(a.threadId)).at(-1)).toMatch(/Nothing was changed\.$/);

  // Another Land that holds the checkout now is freed by itself only, never by one of the same kind.
  const threadId = a.threadId as never;
  await h.host.lease({ threadId, op: { type: "acquireGitOp", op: "land", opId: "lnd_other" } });
  const freed = async (holderId: string) => {
    await h.host.lease({ threadId, op: { type: "release", holderId } });
    return (await snap(a.threadId)).checkout?.lease.state;
  };
  expect(await freed(l.id)).toBe("held");
  expect(await freed("lnd_other")).toBe("free");
});

it("runs the checks first: a failure stops it with main untouched; then it lands and cleans up, though the engine drains", async () => {
  const projectId = await start();
  const a = await keptAttempt(projectId, { "notes.txt": "from the attempt\n" });
  writeFileSync(join(h.projectDir, "main.txt"), "main moved on\n");
  git(h.projectDir, "add", "main.txt");
  git(h.projectDir, "commit", "-q", "-m", "main moves on");
  const main = tipOf(h.projectDir, "main");
  const { flag, hold } = await gateCheck(projectId);
  writeFileSync(flag, "");

  expect((await preview(a.threadId)).checks).toEqual(["gate"]);
  await land(a.threadId, "merge");
  const failed = await settled(a.threadId, "checksFailed", "failed", "landed");
  expect(failed).toMatchObject({ state: "checksFailed", checks: { total: 1, failed: ["gate"] } });
  expect(tipOf(h.projectDir, "main")).toBe(main);
  // The checks ran on what would land: main merged into the attempt, which keeps that merge.
  const merge = failed.commit ?? "";
  expect(tipOf(a.dir)).toBe(merge);
  expect(git(a.dir, "show", "-s", "--format=%P", merge)).toBe(`${main} ${a.kept}`);

  // The attempt is kept as that merge now, also once a Land that got no further says nothing of it.
  expect((await snap(a.threadId)).thread.keptCommit).toBe(merge);
  writeFileSync(join(h.projectDir, "notes.txt"), "from main\n");
  git(h.projectDir, "commit", "-q", "-am", "main changes the notes too");
  await land(a.threadId, "merge");
  expect(await settled(a.threadId, "conflict", "failed", "landed")).toMatchObject({
    state: "conflict",
    source: merge,
  });
  git(h.projectDir, "reset", "-q", "--hard", main);
  expect((await preview(a.threadId)).blocked).toBeNull();

  rmSync(flag);
  writeFileSync(hold, "");
  await land(a.threadId, "merge");
  // An update drains the engine while the checks run: the Land counts as work, and finishes.
  await until(async () => (await h.engine.activity()).runningChecks > 0);
  h.engine.drain();
  expect(await h.engine.activity()).toMatchObject({ runningLands: 1 });
  rmSync(hold);
  const landed = await settled(a.threadId, "landed", "failed", "checksFailed", "interrupted");
  expect(landed.state).toBe("landed");
  expect(tipOf(h.projectDir, "main")).toBe(merge);
  expect(readFileSync(join(h.projectDir, "notes.txt"), "utf8")).toBe("from the attempt\n");
  expect(git(h.projectDir, "status", "--porcelain")).toBe("");
  expect(existsSync(a.dir)).toBe(false);
  expect(git(h.projectDir, "branch", "--list", a.branch)).toBe("");
  expect((await snap(a.threadId)).checkout?.removedAt).toBeTruthy();
  expect(landed.inventory?.removed.map((e) => e.kind)).toEqual(["worktree", "branch"]);
  expect(landed.inventory?.kept.map((e) => e.kind)).toContain("transcript");
  // Its files are gone: a hand-off says so instead of failing on Git in a folder that isn't there.
  const target = { provider: "claude", model: "fake-model", permissionMode: "ask" };
  await expect(h.query("handoff.preview", { sourceThreadId: a.threadId, target })).rejects.toThrow(
    "worktree was removed",
  );
});

it("keeps the attempt when a terminal holds its lease, or it has uncommitted work, or can't be removed, and says why", async () => {
  const projectId = await start();
  const [held, dirty, locked] = await Promise.all([
    keptAttempt(projectId, { "held.txt": "held\n" }),
    keptAttempt(projectId, { "dirty.txt": "dirty\n" }),
    keptAttempt(projectId, { "locked.txt": "locked\n" }),
  ]);
  const { scratch } = await gateCheck(projectId);

  const hold = await h.host.lease({
    threadId: held.threadId as never,
    op: { type: "sharedAcquire", kind: "terminal" },
  });
  expect(hold.ok).toBe(true);
  await land(held.threadId, "merge");
  const a = await settled(held.threadId, "landed", "failed", "checksFailed");
  expect(a.state).toBe("landed");
  expect(existsSync(held.dir)).toBe(true);
  expect(git(h.projectDir, "branch", "--list", held.branch)).not.toBe("");
  expect(a.inventory?.kept[0]?.detail).toMatch(/Run session or terminal is open in it/);

  // What landed stays landed when its folder can't go after that.
  git(h.projectDir, "worktree", "lock", locked.dir);
  await land(locked.threadId, "merge");
  const c = await settled(locked.threadId, "landed", "failed", "checksFailed");
  expect(c.state).toBe("landed");
  expect(existsSync(join(locked.dir, "locked.txt"))).toBe(true);
  expect(c.inventory?.kept[0]?.detail).toMatch(/worktree is locked/);
  expect((await snap(locked.threadId)).checkout?.lease.state).toBe("free");

  // Something writes into the attempt's folder while its checks run.
  writeFileSync(scratch, "");
  await land(dirty.threadId, "merge");
  const b = await settled(dirty.threadId, "landed", "failed", "checksFailed");
  expect(b.state).toBe("landed");
  expect(existsSync(join(dirty.dir, "scratch.txt"))).toBe(true);
  expect(b.inventory?.kept[0]?.detail).toMatch(/uncommitted changes \(scratch\.txt\)/);
  expect(git(h.projectDir, "branch", "--list", dirty.branch)).not.toBe("");
  expect(readFileSync(join(h.projectDir, "dirty.txt"), "utf8")).toBe("dirty\n");
});
