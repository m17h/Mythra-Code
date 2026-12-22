// A crash between two writes about a sub-agent (lifecycle.md §10.4, C9; subagents.md §4.6). The turn
// that ends, the task that follows it, the wake that claims the result, the approval of a paid
// launch and the run it starts are each a commit of their own, so what one left for the next must
// be picked up by the next start, or it's lost. The engine is halted as the first one commits.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DeskEntry, SnapshotOf } from "@mythra/protocol";
import type { FakeScript, McpServerConfig } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { call, McpFixture, until } from "./testing.ts";

const waits: FakeScript = {
  turns: [{ steps: [{ op: "waitSteer" }, { op: "end", status: "completed" }] }],
};
/** Works until steered, then answers and completes. */
const worker: FakeScript = {
  turns: [
    {
      steps: [
        { op: "waitSteer" },
        { op: "text", text: "found 3 bugs" },
        { op: "end", status: "completed" },
      ],
    },
  ],
};
const paid: FakeScript = { ...worker, session: { billing: "apiKey", authLabel: "API key" } };

type Op = Parameters<Parameters<McpFixture["crashOn"]>[1]>[0];
type SubAgent = { taskId: string; childThreadId: string };

let f: McpFixture;
afterEach(async () => {
  await f?.close();
});

/** The engine wrote a row of this type with these values. */
const wrote = (type: string, values: Record<string, string>) => (op: Op) => {
  if (op.op !== "upsert" || op.ref.type !== type) return false;
  const v = op.value as Record<string, unknown>;
  return Object.entries(values).every(([k, x]) => v[k] === x);
};

async function delegate(server: McpServerConfig, isolation = "shared"): Promise<SubAgent> {
  const d = await call<SubAgent>(await f.client(server), "mythra_delegate", {
    task: "Review notes.txt",
    target: { providerId: "claude" },
    isolation,
  });
  expect(d.isError, JSON.stringify(d.body)).toBe(false);
  return d.body;
}

const running = (threadId: string) =>
  until(async () => (await f.thread(threadId)).turns.find((t) => t.status === "running"));

async function steer(threadId: string): Promise<void> {
  const turn = await running(threadId);
  await f.ok("turn.steer", { threadId, turnId: turn.id, input: { text: "wrap up" } });
}

const taskOf = async (s: SubAgent) =>
  (await f.thread(s.childThreadId)).parent as { status: string } | null;

/** What the Desk says is held for the user on this thread. */
const heldOn = async (threadId: string): Promise<string | undefined> =>
  ((await f.engine.snapshot("desk", {})).snapshot as SnapshotOf<"desk">).entries.find(
    (e: DeskEntry) => e.threadId === threadId && e.kind === "childResultsHeld",
  )?.detail;

const launchRequest = (threadId: string) =>
  until(async () => (await f.thread(threadId)).requests.find((r) => r.kind === "childLaunch"));

const approve = (r: { id: string; rev: number }) =>
  f.ok(
    "request.answer",
    { requestId: r.id, answer: { kind: "childLaunch", approve: true } },
    r.rev,
  );

