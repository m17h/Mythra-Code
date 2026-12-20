// The `agents` topic (M3.12): the Agents panel and its toolbar count hear every sub-agent, including
// those of threads this window never subscribed to. A real engine, the scripted fake provider as
// parent and child, and the official MCP SDK client as the parent agent. No paid calls.
import type { engine as core } from "@mythra/core";
import type { ChildTask, Thread } from "@mythra/protocol";
import type { FakeScript } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { call, McpFixture, until } from "./testing.ts";

const steady: FakeScript = {
  turns: [
    { steps: [{ op: "waitSteer" }, { op: "waitSteer" }, { op: "end", status: "completed" }] },
  ],
};
/** The child asks its parent before it ends, so it stays at work while the test looks. */
const asking: FakeScript = {
  turns: [
    {
      steps: [
        {
          op: "approval",
          id: "a1",
          title: "Run the tests",
          action: "command",
          command: "pnpm test",
        },
        { op: "end", status: "completed" },
      ],
    },
  ],
};

let f: McpFixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

type Snap = { children: ChildTask[]; threads: Thread[] };

it("hears a launch on a thread nobody subscribed to, with its threads, then its changes", async () => {
  f = await McpFixture.start({ parent: steady, child: asking });
  const got: core.SubItem[] = [];
  let sub: core.Subscription | undefined;
  const opened = await f.engine.subscribe(
    "agents",
    {},
    { wake: () => queueMicrotask(() => got.push(...(sub?.take() ?? []))) },
  );
  sub = opened.subscription;
  expect(opened.snapshot).toEqual({ children: [], threads: [] });

  const parent = await f.parentRunning();
  const agent = await f.client(parent.server);
  const d = await call<{ taskId: string; childThreadId: string }>(agent, "mythra_delegate", {
    task: "Run the tests",
    target: { providerId: "claude" },
  });
  expect(d.isError).toBe(false);

  // A task whose threads it didn't hear yet widens its scope: a fresh snapshot brings the parent's
  // title and the child's thread, so the panel never shows an agent without its group.
  const snap = await until(() => {
    const r = got.findLast((i) => i.kind === "resnapshot");
    const s = r?.kind === "resnapshot" ? (r.snapshot as Snap) : undefined;
    return s?.children.some((c) => c.id === d.body.taskId) ? s : undefined;
  });
  expect(got.find((i) => i.kind === "resnapshot")).toMatchObject({ reason: "scopeChanged" });
  expect(snap.threads.map((t) => t.id).sort()).toEqual(
    [parent.threadId, d.body.childThreadId].sort(),
  );

  // From then on its changes arrive as deltas: the child runs, then waits on its parent agent once
  // its request is routed there (lifecycle.md C4), so the panel can say "waiting".
  const heard = (status: ChildTask["status"]) =>
    got.some(
      (i) =>
        i.kind === "delta" &&
        i.ops.some(
          (o) =>
            o.op === "upsert" &&
            o.ref.type === "childTask" &&
            (o.value as ChildTask).status === status,
        ),
    );
  await until(() => heard("running"));
  await until(() => heard("blocked"));
  // Only its entity types: none of the threads' items, turns or requests.
  const types = got.flatMap((i) =>
    i.kind === "delta" ? i.ops.map((o) => ("ref" in o ? o.ref.type : o.op)) : [],
  );
  expect(new Set(types)).toEqual(new Set(["childTask", "thread"]));
  sub.close();
});
