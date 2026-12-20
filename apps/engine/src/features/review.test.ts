// Review and worktrees (PLAN M2.4, M2.11), through `dispatch` with the fake provider and a temp Git
// repository. Each test guards a rule the plan names: Keep commits exactly the Receipt's tree and
// never pushes, and refuses once the files changed; the Desk moves a thread from "needs you" to
// "ready" as its request is answered, and to "failed checks" when a check fails; risk flags fire
// on edited tests, lockfiles and credential-looking additions without copying the value; a
// worktree with uncommitted work or a live Run is never removed, and a branch holding the only
// copy of a commit is kept; a project's setup command runs in a new worktree before its first turn.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Checkout, DeskEntry, Item, SnapshotOf, ThreadSnapshot } from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, type HarnessOptions, until } from "./test-harness.ts";

let h: FeatureHarness;

afterEach(async () => {
  await h?.close();
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();

function commitAll(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "fixture");
}

async function start(o: HarnessOptions = {}) {
  h = await FeatureHarness.start({ git: true, ...o });
  return h.project();
}

async function snap(threadId: string): Promise<ThreadSnapshot> {
  return (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
}

async function desk(threadId: string): Promise<DeskEntry[]> {
  const s = (await h.engine.snapshot("desk", {})).snapshot as SnapshotOf<"desk">;
  return s.entries.filter((e) => e.threadId === threadId);
}

const code = (r: Awaited<ReturnType<FeatureHarness["dispatch"]>>) =>
  r.ok ? "ok" : (r.error.data as { code: string }).code;

async function worktreeThread(projectId: string, text?: string) {
  const { threadId } = await h.ok<{ threadId: string }>("thread.create", {
    projectId,
    binding: { provider: "codex", model: "fake-model", permissionMode: "ask" },
    checkout: { kind: "newWorktree" },
    ...(text === undefined ? {} : { message: { text } }),
  });
  const checkout = await until(async () => {
    const c = (await snap(threadId)).checkout;
    return c?.setup === "done" || c?.setup === "failed" ? c : null;
  });
  return { threadId, checkout };
}

async function checkoutRev(threadId: string): Promise<number> {
  return ((await snap(threadId)).checkout as Checkout).rev;
}

describe("Keep and the Desk", () => {
  const approval: HarnessOptions["claude"] = {
    turns: [
      {
        steps: [
          { op: "approval", id: "a1", title: "Edit files?" },
          { op: "text", text: "done" },
        ],
      },
    ],
  };

  it("moves needs-you to ready, flags risks, then commits exactly the Receipt's tree, unpushed", async () => {
    const projectId = await start({ claude: approval });
    const dir = h.projectDir;
    commitAll(dir, { "app.test.js": "test('a', () => {});\n", "pnpm-lock.yaml": "v: 9\n" });
    const remote = join(h.root, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    git(dir, "remote", "add", "origin", remote);
    const before = git(dir, "rev-parse", "HEAD");
    const { threadId } = await h.thread(projectId, "claude", "Tidy the notes");

    const req = await until(async () =>
      (await snap(threadId)).requests.find((r) => r.state === "open"),
    );
    expect(await desk(threadId)).toMatchObject([{ bucket: 1, kind: "approval" }]);
    // The agent's edits, made while it waits for the answer.
    const key = `AKIA${"Q".repeat(16)}`;
    writeFileSync(join(dir, "notes.txt"), "tidied\n");
    writeFileSync(join(dir, "app.test.js"), "test.skip('a', () => {});\n");
    writeFileSync(join(dir, "pnpm-lock.yaml"), "v: 9\nx: 1\n");
    writeFileSync(join(dir, "config.js"), `module.exports = { key: "${key}" };\n`);
    await h.ok(
      "request.answer",
      { requestId: req.id, answer: { kind: "approval", optionId: "allow" } },
      { expectRev: req.rev },
    );

    const ready = await until(async () => (await desk(threadId)).find((e) => e.bucket === 3));
    const receipt = (await snap(threadId)).latestReceipt;
    if (!receipt) throw new Error("no receipt");
    expect(ready).toMatchObject({ kind: "readyToReview", refs: { receiptId: receipt.id } });
    expect(receipt.stats).toMatchObject({ files: 4, insertions: 4 });
    const kinds = receipt.risks.map((r) => r.kind);
    expect(kinds).toEqual(
      expect.arrayContaining(["secretAdded", "testsSkipped", "testsModified", "lockfileChanged"]),
    );
    expect(JSON.stringify(receipt)).not.toContain(key);
    expect(receipt.keepMessage).toMatch(/^Tidy the notes\n/);

    // An edit after the Receipt: Keep refuses, and nothing is committed.
    writeFileSync(join(dir, "notes.txt"), "edited after the receipt\n");
    const rev = (await snap(threadId)).thread.rev;
    const keep = { threadId, receiptId: receipt.id, message: "Tidy the notes\n\nBy the agent." };
    expect(code(await h.dispatch("attempt.keep", keep, { expectRev: rev }))).toBe("STALE_EVIDENCE");
    expect(git(dir, "rev-parse", "HEAD")).toBe(before);

    writeFileSync(join(dir, "notes.txt"), "tidied\n");
    const kept = await h.ok<{ commit: string; branch: string }>("attempt.keep", keep, {
      expectRev: rev,
    });
    expect(kept.branch).toBe("main");
    expect(git(dir, "rev-parse", "HEAD")).toBe(kept.commit);
    expect(git(dir, "rev-parse", "HEAD^{tree}")).toBe(receipt.tree);
    expect(git(dir, "rev-parse", "HEAD~1")).toBe(before);
    expect(git(dir, "log", "-1", "--format=%B")).toBe("Tidy the notes\n\nBy the agent.");
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(execFileSync("git", ["ls-remote", remote], { encoding: "utf8" })).toBe("");
    expect((await snap(threadId)).thread.review).toBe("kept");
    expect(await desk(threadId)).toEqual([]);
  });

  it("keeps only the task's changes, leaving the user's uncommitted and staged work as it was", async () => {
    const projectId = await start({ claude: approval });
    const dir = h.projectDir;
    commitAll(dir, { "edited.txt": "v1\n" });
    writeFileSync(join(dir, "mine.txt"), "the user's own work, not committed\n");
    // Staged by the user before the task: a new file and an edit. Keep must not unstage them.
    writeFileSync(join(dir, "staged.txt"), "staged, not committed\n");
    writeFileSync(join(dir, "edited.txt"), "v2, staged\n");
    git(dir, "add", "staged.txt", "edited.txt");
    const { threadId } = await h.thread(projectId, "claude", "Replace the notes");
    const req = await until(async () =>
      (await snap(threadId)).requests.find((r) => r.state === "open"),
    );
    writeFileSync(join(dir, "agent.txt"), "from the agent\n");
    rmSync(join(dir, "notes.txt"));
    await h.ok(
      "request.answer",
      { requestId: req.id, answer: { kind: "approval", optionId: "allow" } },
      { expectRev: req.rev },
    );
    const receipt = await until(async () => (await snap(threadId)).latestReceipt);
    expect(receipt.files.map((f) => f.path).sort()).toEqual(["agent.txt", "notes.txt"]);

    await h.ok(
      "attempt.keep",
      { threadId, receiptId: receipt.id, message: "Replace the notes" },
      { expectRev: (await snap(threadId)).thread.rev },
    );

    expect(git(dir, "ls-tree", "--name-only", "HEAD").split("\n")).toEqual([
      "agent.txt",
      "edited.txt",
    ]);
    expect(git(dir, "show", "HEAD:edited.txt")).toBe("v1");
    expect(git(dir, "status", "--porcelain").split("\n").sort()).toEqual([
      "?? mine.txt",
      "A  staged.txt",
      "M  edited.txt",
    ]);
  });

  it("refuses Keep once HEAD moved", async () => {
    const projectId = await start();
    const { threadId } = await h.thread(projectId, "codex", "hello");
    const receipt = await until(async () => (await snap(threadId)).latestReceipt);
    commitAll(h.projectDir, { "other.txt": "someone else's commit\n" });
    const head = git(h.projectDir, "rev-parse", "HEAD");

    const r = await h.dispatch(
      "attempt.keep",
      { threadId, receiptId: receipt.id, message: "keep" },
      { expectRev: (await snap(threadId)).thread.rev },
    );

    expect(code(r)).toBe("INVALID_STATE");
    expect(r.ok ? null : r.error.data).toMatchObject({ details: { state: "headMoved" } });
    expect(git(h.projectDir, "rev-parse", "HEAD")).toBe(head);
  });

  it("never makes an empty commit: no files changed is nothing to keep", async () => {
    const projectId = await start();
    const { threadId } = await h.thread(projectId, "codex", "hello");
    const receipt = await until(async () => (await snap(threadId)).latestReceipt);
    expect(receipt.files).toEqual([]);
    const head = git(h.projectDir, "rev-parse", "HEAD");

    const r = await h.dispatch(
      "attempt.keep",
      { threadId, receiptId: receipt.id, message: "keep" },
      { expectRev: (await snap(threadId)).thread.rev },
    );

    expect(r.ok ? null : r.error.data).toMatchObject({ details: { state: "nothingToKeep" } });
    expect(git(h.projectDir, "rev-parse", "HEAD")).toBe(head);
    expect((await snap(threadId)).thread.review).toBe("unreviewed");
  });

  it("keeps changes the agent already committed at HEAD, without an empty commit", async () => {
    const projectId = await start({ claude: approval });
    const { threadId } = await h.thread(projectId, "claude", "Add the notes and commit them");
    const req = await until(async () =>
      (await snap(threadId)).requests.find((r) => r.state === "open"),
    );
    commitAll(h.projectDir, { "notes.txt": "committed by the agent\n" });
    const head = git(h.projectDir, "rev-parse", "HEAD");
    await h.ok(
      "request.answer",
      { requestId: req.id, answer: { kind: "approval", optionId: "allow" } },
      { expectRev: req.rev },
    );
    const receipt = await until(async () => (await snap(threadId)).latestReceipt);
    expect(receipt.files.map((f) => f.path)).toEqual(["notes.txt"]);

    const kept = await h.ok<{ commit: string }>(
      "attempt.keep",
      { threadId, receiptId: receipt.id, message: "Add the notes" },
      { expectRev: (await snap(threadId)).thread.rev },
    );

    expect(kept.commit).toBe(head);
    expect(git(h.projectDir, "rev-parse", "HEAD")).toBe(head);
    expect((await snap(threadId)).thread).toMatchObject({ review: "kept", keptCommit: head });
  });

  it("files a failed check under failed checks, and marking it reviewed clears it", async () => {
    const projectId = await start();
    writeFileSync(join(h.projectDir, "fail-check.js"), "process.exit(3);\n");
    await h.ok("checks.save", {
      projectId,
      draft: { name: "fails", command: "node fail-check.js", kind: "candidate" },
    });
    const { threadId } = await h.thread(projectId, "codex", "hello");

    const failed = await until(async () => (await desk(threadId)).find((e) => e.bucket === 2));
    expect(failed).toMatchObject({ kind: "checksFailed", detail: "The check failed" });
    const s = await snap(threadId);
    await h.ok(
      "attempt.markReviewed",
      { threadId, receiptId: s.latestReceipt?.id },
      { expectRev: s.thread.rev },
    );
    expect(await desk(threadId)).toEqual([]);
  });
});

describe("worktrees", () => {
  it("are never removed with uncommitted work or a live Run, and keep a branch with kept work", async () => {
    const projectId = await start();
    commitAll(h.projectDir, { "serve.js": "setInterval(() => {}, 1000);\n" });
    await h.ok(
      "runConfig.set",
      { projectId, run: "node serve.js", beforeEachRun: null },
      { expectRev: await h.rev("projects", projectId) },
    );
    const { threadId, checkout: c } = await worktreeThread(projectId);
    const remove = (discardUncommitted: boolean) =>
      checkoutRev(threadId).then((rev) =>
        h.dispatch("checkout.remove", { checkoutId: c.id, discardUncommitted }, { expectRev: rev }),
      );

    writeFileSync(join(c.path, "wip.txt"), "work in progress\n");
    const dirty = await remove(false);
    expect(code(dirty)).toBe("INVALID_STATE");
    expect(dirty.ok ? null : dirty.error.data).toMatchObject({ details: { state: "dirty" } });
    expect(existsSync(join(c.path, "wip.txt"))).toBe(true);

    const { runSessionId } = await h.ok<{ runSessionId: string }>("runSession.start", { threadId });
    await until(async () => (await snap(threadId)).checkout?.lease.shared.runSessions === 1);
    expect(code(await remove(true))).toBe("LEASE_BUSY");
    expect(existsSync(c.path)).toBe(true);
    await h.ok("runSession.stop", { runSessionId });
    await until(async () => (await snap(threadId)).checkout?.lease.shared.runSessions === 0);

    // A commit only this worktree's branch has, then more uncommitted work the user discards.
    git(c.path, "add", "wip.txt");
    git(c.path, "commit", "-q", "-m", "wip");
    writeFileSync(join(c.path, "scratch.txt"), "throwaway\n");
    const r = await remove(true);
    if (!r.ok) throw new Error(r.error.message);
    const result = (r.result as { result: { branch: { deleted: boolean; keptReason: string } } })
      .result;

    expect(result.branch).toMatchObject({ name: c.branch, deleted: false });
    expect(result.branch.keptReason).toMatch(/1 commit/);
    expect(existsSync(c.path)).toBe(false);
    expect(git(h.projectDir, "branch", "--list", c.branch as string)).toContain(c.branch);
    expect((await snap(threadId)).checkout?.removedAt).toBeTruthy();
    const send = await h.dispatch("turn.send", { threadId, input: { text: "more" } });
    expect(code(send)).toBe("INVALID_STATE");
  });

  it("run the project's setup command before the first turn, only when trusted", async () => {
    const projectId = await start();
    commitAll(h.projectDir, {
      "setup.js": "require('fs').writeFileSync('setup-ran.txt', 'yes'); console.log('set up');\n",
    });
    const patch = { worktreeSetupCommand: "node setup.js" };
    await h.ok(
      "project.update",
      { projectId, patch },
      { expectRev: await h.rev("projects", projectId) },
    );

    const { threadId, checkout: c } = await worktreeThread(projectId, "hello");
    expect(c.setup).toBe("done");
    expect(readFileSync(join(c.path, "setup-ran.txt"), "utf8")).toBe("yes");
    const items = (await snap(threadId)).items;
    const tool = items.find((i: Item) => i.type === "tool" && i.title === "Worktree setup");
    expect(tool).toMatchObject({ status: "done", command: { exitCode: 0 } });
    const outputId = (tool as { outputId: string }).outputId;
    const out = await h.query<{ data: string }>("output.read", {
      outputId,
      offset: 0,
      length: 4096,
    });
    expect(out.data).toContain("set up");
    // The setup's files are part of the base, so the Receipt doesn't count them.
    const receipt = await until(async () => (await snap(threadId)).latestReceipt);
    expect(receipt.files.map((f) => f.path)).not.toContain("setup-ran.txt");
    const r = await h.ok<{ branch: { deleted: boolean } }>(
      "checkout.remove",
      { checkoutId: c.id, discardUncommitted: true },
      { expectRev: await checkoutRev(threadId) },
    );
    expect(r.branch.deleted).toBe(true);

    await h.ok(
      "project.trust",
      { projectId, trusted: false },
      { expectRev: await h.rev("projects", projectId) },
    );
    const untrusted = await worktreeThread(projectId);
    expect(existsSync(join(untrusted.checkout.path, "setup-ran.txt"))).toBe(false);
    const notices = (await snap(untrusted.threadId)).items.filter((i) => i.type === "notice");
    expect(JSON.stringify(notices)).toContain("isn't trusted");
  });
});