describe("a crash between two writes about a sub-agent", () => {
  it.each([
    ["its turn had ended and its task hadn't heard", wrote("turn", { status: "completed" })],
    [
      "its result was recorded and no wake had claimed it",
      wrote("childTask", { status: "completed" }),
    ],
  ])("%s: completed, its result held for the user", async (_, seen) => {
    f = await McpFixture.start({ parent: waits, child: worker });
    const parent = await f.parentRunning();
    const child = await delegate(parent.server);
    await f.crashOn(child.childThreadId, seen, () => steer(child.childThreadId));
    expect(await taskOf(child)).toMatchObject({
      status: "completed",
      result: { summary: "found 3 bugs" },
    });
    expect(await heldOn(parent.threadId)).toMatch(/^1 sub-agent result is held/);
  });

  it("its result was being steered into the parent's turn: held, as it may not have arrived", async () => {
    f = await McpFixture.start({ parent: waits, child: worker });
    const parent = await f.parentRunning();
    const child = await delegate(parent.server);
    const steered = wrote("item", { type: "user", origin: "childWake" });
    await f.crashOn(parent.threadId, steered, () => steer(child.childThreadId));
    expect(await heldOn(parent.threadId)).toMatch(/^1 sub-agent result is held/);
  });

  it("the parent's run for its result had been created: that run gives it, and nothing else", async () => {
    f = await McpFixture.start({ parent: waits, child: worker });
    const parent = await f.parentRunning();
    const child = await delegate(parent.server);
    await steer(parent.threadId);
    await until(async () => (await f.thread(parent.threadId)).thread.activeTurnId === null);
    const created = wrote("turn", { origin: "childWake" });
    await f.crashOn(parent.threadId, created, () => steer(child.childThreadId));
    const { thread, turns } = await f.thread(parent.threadId);
    expect(turns.at(-1)).toMatchObject({ origin: "childWake", status: "queued" });
    expect(thread.hold).toMatchObject({ reason: "engineRestart" });
    expect(await heldOn(parent.threadId)).toBeUndefined();
  });

  it("a launched thread had finished and no wake had claimed its follow-up: held for the user", async () => {
    f = await McpFixture.start({ parent: waits, child: worker });
    const parent = await f.parentRunning();
    const l = await call<{ threadId: string }>(
      await f.client(parent.server),
      "mythra_thread_launch",
      {
        brief: "Fix the bugs",
        target: { providerId: "claude" },
      },
    );
    expect(l.isError).toBe(false);
    // They share the project's folder, so the launched one starts when its launcher is done.
    await steer(parent.threadId);
    await f.crashOn(parent.threadId, wrote("followUp", { status: "fired" }), () =>
      steer(l.body.threadId),
    );
    expect(await heldOn(parent.threadId)).toMatch(/^1 follow-up is held/);
  });

  it("a paid launch waited for its approval: it still does, and starts once approved", async () => {
    const limits = { paidLaunch: "confirm" } as const;
    f = await McpFixture.start({ parent: waits, child: paid, limits, git: true });
    const parent = await f.parentRunning();
    const child = await delegate(parent.server, "worktree");
    await launchRequest(parent.threadId);
    await f.crashAndRestart();
    expect(await taskOf(child)).toMatchObject({ status: "awaitingLaunchApproval" });
    // Its worktree is made when it's approved, from the parent's files as they are then.
    writeFileSync(join(f.projectDir, "notes.txt"), "after the restart\n");
    await approve(await launchRequest(parent.threadId));
    await running(child.childThreadId);
    const { checkout } = await f.thread(child.childThreadId);
    const notes = readFileSync(join(checkout?.path ?? "", "notes.txt"), "utf8");
    expect(notes.trim()).toBe("after the restart");
    expect(f.childServers).toHaveLength(1);
  });

  it("a paid launch was approved and hadn't started: held, and sent once released", async () => {
    f = await McpFixture.start({ parent: waits, child: paid, limits: { paidLaunch: "confirm" } });
    const parent = await f.parentRunning();
    const child = await delegate(parent.server);
    const request = await launchRequest(parent.threadId);
    await f.crashOn(parent.threadId, wrote("request", { state: "answered" }), () =>
      approve(request),
    );
    expect(await taskOf(child)).toMatchObject({ status: "queued" });
    const { childThreadId: threadId } = child;
    const { thread, turns } = await f.thread(threadId);
    expect(thread.hold).toMatchObject({ reason: "engineRestart" });
    expect(turns).toMatchObject([{ status: "queued", delivery: "notSent" }]);
    await f.ok("thread.releaseHold", { threadId }, thread.rev);
    await steer(threadId);
    await until(async () => (await taskOf(child))?.status === "completed");
    expect(f.childServers).toHaveLength(1);
  });
});
