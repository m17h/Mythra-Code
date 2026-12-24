// What a sub-agent found reaches its parent once, or waits where the user sees it: never twice, and
// never nowhere (subagents.md §4). Each case here lost a result, sent one twice, or left the thread
// "at work" with nobody working.
import type { DeskEntry, FollowUpPolicy, SnapshotOf } from "@mythra/protocol";
import { type FakeScript, hold, turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { call, McpFixture, until } from "./testing.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A parent and its sub-agent, both at work until the test lets each go on. */
async function atWork(caps?: FakeScript["caps"]) {
  const [parentHold, childHold] = [hold(), hold()];
  cleanups.push(parentHold.release, childHold.release);
  const f = await McpFixture.start({
    parent: {
      turns: [turn().step(parentHold.step).text("Asked.").end()],
      ...(caps ? { caps } : {}),
    },
    child: { turns: [turn().text("Looking.").step(childHold.step).text("Found 3 bugs").end()] },
  });
  cleanups.push(() => f.close());
  const { threadId, turnId, server } = await f.parentRunning();
  const agent = await f.client(server);
  const { body } = await call<{ childThreadId: string }>(agent, "mythra_delegate", {
    task: "Look around",
    target: { providerId: "claude" },
  });
  const child = body.childThreadId;
  await until(async () => (await f.thread(child)).items.some((i) => i.type === "assistant"));
  const task = async () => (await f.thread(child)).parent;
  const held = async () => {
    const { entries } = (await f.engine.snapshot("desk", {})).snapshot as SnapshotOf<"desk">;
    return entries.find((e) => e.threadId === threadId && e.kind === "childResultsHeld")?.detail;
  };
  /** How often the parent was given the result. */
  const given = async () =>
    (await f.thread(threadId)).items.filter((i) => i.type === "user" && i.origin === "childWake")
      .length;
  const idle = () => until(async () => (await f.thread(threadId)).thread.activeTurnId === null);
  return { f, threadId, turnId, child, agent, parentHold, childHold, task, held, given, idle };
}

it("a stopped thread stops showing as at work, however late its sub-agents hear", async () => {
  const x = await atWork();
  const { f, threadId } = x;
  const shown = new Map<string, DeskEntry>();
  const sub = await f.engine.subscribe("desk", {}, { wake: () => {} });
  for (const e of (sub.snapshot as SnapshotOf<"desk">).entries) shown.set(e.id, e);
  // The lane that stops them is busy with something else until the thread's own run is over.
  let asked = false;
  let answer = (_: FollowUpPolicy) => {};
  f.readPolicy = () => {
    asked = true;
    return new Promise((r) => {
      answer = r;
    });
  };
  const launch = call(x.agent, "mythra_thread_launch", { brief: "Something else" });
  await until(() => asked);
  await f.ok("turn.stop", { threadId, turnId: x.turnId });
  await x.idle();
  answer({ ...f.followUpPolicy, agentsMayLaunch: false });
  await launch;
  await until(async () => (await x.task())?.status === "interrupted");
  await f.engine.settle();
  for (const op of sub.subscription.take().flatMap((i) => (i.kind === "delta" ? i.ops : []))) {
    if (!("ref" in op) || op.ref.type !== "deskEntry") continue;
    if (op.op === "upsert") shown.set(op.ref.id, op.value as DeskEntry);
    else shown.delete(op.ref.id);
  }
  sub.subscription.close();
  expect([...shown.values()].filter((e) => e.kind === "running")).toEqual([]);
  expect((await f.thread(threadId)).thread.activity).toBe("idle");
});

it("reading part of a sub-agent's thread doesn't count as reading its result", async () => {
  // A provider that can't be steered: the result waits for the run to end.
  const x = await atWork({ steer: false });
  x.childHold.release();
  await until(async () => (await x.task())?.delivery === "claimed");
  const { items } = await x.f.thread(x.child);
  const [brief] = items;
  const read = (more: object) =>
    call(x.agent, "mythra_thread_read", { threadId: x.child, ...more });
  await read({ itemId: brief?.id });
  await read({ before: (brief?.seq ?? 0) + 1 });
  expect((await x.task())?.delivery).toBe("claimed");
  // The newest message is the result, whatever came before it.
  await read({ limit: 1 });
  expect((await x.task())?.delivery).toBe("acknowledged");
});

it("a result the provider never confirmed waits for the user instead of going out again", async () => {
  const x = await atWork();
  x.f.steersUnanswered = true;
  x.childHold.release();
  await until(async () => (await x.held())?.startsWith("1 sub-agent result is held"));
  x.parentHold.release();
  await x.idle();
  await x.f.engine.settle();
  expect(await x.given()).toBe(1);
  expect(await x.held()).toBeDefined();
});

it("a result whose run can't start waits for the user, also when they try again", async () => {
  const x = await atWork();
  x.parentHold.release();
  await x.idle();
  const info = x.f.providers.info;
  x.f.providers.info = (p) => (p === "codex" ? null : info(p));
  x.childHold.release();
  await until(x.held);
  const deliver = async () => {
    const { rev } = (await x.f.thread(x.threadId)).thread;
    return x.f.ok("child.deliverHeld", { parentThreadId: x.threadId }, rev);
  };
  await expect(deliver()).rejects.toThrow("not available");
  expect(await x.held()).toBeDefined();
  x.f.providers.info = info;
  await deliver();
  await until(async () => (await x.task())?.delivery === "delivered");
  expect(await x.given()).toBe(1);
});

it("a result behind a held message goes out once that message is removed", async () => {
  const x = await atWork();
  const { f, threadId } = x;
  const rev = async () => (await f.thread(threadId)).thread.rev;
  await f.ok("turn.send", { threadId, input: { text: "and this" } }, await rev());
  const change = { threadId, binding: { model: "another" } };
  await f.ok("thread.update", change, await rev());
  x.parentHold.release();
  const q = await until(async () =>
    (await f.thread(threadId)).queue.find((e) => e.state === "held"),
  );
  x.childHold.release();
  await until(async () => (await x.task())?.delivery === "claimed");
  await f.engine.settle();
  await f.ok("queue.remove", { queueEntryId: q.id }, q.rev);
  await until(async () => (await x.task())?.delivery === "delivered");
});
