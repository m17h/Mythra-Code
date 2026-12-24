// Land (PLAN M4.8, decisions/0010) through `dispatch`, with the fake provider, temp Git repositories,
// a throwaway local bare repository as the remote (behind a GitHub URL, GIT-014) and a fake `gh`.
// Each test guards a rule the item names: a conflict stops Land with both branches as they were;
// the project's checks run first and a failure stops it; a double click pushes once and opens one
// pull request; a merged pull request (squashed) fast-forwards the local base and cleanup removes
// the attempt; cleanup keeps it while a terminal holds its lease or it has uncommitted work; a
// drain that waits (an update) lets a running Land finish; a leftover Git lock is removed only when no
// Git command runs there; a Keep it blocked is finished when asked.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "@mythra/git/testing";
import type { Item, LandMine, LandPreview, LandRecord, ThreadSnapshot } from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { fakeGh } from "../dev/fake-gh.ts";
import { FeatureHarness, type HarnessOptions, principal, until } from "./test-harness.ts";

let h: FeatureHarness;

afterEach(async () => {
  await h?.close();
});

const slash = (p: string) => p.replaceAll("\\", "/");

/** One turn that waits for an approval, so the test makes the agent's edits meanwhile. */
const editing: NonNullable<HarnessOptions["claude"]> = {
  turns: [
    {
      steps: [
        { op: "approval", id: "a1", title: "Edit files?" },
        { op: "text", text: "done" },
      ],
    },
  ],
};

async function start(o: HarnessOptions = {}) {
  h = await FeatureHarness.start({ git: true, claude: editing, ...o });
  return h.project();
}

