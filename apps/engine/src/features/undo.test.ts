// Undo this turn (PLAN M3.28, decisions/0010), through `dispatch` with the fake provider and a temp
// Git repository. Each test guards a rule the item names: undoing a turn undoes every later turn's
// changes too; files changed by hand are kept, or replaced only with a warning and a backup Redo
// brings back, never silently; nothing is restored while a turn, checks or a Run session runs, or
// once the files changed after the preview; HEAD and Git's index are never touched. A sub-agent
// still at work in the shared checkout: `mcp/lease-group.test.ts` (M3.31).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, initRepo, tipOf } from "@mythra/git/testing";
import type { Item, ThreadSnapshot, Turn, UndoPreview } from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, type HarnessOptions, until } from "./test-harness.ts";

let h: FeatureHarness;

afterEach(async () => {
  await h?.close();
});

/** A turn that waits for an approval, so the test can make the agent's edits meanwhile. */
const editing = (id: string) => ({
  steps: [
    { op: "approval" as const, id, title: "Edit files?" },
    { op: "text" as const, text: "done" },
  ],
});

async function start(turns: number, o: HarnessOptions = {}) {
  const script = { turns: Array.from({ length: turns }, (_, i) => editing(`a${i}`)) };
  h = await FeatureHarness.start({ git: true, claude: script, ...o });
  return h.project();
}

