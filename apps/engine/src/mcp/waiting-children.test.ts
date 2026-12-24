// A thread whose own run was over read `idle` while its sub-agents worked on, so the sidebar had it
// ready to review. It's at work until they're done, and only then does its end reach the Inbox (I5).
import type { SnapshotOf } from "@mythra/protocol";
import type { FakeScript } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { call, McpFixture, until } from "./testing.ts";

const steered = (text: string): FakeScript["turns"][number] => ({
  steps: [{ op: "waitSteer" }, { op: "text", text }, { op: "end", status: "completed" }],
});

let f: McpFixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

it("a thread works for as long as its sub-agents do", async () => {
  f = await McpFixture.start({
    parent: { turns: [steered("Asked one."), steered("All done.")] },
    child: { turns: [steered("Looked.")] },
  });
  const fx = f;
  const { threadId, server } = await f.parentRunning();
  const agent = await f.client(server);
  const child = await call<{ childThreadId: string }>(agent, "mythra_delegate", {
    task: "Look around",
    target: { providerId: "claude" },
  });
  /** The thread's activity and its Desk entries. */
  const at = async () => {
    const { entries } = (await fx.engine.snapshot("desk", {})).snapshot as SnapshotOf<"desk">;
    const mine = entries.filter((e) => e.threadId === threadId);
    const { activity } = (await fx.thread(threadId)).thread;
    return [activity, ...mine.map((e) => `${e.kind} ${e.outcome ?? e.detail}`)].join(", ");
  };
  const steer = async (id: string) => {
    const turn = await until(async () =>
      (await fx.thread(id)).turns.find((t) => t.status === "running"),
    );
    await fx.ok("turn.steer", { threadId: id, turnId: turn.id, input: { text: "go on" } });
  };

  await steer(threadId);
  await until(async () => (await at()) === "waitingChildren, running waitingChildren");
  await steer(child.body.childThreadId);
  // Its result wakes the thread for one more run.
  await until(async () => (await at()) === "running, running running");
  await steer(threadId);
  await until(async () => (await at()) === "idle, finished completed");
});
