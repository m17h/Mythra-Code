// A parent whose process closed while it was idle gets the same prompt when it resumes: the same
// instructions and the same tools in the same order. While a sub-agent works for it, it isn't idle.
import { engine as core } from "@mythra/core";
import { turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { call, McpFixture, TestClock, until } from "./testing.ts";

let f: McpFixture;
afterEach(() => f.close());

it("keeps a parent's process while its sub-agent works, then resumes it with the same tools", async () => {
  const clock = new TestClock();
  const waits = turn().step({ op: "waitSteer" }).text("done").end();
  f = await McpFixture.start({ parent: { turns: [waits] }, child: { turns: [waits] }, clock });
  const parent = await f.parentRunning();
  const agent = await f.client(parent.server);
  const tools = await agent.listTools();
  const d = await call<{ childThreadId: string }>(agent, "mythra_delegate", {
    task: "Review notes.txt",
    target: { providerId: "claude" },
    isolation: "shared",
  });
  const child = await until(async () =>
    (await f.thread(d.body.childThreadId)).turns.find((t) => t.status === "running"),
  );
  const steer = (threadId: string, turnId: string) =>
    f.ok("turn.steer", { threadId, turnId, input: { text: "wrap up" } });
  const completed = (n: number) =>
    until(async () => {
      const { turns } = await f.thread(parent.threadId);
      return turns.length === n && turns.every((t) => t.status === "completed");
    });
  const closed = async () =>
    (await f.thread(parent.threadId)).thread.providerSession?.idleClosedAt !== undefined;

  await steer(parent.threadId, parent.turnId);
  await completed(1);
  await f.engine.settle();
  clock.advance(core.IDLE_CLOSE_MS);
  await f.engine.settle();
  expect(await closed()).toBe(false);
  // The result wakes the parent on the process it had.
  await steer(d.body.childThreadId, child.id);
  await completed(2);
  expect(f.parentInstructions).toHaveLength(1);

  await f.engine.settle();
  clock.advance(core.IDLE_CLOSE_MS);
  await until(closed);
  const { rev } = (await f.thread(parent.threadId)).thread;
  await f.ok("turn.send", { threadId: parent.threadId, input: { text: "go on" } }, rev);
  // The resumed process plays the script from its start: its turn runs until steered.
  const again = await until(async () =>
    (await f.thread(parent.threadId)).turns.find((t) => t.status === "running"),
  );
  const server = await until(() => f.parentServers[1]);
  expect(server.headers).not.toEqual(parent.server.headers);
  expect(await (await f.client(server)).listTools()).toEqual(tools);
  expect(f.parentInstructions[1]).toEqual(f.parentInstructions[0]);
  await steer(parent.threadId, again.id);
  await completed(3);
});
