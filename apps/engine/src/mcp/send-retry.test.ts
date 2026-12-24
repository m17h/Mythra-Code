// A retried `mythra_thread_send` (the same `clientRequestId`) gets the first call's answer and sends
// nothing, whatever the first call did: steered, queued, or started a run (subagents.md §2.3, F7, F8).
import type { LaunchView, ThreadSendOutcome } from "@mythra/protocol/mcp";
import { type FakeScript, hold, turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { call, McpFixture, until } from "./testing.ts";

const target = { providerId: "claude" };
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A parent at work, and what its agent can do to another thread. */
async function setUp(child: FakeScript) {
  const atWork = hold();
  cleanups.push(atWork.release);
  const f = await McpFixture.start({ parent: { turns: [turn().step(atWork.step).end()] }, child });
  cleanups.push(() => f.close());
  const agent = await f.client((await f.parentRunning()).server);
  const send = (args: { threadId: string; message: string; [k: string]: unknown }) =>
    call<ThreadSendOutcome>(agent, "mythra_thread_send", args);
  /** The runs of a thread, and every message it was given or has queued. */
  const look = async (threadId: string) => {
    const t = await f.thread(threadId);
    const said = t.items.flatMap((i) => (i.type === "user" ? [i.text] : []));
    return { turns: t.turns, queue: t.queue, said };
  };
  const last = (threadId: string, status: string) =>
    until(async () => (await look(threadId)).turns.at(-1)?.status === status);
  return { agent, send, look, last };
}

it("a retry after a steer or a queue sends nothing, also once the run it joined is over", async () => {
  const [first, second] = [hold(), hold()];
  cleanups.push(first.release, second.release);
  const x = await setUp({ turns: [turn().step(first.step).end(), turn().step(second.step).end()] });
  const { body } = await call<{ childThreadId: string }>(x.agent, "mythra_delegate", {
    task: "Long job",
    target,
  });
  const threadId = body.childThreadId;
  await x.last(threadId, "running");
  const run = (await x.look(threadId)).turns[0]?.id;

  // The retry may come while the first call still waits for the provider's answer.
  const steer = { threadId, message: "look at b.txt too", clientRequestId: "m-1" };
  const [steered, meanwhile] = await Promise.all([x.send(steer), x.send(steer)]);
  expect(steered.body).toEqual({ threadId, runId: run, delivery: "steered", steerRead: true });
  expect(meanwhile).toEqual(steered);

  const queue = { threadId, message: "then c.txt", mode: "queue", clientRequestId: "m-2" };
  const queued = await x.send(queue);
  const entries = (await x.look(threadId)).queue.map((q) => q.id);
  expect(queued.body).toEqual({ threadId, runId: entries[0], delivery: "queued" });
  expect(await x.send(queue)).toEqual(queued);
  expect((await x.look(threadId)).queue.map((q) => q.id)).toEqual(entries);

  // The queued message has its own run now.
  first.release();
  await until(async () => (await x.look(threadId)).turns.length === 2);
  await x.last(threadId, "running");
  expect(await x.send(steer)).toEqual(steered);
  expect(await x.send(queue)).toEqual(queued);
  const after = await x.look(threadId);
  expect(after.said).toEqual(["Long job", steer.message, queue.message]);
  expect([after.turns.length, after.queue]).toEqual([2, []]);

  const other = await x.send({ ...steer, message: "something else" });
  expect(other).toMatchObject({ isError: true, body: { code: "idempotency_conflict" } });
});

const quickThenBusy: FakeScript = {
  turns: [turn().text("done").end(), { steps: [{ op: "waitSteer" }] }],
};

it("a retry after a message that started a sub-agent's next run gives that run", async () => {
  const x = await setUp(quickThenBusy);
  const d = await call<{ childThreadId: string }>(x.agent, "mythra_delegate", {
    task: "Quick job",
    target,
    mode: "wait",
  });
  const threadId = d.body.childThreadId;
  const args = { threadId, message: "one more", clientRequestId: "m-1" };
  const first = await x.send(args);
  await x.last(threadId, "running");
  const { turns } = await x.look(threadId);
  expect(first.body).toMatchObject({ delivery: "started", runId: turns[1]?.id });
  expect(first.body.taskId).toMatch(/^dlg_/);
  expect(await x.send(args)).toEqual(first);
  expect((await x.look(threadId)).said).toEqual(["Quick job", "one more"]);
});

it("a retry after a message that started a launched thread's next run gives that run", async () => {
  const x = await setUp(quickThenBusy);
  const l = await call<LaunchView>(x.agent, "mythra_thread_launch", {
    brief: "Quick job",
    target,
    where: "chat",
    followUp: { when: "none" },
  });
  const { threadId } = l.body;
  await x.last(threadId, "completed");
  const args = { threadId, message: "one more", clientRequestId: "m-1" };
  const first = await x.send(args);
  await x.last(threadId, "running");
  const { turns } = await x.look(threadId);
  expect(first.body).toEqual({ threadId, runId: turns[1]?.id, delivery: "started" });
  expect(await x.send(args)).toEqual(first);
  expect((await x.look(threadId)).said).toEqual(["Quick job", "one more"]);
});
