// Undo this turn (PLAN M3.28, decisions/0010), through `dispatch` with the fake provider and a temp
// Git repository. Each test guards a rule the item names: undoing a turn undoes every later turn's
// changes too; files changed by hand are kept, or replaced only with a warning and a backup Redo
// brings back, never silently; nothing is restored while a turn, checks, a Run session or a sub-agent
// in the shared checkout runs, or once the files changed after the preview; HEAD and Git's index are
// never touched.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Item, ThreadSnapshot, Turn, UndoPreview } from "@mythra/protocol";
import type { FakeScript } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { call as callTool, LOCAL, McpFixture } from "../mcp/testing.ts";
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

/** Answers the turn's approval after making `edits` as the agent, and waits until it ended. */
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
    const t = (await snap(threadId)).turns.find((x) => x.id === req.turnId);
    return t?.endSnapshotId ? t : null;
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

describe("undo this turn", () => {
  it("undoes a turn and every later one, keeps hand edits, warns about one it replaces, and redoes", async () => {
    const projectId = await start(2);
    const head = git(h.projectDir, "rev-parse", "HEAD");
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
    expect(git(h.projectDir, "rev-parse", "HEAD")).toBe(head);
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
    const projectId = await start(2);
    write({ "serve.js": "setInterval(() => {}, 1000);\n" });
    // The check runs until the test lets it finish.
    write({
      "slow-check.js":
        "const fs = require('fs');\n" +
        "const t = setInterval(() => { if (fs.existsSync('done.flag')) { clearInterval(t); } }, 20);\n",
    });
    git(h.projectDir, "add", ".");
    git(h.projectDir, "commit", "-q", "-m", "fixtures");
    await h.ok("checks.save", {
      projectId,
      draft: { name: "slow", command: "node slow-check.js", kind: "candidate" },
    });
    await h.ok(
      "runConfig.set",
      { projectId, run: "node serve.js", beforeEachRun: null },
      { expectRev: await h.rev("projects", projectId) },
    );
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

  it("is refused while a sub-agent works in the shared checkout after the parent's turn ended", async () => {
    // Both sides wait for a steer, so the test decides when each turn ends.
    const waits: FakeScript = {
      turns: [{ steps: [{ op: "waitSteer" }, { op: "end", status: "completed" }] }],
    };
    const f = await McpFixture.start({ parent: waits, child: waits, git: true });
    try {
      const parent = await f.parentRunning();
      writeFileSync(join(f.projectDir, "plan.md"), "the parent's plan\n");
      const agent = await f.client(parent.server);
      const d = await callTool<{ childThreadId: string }>(agent, "mythra_delegate", {
        task: "Draft the notes",
        target: { providerId: "claude" },
      });
      expect(d.isError).toBe(false);
      const running = (threadId: string) =>
        until(async () => (await f.thread(threadId)).turns.find((t) => t.status === "running"));
      await running(d.body.childThreadId);
      const turnId = parent.turnId;
      await f.ok("turn.steer", { threadId: parent.threadId, turnId, input: { text: "wrap up" } });
      await until(async () =>
        (await f.thread(parent.threadId)).turns.find((t) => t.id === turnId && t.endSnapshotId),
      );

      const r = await f.engine.dispatch(LOCAL, {
        method: "undo.preview",
        params: { threadId: parent.threadId, turnId },
      });
      const p = (r.ok ? r.result : null) as UndoPreview | null;
      expect(p).toMatchObject({ blocked: "subagent", files: [{ path: "plan.md" }] });
      const rev = (await f.thread(parent.threadId)).thread.rev;
      const undo = await f.engine.dispatch(LOCAL, {
        method: "turn.undo",
        params: {
          cmd: { id: randomUUID(), expectRev: rev },
          args: { threadId: parent.threadId, turnId, previewId: p?.previewId },
        },
      });
      expect(failure(undo)).toMatchObject({ code: "THREAD_BUSY" });
      expect(readFileSync(join(f.projectDir, "plan.md"), "utf8")).toBe("the parent's plan\n");
    } finally {
      await f.close();
    }
  });
});
