// Agents across threads and how many sub-agents work at once (PLAN I2, I3, I6; decisions/0022): a
// real engine, the scripted fake provider, and the official MCP SDK client as each agent.
import type { SettingsPatch } from "@mythra/protocol";
import type {
  DelegateTargets,
  LaunchView,
  TaskView,
  ThreadFindOutcome,
} from "@mythra/protocol/mcp";
import type { FakeScript } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { BINDING, call, McpFixture, until } from "./testing.ts";

/** Works until it's steered, then answers. */
const worker: FakeScript = {
  turns: [
    {
      steps: [
        { op: "waitSteer" },
        { op: "text", text: "the venue is booked" },
        { op: "end", status: "completed" },
      ],
    },
  ],
};
const target = { providerId: "claude" };

let f: McpFixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

const statusOf = async (fx: McpFixture, threadId: string) =>
  (await fx.thread(threadId)).turns.at(-1)?.status;
const running = (fx: McpFixture, threadId: string) =>
  until(async () => (await statusOf(fx, threadId)) === "running");

async function limitTo(fx: McpFixture, subagentsAtOnce: SettingsPatch["subagentsAtOnce"]) {
  const row = await fx.engine.store.get<{ rev: number }>("SELECT rev FROM settings WHERE id = 1");
  await fx.ok("settings.update", { patch: { subagentsAtOnce } }, row?.rev ?? 0);
}

async function finish(fx: McpFixture, threadId: string) {
  const turnId = (await fx.thread(threadId)).turns.at(-1)?.id;
  await fx.ok("turn.steer", { threadId, turnId, input: { text: "go on" } });
  await until(async () => (await statusOf(fx, threadId)) === "completed");
}

it("queues sub-agents past the limits, in a thread and on the computer, and starts them in turn", async () => {
  f = await McpFixture.start({ parent: worker, child: worker });
  const fx = f;
  await limitTo(f, { perThread: 1, machine: 2 });
  const parent = await f.parentRunning();
  const agent = await f.client(parent.server);
  const delegate = async (by: typeof agent, task: string) =>
    (await call<TaskView>(by, "mythra_delegate", { task, target })).body;

  const a = await delegate(agent, "A");
  await running(fx, a.childThreadId);
  const b = await delegate(agent, "B");
  expect(b).toMatchObject({ status: "queued", waitsFor: { limit: "thread", most: 1 } });
  expect(b.next).toContain("starts by itself");
  expect((await f.thread(b.childThreadId)).turns[0]).toMatchObject({
    status: "queued",
    waitingFor: "agentSlot",
  });
  // The window hears which limit it is, and only while it holds.
  const heldBy = async (t: TaskView) =>
    (await fx.thread(parent.threadId)).children.find((k) => k.id === t.taskId)?.waitsForSlot;
  await fx.engine.settle();
  expect([await heldBy(a), await heldBy(b)]).toEqual([undefined, "thread"]);
  const { limits } = (await call<DelegateTargets>(agent, "mythra_delegate_targets")).body;
  expect(limits).toMatchObject({ activeChildren: 1, queuedChildren: 1, activeOnMachine: 1 });

  // A thread the agent launches isn't a sub-agent, but its own sub-agents count on the computer.
  const args = { brief: "Plan it", target, where: "chat" };
  const l = await call<LaunchView>(agent, "mythra_thread_launch", args);
  await running(fx, l.body.threadId);
  const opened = f.childServers.at(-1);
  const launched = await f.client(await until(() => opened));
  const c = await delegate(launched, "C");
  await running(fx, c.childThreadId);
  await limitTo(f, { perThread: null });
  const d = await delegate(launched, "D");
  expect(d.waitsFor).toEqual({ limit: "machine", most: 2 });

  // The oldest one waiting starts first; nothing at work was stopped.
  await finish(fx, a.childThreadId);
  await running(fx, b.childThreadId);
  await f.engine.settle();
  expect(await statusOf(fx, d.childThreadId)).toBe("queued");
  expect(await heldBy(b)).toBeUndefined();
  await limitTo(f, { machine: null });
  await running(fx, d.childThreadId);
  expect(await statusOf(fx, c.childThreadId)).toBe("running");
});

it("starts a chat that has sub-agents, and finds and reads the user's other threads", async () => {
  f = await McpFixture.start({ parent: worker, child: worker });
  const fx = f;
  const parent = await f.parentRunning();
  const agent = await f.client(parent.server);
  const chat = { brief: "Book a venue for the offsite", title: "Offsite", target, where: "chat" };
  const over = await call(agent, "mythra_thread_launch", { ...chat, access: "full" });
  expect(over).toMatchObject({ isError: true, body: { code: "access_escalation_denied" } });

  const l = await call<LaunchView>(agent, "mythra_thread_launch", chat);
  expect(l.body).toMatchObject({ isolation: "folder", access: "ask" });
  const { threadId } = l.body;
  await running(fx, threadId);
  const made = await f.thread(threadId);
  expect(made.launchedBy?.launcherThreadId).toBe(parent.threadId);
  expect(made.checkout).toMatchObject({ kind: "conversationOnly", path: l.body.checkoutPath });
  expect(made.thread.projectId).not.toBe(f.projectId);

  const launched = await f.client(await until(() => fx.childServers[0]));
  const d = await call<TaskView>(launched, "mythra_delegate", { task: "Compare prices", target });
  await running(fx, d.body.childThreadId);

  // A sub-agent keeps to its own work: it isn't offered the user's threads, and can't read them.
  const child = await f.client(await until(() => fx.childServers[1]));
  const offered = (await child.listTools()).tools.map((t) => t.name);
  expect(offered).not.toContain("mythra_thread_find");
  expect(offered).not.toContain("mythra_thread_launch");
  for (const [tool, args] of [
    ["mythra_thread_find", {}],
    ["mythra_thread_read", { threadId: parent.threadId }],
  ] as const) {
    const r = await call(child, tool, args);
    expect(r, tool).toMatchObject({ isError: true, body: { code: "outside_subtree" } });
  }

  // Another thread, which this agent has nothing to do with.
  await finish(fx, threadId);
  const other = await f.ok<{ threadId: string }>("chat.create", {
    binding: BINDING,
    title: "Groceries",
    message: { text: "Milk, and a cake for the offsite" },
  });
  const find = async (query?: string) =>
    (await call<ThreadFindOutcome>(agent, "mythra_thread_find", query ? { query } : {})).body;
  const both = (await find("offsite")).threads;
  // The title's match first; the one that only said it comes with what it said.
  expect(both.map((t) => t.threadId)).toEqual([threadId, other.threadId]);
  expect(both[1]?.matches[0]?.text).toContain("cake");
  const all = (await find()).threads.map((t) => t.threadId);
  expect(all.sort()).toEqual([threadId, other.threadId].sort());

  const read = (threadIdOrLink: string) =>
    call<{ thread: object }>(agent, "mythra_thread_read", { threadId: threadIdOrLink });
  expect(JSON.stringify((await read(l.body.link)).body)).toContain("the venue is booked");

  // An archived thread isn't listed, but can be read by its ID.
  const { rev } = (await f.thread(threadId)).thread;
  await f.ok("thread.archive", { threadId, archived: true }, rev);
  expect((await find("offsite")).threads.map((t) => t.threadId)).toEqual([other.threadId]);
  expect((await read(threadId)).body.thread).toMatchObject({ archived: true });
});