async function snap(threadId: string): Promise<ThreadSnapshot> {
  return (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
}

const file = (name: string) => join(h.projectDir, name);
const read = (name: string) => (existsSync(file(name)) ? readFileSync(file(name), "utf8") : null);
const write = (files: Record<string, string | null>) => {
  for (const [name, text] of Object.entries(files)) {
    if (text === null) rmSync(file(name));
    else writeFileSync(file(name), text);
  }
};

/**
 * Answers the turn's approval after making `edits` as the agent, and waits for the turn's receipt. It
 * comes after the end and moves the thread's revision, so an undo asked for before it can conflict.
 */
async function agentTurn(threadId: string, edits: Record<string, string | null>): Promise<Turn> {
  const req = await until(async () =>
    (await snap(threadId)).requests.find((r) => r.state === "open"),
  );
  write(edits);
  await h.ok(
    "request.answer",
    { requestId: req.id, answer: { kind: "approval", optionId: "allow" } },
    { expectRev: req.rev },
  );
  return until(async () => {
    const { turns, latestReceipt } = await snap(threadId);
    const t = turns.find((x) => x.id === req.turnId);
    return t?.endSnapshotId && latestReceipt?.turnId === t.id ? t : null;
  });
}

const preview = (threadId: string, turnId: string) =>
  h.query<UndoPreview>("undo.preview", { threadId, turnId });

async function call(method: "turn.undo" | "turn.redo", args: Record<string, string>) {
  const rev = (await snap(args.threadId as string)).thread.rev;
  return h.dispatch(method, args, { expectRev: rev });
}

const failure = (r: Awaited<ReturnType<FeatureHarness["dispatch"]>>) =>
  r.ok ? "ok" : (r.error.data as { code: string; details?: unknown });

const undoNotices = async (threadId: string) =>
  (await snap(threadId)).items.filter(
    (i): i is Extract<Item, { type: "notice" }> => i.type === "notice" && i.notice === "undo",
  );

describe("what undo can't restore", () => {
  it("says once in the thread that a turn's snapshots failed, and why; the next turn is as before", async () => {
    const projectId = await start(2);
    const away = join(h.root, "away.git");
    renameSync(file(".git"), away);
    const { threadId } = await h.thread(projectId, "claude", "Write the plan");
    const allow = async (edits: Record<string, string>) => {
      const req = await until(async () =>
        (await snap(threadId)).requests.find((r) => r.state === "open"),
      );
      write(edits);
      const answer = { kind: "approval", optionId: "allow" };
      await h.ok("request.answer", { requestId: req.id, answer }, { expectRev: req.rev });
      return until(async () => {
        const t = (await snap(threadId)).turns.find((x) => x.id === req.turnId);
        return t?.status === "completed" ? t : null;
      });
    };
    const failed = async () =>
      (await snap(threadId)).items.flatMap((i) =>
        i.type === "notice" && i.notice === "snapshotFailed" ? [i] : [],
      );
    const first = await allow({ "plan.md": "v1\n" });
    // Both snapshots failed.
    expect([first.startSnapshotId, first.endSnapshotId]).toEqual([undefined, undefined]);
    expect(await failed()).toMatchObject([
      { turnId: first.id, text: expect.stringContaining("isn't a Git repository anymore") },
    ]);

    renameSync(away, file(".git"));
    await h.ok("turn.send", { threadId, input: { text: "Refine it" } });
    const second = await allow({ "plan.md": "v2\n" });
    expect((await preview(threadId, second.id)).files.map((f) => f.path)).toEqual(["plan.md"]);
    expect(await failed()).toHaveLength(1);
  });

  // quirk: PLATFORM-065
  it("names on the Receipt the repository in the project that the turn changed, and only then", async () => {
    const projectId = await start(2);
    mkdirSync(file("vendor"));
    writeFileSync(file("vendor/lib.txt"), "one\n");
    initRepo(file("vendor"));
    const { threadId } = await h.thread(projectId, "claude", "Fix the library");
    await agentTurn(threadId, { "vendor/lib.txt": "two\n" });
    expect((await snap(threadId)).latestReceipt?.nestedRepos).toEqual(["vendor"]);
    await h.ok("turn.send", { threadId, input: { text: "Now the notes" } });
    await agentTurn(threadId, { "notes.txt": "changed\n" });
    expect((await snap(threadId)).latestReceipt?.nestedRepos).toBeUndefined();
  });
});

describe("undo this turn", () => {
  it("undoes a turn and every later one, keeps hand edits, warns about one it replaces, and redoes", async () => {
    const projectId = await start(2);
    const head = tipOf(h.projectDir);
    const { threadId } = await h.thread(projectId, "claude", "Write the plan");
    const first = await agentTurn(threadId, { "notes.txt": "turn one\n", "plan.md": "plan v1\n" });
    // By hand between the turns: a new file of the user's own, and an edit to the agent's plan.
    write({ "mine.txt": "by hand\n", "plan.md": "plan v1, with my note\n" });
    await h.ok("turn.send", { threadId, input: { text: "Refine it" } });
    await agentTurn(threadId, { "plan.md": "plan v2\n", "extra.txt": "turn two\n" });

    const p = await preview(threadId, first.id);
    expect(p).toMatchObject({ laterTurns: 1, edited: 1, totalKept: 1, kept: ["mine.txt"] });
    expect(p.files).toEqual([
      { path: "plan.md", change: "remove", edited: true, staged: false },
      { path: "extra.txt", change: "remove", edited: false, staged: false },
      { path: "notes.txt", change: "revert", edited: false, staged: false },
    ]);
    expect(p.blocked).toBeNull();

    const undone = await call("turn.undo", { threadId, turnId: first.id, previewId: p.previewId });
    expect(failure(undone)).toBe("ok");
    expect([read("notes.txt"), read("plan.md"), read("extra.txt")]).toEqual([
      "hello\n",
      null,
      null,
    ]);
    expect(read("mine.txt")).toBe("by hand\n");
    expect(tipOf(h.projectDir)).toBe(head);
    expect(git(h.projectDir, "status", "--porcelain")).toBe("?? mine.txt");
    const [notice] = await undoNotices(threadId);
    expect(notice?.undo).toMatchObject({ turnId: first.id, state: "done" });
    expect(notice?.text).toMatch(/^Undid “Write the plan” and the 1 turn after it: 3 files/);

    // Redo puts back everything undo replaced, the hand edit's later version included.
    expect(failure(await call("turn.redo", { threadId, itemId: notice?.id as string }))).toBe("ok");
    expect([read("notes.txt"), read("plan.md"), read("extra.txt")]).toEqual([
      "turn one\n",
      "plan v2\n",
      "turn two\n",
    ]);
    expect(read("mine.txt")).toBe("by hand\n");
    expect((await undoNotices(threadId))[0]?.undo?.state).toBe("redone");
  });

  it("leaves what's left to keep and land: the Receipt from before the undone turn, and its commit", async () => {
    const projectId = await start(3);
    const { threadId } = await h.thread(projectId, "claude", "Add one");
    const keep = async (receiptId: string) => {
      const args = { threadId, receiptId, message: "Keep" };
      return h.dispatch("attempt.keep", args, { expectRev: (await snap(threadId)).thread.rev });
    };
    const undo = async (turnId: string) => {
      const { previewId } = await preview(threadId, turnId);
      expect(failure(await call("turn.undo", { threadId, turnId, previewId }))).toBe("ok");
    };
    /** The file each turn's Receipt adds, for the thread's latest, and where its review stands. */
    const stands = async () => {
      const { thread, latestReceipt } = await snap(threadId);
      expect(latestReceipt?.id).toBe(thread.latestReceiptId);
      return `${latestReceipt?.files.at(-1)?.path} ${thread.review}`;
    };
    await agentTurn(threadId, { "1.txt": "one\n" });
    await h.ok("turn.send", { threadId, input: { text: "Add two" } });
    const second = await agentTurn(threadId, { "2.txt": "two\n" });
    await undo(second.id);
    expect(await stands()).toBe("1.txt unreviewed");
    const notice = (await undoNotices(threadId)).at(-1);
    expect(failure(await call("turn.redo", { threadId, itemId: notice?.id as string }))).toBe("ok");
    expect(await stands()).toBe("2.txt unreviewed");

    await undo(second.id);
    const { latestReceipt } = await snap(threadId);
    expect(failure(await keep(latestReceipt?.id as string))).toBe("ok");
    expect(git(h.projectDir, "show", "--format=", "--name-only", "HEAD")).toBe("1.txt");

    // Undone back to the kept commit, it's kept still, and not on the Receipt of the turn undone before.
    await h.ok("turn.send", { threadId, input: { text: "Add three" } });
    const third = await agentTurn(threadId, { "3.txt": "three\n" });
    expect(await stands()).toBe("3.txt unreviewed");
    await undo(third.id);
    expect(await stands()).toBe("1.txt kept");
    expect(git(h.projectDir, "status", "--porcelain")).toBe("");
  });

  // quirk: GIT-054
  it("Keep refuses while the agent's merge has conflicts, or is resolved and not committed", async () => {
    const projectId = await start(2, { files: { "a.txt": "a\n" } });
    git(h.projectDir, "checkout", "-q", "-b", "side");
    write({ "a.txt": "side\n" });
    git(h.projectDir, "commit", "-q", "-am", "side");
    git(h.projectDir, "checkout", "-q", "main");
    write({ "a.txt": "main\n" });
    git(h.projectDir, "commit", "-q", "-am", "main");
    const head = tipOf(h.projectDir);
    const { threadId } = await h.thread(projectId, "claude", "Merge side");
    const kept = async () => {
      const { thread, latestReceipt } = await snap(threadId);
      const args = { threadId, receiptId: latestReceipt?.id, message: "Merge" };
      return h.dispatch("attempt.keep", args, { expectRev: thread.rev });
    };
    await until(async () => (await snap(threadId)).requests.find((r) => r.state === "open"));
    expect(() => git(h.projectDir, "merge", "side")).toThrow();
    await agentTurn(threadId, {});
    expect(await kept()).toMatchObject({ error: { message: expect.stringMatching(/a\.txt/) } });
    await h.ok("turn.send", { threadId, input: { text: "Resolve it" } });
    await until(async () => (await snap(threadId)).requests.find((r) => r.state === "open"));
    write({ "a.txt": "both\n" });
    git(h.projectDir, "add", "a.txt");
    await agentTurn(threadId, {});
    expect(failure(await kept())).toMatchObject({ details: { state: "unfinished" } });
    expect(tipOf(h.projectDir)).toBe(head);
  });

  // quirk: GIT-056
  it("calls off the merge an undone turn began, so what's left can be kept, and Redo brings it back", async () => {
    const projectId = await start(2, { files: { "a.txt": "a\n", "b.txt": "b\n" } });
    git(h.projectDir, "checkout", "-q", "-b", "side");
    write({ "a.txt": "side\n", "b.txt": "side\n" });
    git(h.projectDir, "commit", "-q", "-am", "side");
    git(h.projectDir, "checkout", "-q", "main");
    write({ "a.txt": "main\n" });
    git(h.projectDir, "commit", "-q", "-am", "main");
    const { threadId } = await h.thread(projectId, "claude", "Add one");
    await agentTurn(threadId, { "1.txt": "one\n" });
    await h.ok("turn.send", { threadId, input: { text: "Merge side" } });
    await until(async () => (await snap(threadId)).requests.find((r) => r.state === "open"));
    expect(() => git(h.projectDir, "merge", "side")).toThrow();
    const turn = await agentTurn(threadId, {});
    const now = () => ({
      status: git(h.projectDir, "status", "--porcelain"),
      merging: read(".git/MERGE_HEAD"),
      message: read(".git/MERGE_MSG"),
      conflict: read("a.txt"),
    });
    const merging = now();
    expect(merging.status).toMatch(/^UU a\.txt\nM {2}b\.txt\n/);

    const undo = async () => {
      const p = await preview(threadId, turn.id);
      expect(p).toMatchObject({ callsOff: "merge", staged: 0, kept: [] });
      const args = { threadId, turnId: turn.id, previewId: p.previewId };
      expect(failure(await call("turn.undo", args))).toBe("ok");
      expect(now()).toMatchObject({ status: "?? 1.txt", merging: null });
      return (await undoNotices(threadId)).at(-1);
    };
    const notice = await undo();
    expect(notice?.text).toContain("The unfinished merge was canceled too.");
    const redo = { threadId, itemId: notice?.id as string };
    expect(failure(await call("turn.redo", redo))).toBe("ok");
    expect(now()).toEqual(merging);

    await undo();
    const { thread, latestReceipt } = await snap(threadId);
    const keep = { threadId, receiptId: latestReceipt?.id, message: "One" };
    const kept = await h.dispatch("attempt.keep", keep, { expectRev: thread.rev });
    expect(failure(kept)).toBe("ok");
    expect(git(h.projectDir, "show", "--format=", "--name-only", "HEAD")).toBe("1.txt");
  });

  // quirk: GIT-056
  it("calls off the rebase an undone turn began, back on its branch, and after Redo it can be finished", async () => {
    const projectId = await start(1, { files: { "a.txt": "a\n" } });
    git(h.projectDir, "checkout", "-q", "-b", "side");
    write({ "a.txt": "side\n" });
    git(h.projectDir, "commit", "-q", "-am", "side");
    git(h.projectDir, "checkout", "-q", "main");
    write({ "a.txt": "main\n" });
    git(h.projectDir, "commit", "-q", "-am", "main");
    git(h.projectDir, "checkout", "-q", "side");
    const { threadId } = await h.thread(projectId, "claude", "Rebase on main");
    await until(async () => (await snap(threadId)).requests.find((r) => r.state === "open"));
    expect(() => git(h.projectDir, "rebase", "main")).toThrow();
    const turn = await agentTurn(threadId, {});
    const now = () => ({
      status: git(h.projectDir, "status", "--porcelain", "--branch"),
      todo: read(".git/rebase-merge/done"),
      conflict: read("a.txt"),
    });
    const rebasing = now();
    expect(rebasing.status).toBe("## HEAD (no branch)\nUU a.txt");

    const p = await preview(threadId, turn.id);
    expect(p).toMatchObject({ callsOff: "rebase", headMoved: false });
    const args = { threadId, turnId: turn.id, previewId: p.previewId };
    expect(failure(await call("turn.undo", args))).toBe("ok");
    expect(now()).toEqual({ status: "## side", todo: null, conflict: "side\n" });

    const redo = { threadId, itemId: (await undoNotices(threadId)).at(-1)?.id as string };
    git(h.projectDir, "checkout", "-q", "--detach");
    expect(failure(await call("turn.redo", redo))).toMatchObject({
      details: { state: "cantRedo" },
    });
    expect(now()).toMatchObject({ todo: null, conflict: "side\n" });
    git(h.projectDir, "checkout", "-q", "side");
    expect(failure(await call("turn.redo", redo))).toBe("ok");
    expect(now()).toEqual(rebasing);
    write({ "a.txt": "both\n" });
    git(h.projectDir, "add", "a.txt");
    git(h.projectDir, "-c", "core.editor=true", "rebase", "--continue");
    expect(git(h.projectDir, "log", "--format=%s", "side")).toMatch(/^side\nmain\n/);
  });

  it("changes nothing once the files moved on: a stale preview, or a redo over newer edits", async () => {
    const projectId = await start(1);
    const { threadId } = await h.thread(projectId, "claude", "Edit the notes");
    const turn = await agentTurn(threadId, { "notes.txt": "the agent's\n" });
    const p = await preview(threadId, turn.id);

    write({ "notes.txt": "saved by hand after the preview\n" });
    const stale = await call("turn.undo", { threadId, turnId: turn.id, previewId: p.previewId });
    expect(failure(stale)).toMatchObject({ code: "STALE_SOURCE", details: { reason: "files" } });
    expect(read("notes.txt")).toBe("saved by hand after the preview\n");
    expect(await undoNotices(threadId)).toEqual([]);

    const fresh = await preview(threadId, turn.id);
    expect(fresh.files).toEqual([
      { path: "notes.txt", change: "revert", edited: true, staged: false },
    ]);
    const args = { threadId, turnId: turn.id, previewId: fresh.previewId };
    expect(failure(await call("turn.undo", args))).toBe("ok");
    expect(read("notes.txt")).toBe("hello\n");

    // Edited again after the undo: Redo would overwrite that, so it refuses and changes nothing.
    write({ "notes.txt": "edited after the undo\n" });
    const [notice] = await undoNotices(threadId);
    const redo = await call("turn.redo", { threadId, itemId: notice?.id as string });
    expect(failure(redo)).toMatchObject({
      code: "INVALID_STATE",
      details: { state: "filesChanged" },
    });
    expect(read("notes.txt")).toBe("edited after the undo\n");
  });

  it("is refused while checks, a Run session or a turn run in the checkout", async () => {
    const files = {
      "serve.js": "setInterval(() => {}, 1000);\n",
      // The check runs until the test lets it finish.
      "slow-check.js":
        "const fs = require('fs');\n" +
        "const t = setInterval(() => { if (fs.existsSync('done.flag')) { clearInterval(t); } }, 20);\n",
    };
    const projectId = await start(2, { files });
    await h.ok("checks.save", {
      projectId,
      draft: { name: "slow", command: "node slow-check.js", kind: "candidate" },
    });
    await h.ok("runConfig.edit", {
      projectId,
      save: [{ name: "App", run: "node serve.js", beforeEachRun: null }],
    });
    const { threadId } = await h.thread(projectId, "claude", "Edit the notes");
    const turn = await agentTurn(threadId, { "notes.txt": "the agent's\n" });
    const refused = async (blocked: UndoPreview["blocked"]) => {
      const p = await preview(threadId, turn.id);
      expect(p.blocked).toBe(blocked);
      const r = await call("turn.undo", { threadId, turnId: turn.id, previewId: p.previewId });
      expect(failure(r)).toMatchObject({ code: "THREAD_BUSY" });
      expect(read("notes.txt")).toBe("the agent's\n");
    };

    await until(async () => (await snap(threadId)).checkRuns.some((c) => c.status === "running"));
    await refused("checks");
    write({ "done.flag": "" });
    await until(async () => (await snap(threadId)).checkRuns.every((c) => c.status === "passed"));

    const { runSessionId } = await h.ok<{ runSessionId: string }>("runSession.start", { threadId });
    await until(async () => (await snap(threadId)).checkout?.lease.shared.runSessions === 1);
    await refused("run");
    await h.ok("runSession.stop", { runSessionId });
    await until(async () => (await snap(threadId)).checkout?.lease.shared.runSessions === 0);

    await h.ok("turn.send", { threadId, input: { text: "And more" } });
    await until(async () => (await snap(threadId)).requests.find((r) => r.state === "open"));
    await refused("turn");
  });
});