async function snap(threadId: string): Promise<ThreadSnapshot> {
  return (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
}

/** A worktree attempt whose agent writes `files`, kept: the Receipt's tree, committed. */
async function keptAttempt(
  projectId: string,
  files: Record<string, string>,
  beforeKeep?: (dir: string) => void,
) {
  const { threadId } = await h.ok<{ threadId: string }>("thread.create", {
    projectId,
    binding: { provider: "claude", model: "fake-model", permissionMode: "ask" },
    checkout: { kind: "newWorktree" },
    message: { text: "Change the notes" },
  });
  const req = await until(async () =>
    (await snap(threadId)).requests.find((r) => r.state === "open"),
  );
  const dir = (await snap(threadId)).checkout?.path ?? "";
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  await h.ok(
    "request.answer",
    { requestId: req.id, answer: { kind: "approval", optionId: "allow" } },
    { expectRev: req.rev },
  );
  const receipt = await until(async () => (await snap(threadId)).latestReceipt);
  beforeKeep?.(dir);
  const kept = await h.ok<{ commit: string }>(
    "attempt.keep",
    { threadId, receiptId: receipt.id, message: "Change the notes\n\nKept from the attempt." },
    { expectRev: (await snap(threadId)).thread.rev },
  );
  const branch = (await snap(threadId)).checkout?.branch ?? "";
  return { threadId, dir, branch, kept: kept.commit };
}

const preview = (threadId: string) => h.query<LandPreview>("land.preview", { threadId });

async function land(threadId: string, mode: "merge" | "pr", mine?: LandMine) {
  const p = await preview(threadId);
  const args = { threadId, mode, target: p.target, previewId: p.previewId, mine };
  return h.ok<{ landId: string }>("land.start", args, {
    expectRev: (await snap(threadId)).thread.rev,
  });
}

/** Waits until the thread's Land settles in one of `states`. */
const settled = (threadId: string, ...states: LandRecord["state"][]) =>
  until(async () => {
    const l = (await snap(threadId)).thread.land;
    return l && states.includes(l.state) ? l : null;
  });

const landNotices = async (threadId: string) =>
  (await snap(threadId)).items
    .filter((i): i is Extract<Item, { type: "notice" }> => i.type === "notice")
    .filter((i) => i.notice === "land")
    .map((i) => i.text);

/** Everything Land could change: every ref, both folders' HEAD, index and status. */
function gitState(project: string, worktree: string) {
  const one = (dir: string) => ({
    head: git(dir, "rev-parse", "HEAD"),
    index: git(dir, "ls-files", "-s"),
    status: git(dir, "status", "--porcelain", "--untracked-files=all"),
  });
  return {
    refs: git(project, "for-each-ref", "--format=%(refname) %(objectname)"),
    project: one(project),
    worktree: one(worktree),
  };
}

/**
 * An approved check that waits while `hold` exists, fails while `flag` exists and, while `scratch`
 * exists, writes a file.
 */
async function gateCheck(projectId: string) {
  const flag = join(h.root, "fail.flag");
  const scratch = join(h.root, "scratch.flag");
  const hold = join(h.root, "hold.flag");
  const script = join(h.root, "gate.js");
  writeFileSync(
    script,
    [
      "const fs = require('fs');",
      `while (fs.existsSync(${JSON.stringify(hold)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);`,
      `if (fs.existsSync(${JSON.stringify(scratch)})) fs.writeFileSync('scratch.txt', 'left behind\\n');`,
      `process.exit(fs.existsSync(${JSON.stringify(flag)}) ? 1 : 0);`,
    ].join("\n"),
  );
  await h.ok("checks.save", {
    projectId,
    draft: { name: "gate", command: `node "${slash(script)}"`, kind: "candidate" },
  });
  return { flag, scratch, hold };
}

/** A local bare repository behind `https://github.com/acme/web.git` (rewritten when Git connects). */
function bareRemote(): string {
  const bare = join(h.root, "remote.git");
  git(h.root, "init", "-q", "--bare", "-b", "main", bare);
  git(bare, "config", "core.logAllRefUpdates", "always");
  const url = "https://github.com/acme/web.git";
  git(h.projectDir, "remote", "add", "origin", url);
  git(h.projectDir, "config", `url.${slash(bare)}.insteadOf`, url);
  git(h.projectDir, "push", "-q", "-u", "origin", "main");
  return bare;
}

/** GitHub's "Squash and merge", done on the bare remote through a throwaway clone. */
function squashOnRemote(bare: string, branch: string): string {
  const clone = join(h.root, `merge-${randomUUID().slice(0, 8)}`);
  git(h.root, "clone", "-q", bare, clone);
  git(clone, "merge", "-q", "--squash", `origin/${branch}`);
  git(clone, "commit", "-q", "-m", "Change the notes (#1)");
  git(clone, "push", "-q", "origin", "main");
  return git(clone, "rev-parse", "HEAD");
}

describe("Land", () => {
  it("lands on the branch the task started from, whatever is checked out by then", async () => {
    const projectId = await start();
    const a = await keptAttempt(projectId, { "new.txt": "from the attempt\n" });
    git(h.projectDir, "checkout", "-q", "-b", "elsewhere");
    const here = git(h.projectDir, "rev-parse", "HEAD");
    // In the way only if this folder were on main: not a thing to ask about.
    writeFileSync(join(h.projectDir, "new.txt"), "the user's own\n");
    const p = await preview(a.threadId);
    expect(p).toMatchObject({ target: "main", merge: { available: true } });
    expect(p.mine).toBeUndefined();
    await land(a.threadId, "merge");
    await settled(a.threadId, "landed");
    expect(git(h.projectDir, "show", "main:new.txt")).toBe("from the attempt");
    // The folder the user is in, and its branch, didn't move.
    expect(git(h.projectDir, "rev-parse", "elsewhere")).toBe(here);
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
  });

  it("runs the checks first: a failure stops it with main untouched; then it lands and cleans up, though the engine drains", async () => {
    const projectId = await start();
    const a = await keptAttempt(projectId, { "notes.txt": "from the attempt\n" });
    writeFileSync(join(h.projectDir, "main.txt"), "main moved on\n");
    git(h.projectDir, "add", "main.txt");
    git(h.projectDir, "commit", "-q", "-m", "main moves on");
    const main = git(h.projectDir, "rev-parse", "main");
    const { flag, hold } = await gateCheck(projectId);
    writeFileSync(flag, "");

    expect((await preview(a.threadId)).checks).toEqual(["gate"]);
    await land(a.threadId, "merge");
    const failed = await settled(a.threadId, "checksFailed", "failed", "landed");
    expect(failed).toMatchObject({ state: "checksFailed", checks: { total: 1, failed: ["gate"] } });
    expect(git(h.projectDir, "rev-parse", "main")).toBe(main);
    // The checks ran on what would land: main merged into the attempt, which keeps that merge.
    const merge = failed.commit ?? "";
    expect(git(a.dir, "rev-parse", "HEAD")).toBe(merge);
    expect(git(a.dir, "show", "-s", "--format=%P", merge)).toBe(`${main} ${a.kept}`);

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
    expect(git(h.projectDir, "rev-parse", "main")).toBe(merge);
    expect(readFileSync(join(h.projectDir, "notes.txt"), "utf8")).toBe("from the attempt\n");
    expect(git(h.projectDir, "status", "--porcelain")).toBe("");
    expect(existsSync(a.dir)).toBe(false);
    expect(git(h.projectDir, "branch", "--list", a.branch)).toBe("");
    expect((await snap(a.threadId)).checkout?.removedAt).toBeTruthy();
    expect(landed.inventory?.removed.map((e) => e.kind)).toEqual(["worktree", "branch"]);
    expect(landed.inventory?.kept.map((e) => e.kind)).toContain("transcript");
  });

  it("asks before any check runs what to do with your changes in the way; set aside, they come back, landed or not", async () => {
    const lines = (at: number, text: string) =>
      `${["1", "2", "3", "4", "5", "6", "7"].with(at, text).join("\n")}\n`;
    const projectId = await start({ files: { "list.txt": lines(0, "1"), "other.txt": "other\n" } });
    const a = await keptAttempt(projectId, { "list.txt": lines(0, "agent") });
    const { hold } = await gateCheck(projectId);
    const file = join(h.projectDir, "list.txt");
    writeFileSync(file, lines(6, "me"));
    writeFileSync(join(h.projectDir, "other.txt"), "mine\n");
    const status = () => git(h.projectDir, "status", "--porcelain");
    const before = status();

    expect((await preview(a.threadId)).mine).toEqual({
      files: [{ path: "list.txt", kind: "edited" }],
      commit: { available: true, reason: null },
      others: { count: 1, paths: ["other.txt"] },
    });
    await expect(land(a.threadId, "merge")).rejects.toThrow(/list\.txt/);
    expect((await snap(a.threadId)).thread.land).toBeUndefined();

    // Main moves while the checks run, so it doesn't land: nothing of the user's is any different.
    writeFileSync(hold, "");
    await land(a.threadId, "merge", { as: "setAside" });
    await until(async () => (await h.engine.activity()).runningChecks > 0);
    expect(readFileSync(file, "utf8")).toBe(lines(6, "me"));
    git(h.projectDir, "commit", "-q", "--allow-empty", "-m", "something else");
    rmSync(hold);
    expect((await settled(a.threadId, "failed", "landed")).state).toBe("failed");
    expect(readFileSync(file, "utf8")).toBe(lines(6, "me"));
    expect(status()).toBe(before);

    await land(a.threadId, "merge", { as: "setAside" });
    const landed = await settled(a.threadId, "failed", "landed");
    expect(landed.state).toBe("landed");
    expect(landed.setAside).toBeUndefined();
    expect(readFileSync(file, "utf8")).toBe(lines(6, "me").replace("1", "agent"));
    expect(status()).toBe(before);
    expect(git(h.projectDir, "stash", "list")).toBe("");
    expect((await landNotices(a.threadId)).at(-1)).toMatch(/Your changes to list\.txt are back\.$/);
  });

  it("commits your changes in the way, and only those, then lands on top of them", async () => {
    const projectId = await start({ files: { "a.txt": "a\n", "b.txt": "b\n" } });
    const a = await keptAttempt(projectId, { "a.txt": "agent\n", "new.txt": "same\n" });
    writeFileSync(join(h.projectDir, "new.txt"), "same\n");
    writeFileSync(join(h.projectDir, "b.txt"), "mine\n");
    expect((await preview(a.threadId)).mine?.files).toEqual([
      { path: "new.txt", kind: "untracked" },
    ]);
    await land(a.threadId, "merge", { as: "commit", message: "My new file" });
    const landed = await settled(a.threadId, "failed", "conflict", "landed");
    expect(landed).toMatchObject({
      state: "landed",
      mineCommit: { state: "done", files: ["new.txt"] },
    });
    const mine = landed.mineCommit?.commit ?? "";
    expect(git(h.projectDir, "show", "--format=%s", "--name-only", mine)).toBe(
      "My new file\n\nnew.txt",
    );
    expect(git(h.projectDir, "log", "--format=%H", "main").split("\n")).toContain(mine);
    expect(git(h.projectDir, "status", "--porcelain")).toBe("M b.txt");
  });

  it("keeps your file in the stash when it no longer fits, and puts it back with both versions when asked", async () => {
    const projectId = await start();
    const { threadId } = await keptAttempt(projectId, { "new.txt": "from the attempt\n" });
    const file = join(h.projectDir, "new.txt");
    writeFileSync(file, "mine\n");
    await land(threadId, "merge", { as: "setAside" });
    const landed = await settled(threadId, "failed", "landed");
    const [kept] = landed.setAside ?? [];
    expect(landed.state).toBe("landed");
    expect(kept).toMatchObject({ files: ["new.txt"], state: "kept" });
    expect(readFileSync(file, "utf8")).toBe("from the attempt\n");
    const stash = kept?.stash ?? "";
    expect(git(h.projectDir, "show", `${stash}^3:new.txt`)).toBe("mine");
    expect(git(h.projectDir, "stash", "list", "--format=%H %gs")).toBe(`${stash} ${kept?.name}`);

    writeFileSync(file, "newer\n");
    const again = () => h.dispatch("land.putBack", { threadId, stash });
    expect(await again()).toMatchObject({ ok: false, error: { data: { code: "INVALID_STATE" } } });
    expect(readFileSync(file, "utf8")).toBe("newer\n");
    git(h.projectDir, "checkout", "--", "new.txt");
    expect(await again()).toMatchObject({ ok: true });
    expect(readFileSync(file, "utf8")).toMatch(/from the attempt\n=+\nmine\n/);
    expect((await snap(threadId)).thread.land?.setAside).toMatchObject([{ state: "marked" }]);
    expect(git(h.projectDir, "stash", "list", "--format=%H")).toBe(stash);
  });

  it("stops on a lock a dead Git left, which goes when asked, but never while a Git runs there; then it lands", async () => {
    const projectId = await start();
    const { threadId } = await keptAttempt(projectId, { "notes.txt": "from the attempt\n" });
    const lock = join(h.projectDir, ".git", "index.lock");
    writeFileSync(lock, "");
    // Older than any Git command this computer happens to run meanwhile.
    utimesSync(lock, new Date(0), new Date(0));
    await land(threadId, "merge");
    const stopped = await settled(threadId, "failed", "landed");
    expect(stopped).toMatchObject({ state: "failed", lock: slash(lock) });
    const offers = async () =>
      (await snap(threadId)).items.filter((i) => i.type === "notice" && i.lock !== undefined);
    expect(await offers()).toHaveLength(1);

    const remove = () => h.dispatch("git.removeLock", { threadId, lock: stopped.lock });
    const running = spawn("git", ["-C", h.projectDir, "cat-file", "--batch"], { stdio: "pipe" });
    const refused = await remove();
    running.stdin.end();
    await new Promise((done) => running.once("close", done));
    expect(refused).toMatchObject({ ok: false, error: { data: { code: "INVALID_STATE" } } });
    expect(existsSync(lock)).toBe(true);

    expect(await remove()).toMatchObject({ ok: true });
    expect(existsSync(lock)).toBe(false);
    expect((await snap(threadId)).thread.land?.lock).toBeUndefined();
    expect(await offers()).toEqual([]);
    await land(threadId, "merge");
    expect((await settled(threadId, "failed", "landed")).state).toBe("landed");
  });

  it("finishes a Keep whose index a lock blocked, once asked, so a commit no longer undoes the kept work", async () => {
    const projectId = await start();
    let lock = "";
    const { threadId, dir, kept } = await keptAttempt(
      projectId,
      { "notes.txt": "from the attempt\n", "README.md": "kept\n" },
      (dir) => {
        // The agent had staged a version it then changed: neither what was there before nor what's kept.
        writeFileSync(join(dir, "README.md"), "half done\n");
        git(dir, "add", "README.md");
        writeFileSync(join(dir, "README.md"), "kept\n");
        lock = git(dir, "rev-parse", "--path-format=absolute", "--git-path", "index.lock");
        writeFileSync(lock, "");
        utimesSync(lock, new Date(0), new Date(0));
      },
    );
    const notices = async () =>
      (await snap(threadId)).items.filter((i) => i.type === "notice" && i.unfinishedKeep);
    const [item] = await notices();
    expect(item).toMatchObject({ lock, unfinishedKeep: { commit: kept } });
    // What a plain commit would undo.
    expect(git(dir, "diff", "--cached", "--name-status")).toBe("M\tREADME.md\nM\tnotes.txt");

    // Removing the lock only makes it possible.
    await h.ok("git.removeLock", { threadId, lock });
    const [waiting] = await notices();
    expect(waiting).toMatchObject({ id: item?.id, unfinishedKeep: { commit: kept } });
    expect(waiting).not.toHaveProperty("lock");

    const finish = () => h.dispatch("attempt.finishKeep", { threadId, itemId: item?.id });
    git(dir, "update-ref", "--no-deref", "HEAD", "HEAD~1");
    const elsewhere = git(dir, "ls-files", "-s");
    expect(await finish()).toMatchObject({
      ok: false,
      error: { data: { code: "INVALID_STATE", details: { state: "headMoved" } } },
    });
    expect(git(dir, "ls-files", "-s")).toBe(elsewhere);
    git(dir, "symbolic-ref", "HEAD", `refs/heads/${(await snap(threadId)).checkout?.branch}`);

    expect(await finish()).toMatchObject({ ok: true });
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(git(dir, "rev-parse", "HEAD")).toBe(kept);
    expect(await notices()).toEqual([]);
    expect(await finish()).toMatchObject({ ok: false });
  });

  it("pushes once and opens one pull request for a double click; once squash-merged, main follows and the attempt goes", async () => {
    const dir = join(tmpdir(), `mythra-gh-${randomUUID().slice(0, 8)}`);
    const fake = fakeGh(dir);
    try {
      const projectId = await start({ land: { gh: fake.gh } });
      const bare = bareRemote();
      const a = await keptAttempt(projectId, { "notes.txt": "from the attempt\n" });

      const p = await preview(a.threadId);
      expect(p.pr).toEqual({
        available: true,
        reason: null,
        repo: "acme/web",
        remote: "origin",
        base: "main",
        via: "gh",
      });
      const rev = (await snap(a.threadId)).thread.rev;
      const args = { threadId: a.threadId, mode: "pr", target: "main", previewId: p.previewId };
      const click = { id: randomUUID(), expectRev: rev };
      const send = (cmd: { id: string; expectRev: number }) =>
        h.engine.dispatch(principal, { method: "land.start", params: { cmd, args } });
      // The click, its resend, and a second click from another window, all at once.
      const [first, again, other] = await Promise.all([
        send(click),
        send(click),
        send({ id: randomUUID(), expectRev: rev }),
      ]);
      type Reply = typeof first;
      const outcome = (r: Reply) =>
        r.ok
          ? (r.result as { result: { landId: string } }).result.landId
          : (r.error.data as { code: string }).code;
      // The resend gets the click's own answer; exactly one of the two clicks starts a Land.
      expect(outcome(again)).toBe(outcome(first));
      expect([first, other].filter((r) => r.ok)).toHaveLength(1);

      const open = await settled(a.threadId, "prOpen", "failed", "conflict", "checksFailed");
      expect(open.pr).toMatchObject({
        state: "open",
        number: 1,
        url: "https://github.com/acme/web/pull/1",
      });
      expect(
        git(bare, "reflog", "show", "--format=%H", `refs/heads/${a.branch}`).split("\n"),
      ).toEqual([a.kept]);
      expect(fake.calls().filter((c) => c.startsWith("pr create"))).toHaveLength(1);
      expect((await snap(a.threadId)).checkout?.lease.state).toBe("free");

      // Still open: a look changes nothing.
      const rev2 = (await snap(a.threadId)).thread.rev;
      expect(await h.ok("land.refresh", { threadId: a.threadId }, { expectRev: rev2 })).toEqual({
        state: "prOpen",
      });

      const squashed = squashOnRemote(bare, a.branch);
      fake.merge(1);
      const r = await h.ok("land.refresh", { threadId: a.threadId });
      expect(r).toEqual({ state: "landed" });
      const landed = (await snap(a.threadId)).thread.land;
      expect(landed?.baseUpdate?.state).toBe("updated");
      expect(git(h.projectDir, "rev-parse", "main")).toBe(squashed);
      expect(readFileSync(join(h.projectDir, "notes.txt"), "utf8")).toBe("from the attempt\n");
      expect(existsSync(a.dir)).toBe(false);
      expect(git(h.projectDir, "branch", "--list", a.branch)).toBe("");
      expect(landed?.inventory?.removed.map((e) => e.kind)).toEqual(["worktree", "branch"]);
      expect(landed?.inventory?.kept.map((e) => e.label)).toContain(`origin/${a.branch}`);
      expect(fake.calls().filter((c) => c.startsWith("pr create"))).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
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
});
