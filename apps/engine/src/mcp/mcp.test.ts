// `/mcp` end to end: a real engine, the scripted fake provider as parent (codex) and child
// (claude), and the official MCP SDK client as the agent. No paid calls.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { engine } from "@mythra/core";
import {
  type ChildTask,
  type Item,
  type SnapshotOf,
  SUBAGENT_GUIDANCE_MAX,
} from "@mythra/protocol";
import { checkToolDescription } from "@mythra/provider-claude";
import { type FakeScript, MCP_INSTRUCTIONS_HEADER } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { ALWAYS_LOAD, agentInstructions, TOOL_DESCRIPTIONS } from "./descriptions.ts";
import { BINDING, call, McpFixture, TestClock, until } from "./testing.ts";

const { GUIDANCE_INTRO } = engine;
const GUIDANCE = "Use claude for reviews. Use codex for quick searches.";

async function setGuidance(fx: McpFixture, text: string): Promise<void> {
  const row = await fx.engine.store.get<{ rev: number }>("SELECT rev FROM settings WHERE id = 1");
  await fx.ok("settings.update", { patch: { subagentGuidance: text } }, row?.rev ?? 0);
}

const blocking: FakeScript = {
  turns: [{ steps: [{ op: "waitSteer" }, { op: "end", status: "completed" }] }],
};
const quickChild: FakeScript = {
  permissionModes: [
    { id: "plan", label: "Read only", level: "readOnly" },
    { id: "ask", label: "Ask", level: "ask" },
  ],
  turns: [
    {
      steps: [
        { op: "text", text: "child found 3 bugs" },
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

const childrenOf = async (fx: McpFixture, threadId: string): Promise<ChildTask[]> =>
  (await fx.thread(threadId)).children;

/** The runs whose end the user hears of, and how they ended. */
const finished = async (fx: McpFixture): Promise<string[][]> => {
  await fx.engine.settle();
  const { snapshot } = await fx.engine.snapshot("desk", {});
  return ((snapshot as SnapshotOf<"desk">).finished ?? []).map((w) => [w.id, w.outcome]);
};

describe("/mcp managed sub-agents", () => {
  it("delegates, runs the child, and wakes the running parent with the result", async () => {
    f = await McpFixture.start({ parent: blocking, child: quickChild });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);

    const tools = (await agent.listTools()).tools.map((t) => t.name);
    expect(tools).toContain("mythra_delegate");
    expect(tools).toContain("mythra_report");

    const report = await call(agent, "mythra_report", { summary: "started a reviewer" });
    expect(report.isError).toBe(false);

    const d = await call<{ taskId: string; childThreadId: string }>(agent, "mythra_delegate", {
      task: "Review notes.txt",
      target: { providerId: "claude" },
      access: "read-only",
    });
    expect(d.isError).toBe(false);
    expect(d.body.taskId).toMatch(/^dlg_/);

    // The child's result is steered into the parent's running turn, which then completes.
    await until(async () =>
      (await f?.thread(parent.threadId))?.turns.find((t) => t.status === "completed"),
    );
    const items = (await f.thread(parent.threadId)).items as Item[];
    const wake = items.find((i) => i.type === "user" && i.origin === "childWake");
    expect(wake && "text" in wake ? wake.text : "").toContain("child found 3 bugs");
    expect(items.some((i) => i.type === "report")).toBe(true);

    const [task] = await childrenOf(f, parent.threadId);
    expect(task).toMatchObject({ status: "completed", delivery: "delivered" });
    expect((await f.thread(d.body.childThreadId)).parent?.id).toBe(d.body.taskId);
    // One delegate call opened exactly one child session.
    expect(f.childServers).toHaveLength(1);
  });

  it("returns the result to a waiting call, which acknowledges it (no wake)", async () => {
    f = await McpFixture.start({ parent: blocking, child: quickChild });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const d = await call<{ status: string; result: { summary: string } }>(
      agent,
      "mythra_delegate",
      {
        task: "Review notes.txt",
        target: { providerId: "claude" },
        mode: "wait",
      },
    );
    expect(d.body).toMatchObject({
      status: "completed",
      result: { summary: "child found 3 bugs" },
    });
    const fx = f;
    const [task] = await until(async () => {
      const c = await childrenOf(fx, parent.threadId);
      return c[0]?.delivery === "acknowledged" ? c : null;
    });
    expect(task?.status).toBe("completed");
    // The parent's turn is still waiting: nothing was steered into it.
    expect((await f.thread(parent.threadId)).turns.at(-1)?.status).toBe("running");
  });

  it("starts a new parent run when a result arrives while the parent is idle", async () => {
    f = await McpFixture.start({ parent: blocking, child: blocking });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const d = await call<{ childThreadId: string }>(agent, "mythra_delegate", {
      task: "Long job",
      target: { providerId: "claude" },
    });
    const fx = f;
    const steer = async (threadId: string, text: string) => {
      const turn = await until(async () =>
        (await fx.thread(threadId)).turns.find((t) => t.status === "running"),
      );
      await fx.ok("turn.steer", { threadId, turnId: turn.id, input: { text } });
    };
    // The parent ends its turn first; then the child finishes.
    await steer(parent.threadId, "wrap up");
    await until(async () =>
      (await fx.thread(parent.threadId)).turns.every((t) => t.status === "completed"),
    );
    await steer(d.body.childThreadId, "finish");
    const wakeTurn = await until(async () =>
      (await fx.thread(parent.threadId)).turns.find(
        (t) => t.origin === "childWake" && t.status === "completed",
      ),
    );
    expect((await childrenOf(f, parent.threadId))[0]?.delivery).toBe("delivered");
    // It paused while its sub-agent worked: that wasn't its end, and the sub-agent's isn't news.
    expect(await finished(f)).toEqual([[wakeTurn.id, "completed"]]);
  });

  it("asks Morgan before a paid launch when the project opts in, and starts the child once approved", async () => {
    const paid: FakeScript = {
      ...quickChild,
      session: { billing: "apiKey", authLabel: "API key" },
    };
    // `confirm` is an opt-in; the default is `notify` (decisions/0006 §5).
    f = await McpFixture.start({
      parent: blocking,
      child: paid,
      limits: { paidLaunch: "confirm" },
    });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const d = await call<{ taskId: string; status: string }>(agent, "mythra_delegate", {
      task: "Review notes.txt",
      target: { providerId: "claude" },
    });
    expect(d.body.status).toBe("awaiting_launch_approval");
    expect(f.childServers).toHaveLength(0);
    const fx = f;
    const req = await until(async () =>
      (await fx.thread(parent.threadId)).requests.find(
        (r) => r.kind === "childLaunch" && r.state === "open",
      ),
    );
    await f.ok(
      "request.answer",
      { requestId: req.id, answer: { kind: "childLaunch", approve: true } },
      req.rev,
    );
    await until(async () => (await childrenOf(fx, parent.threadId))[0]?.status === "completed");
    expect(f.childServers).toHaveLength(1);
  });

  it("refuses an agent's new paid runs while a budget is reached, never a subscription's (M3.15)", async () => {
    let reached: string | null = null;
    const paid: FakeScript = {
      ...quickChild,
      session: { billing: "apiKey", authLabel: "API key" },
    };
    // The child's result is steered into the parent's turn; the parent keeps running after it.
    const steady: FakeScript = {
      turns: [
        { steps: [{ op: "waitSteer" }, { op: "waitSteer" }, { op: "end", status: "completed" }] },
      ],
    };
    // The default paid-launch policy (`notify`) launches at once; nobody is asked.
    f = await McpFixture.start({
      parent: steady,
      child: paid,
      usage: { reachedBudgetId: (t) => (t.billing === "apiKey" ? reached : null) },
    });
    const fx = f;
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    // Under the limit, a paid child launches and finishes.
    const first = await call<{ childThreadId: string }>(agent, "mythra_delegate", {
      task: "Review notes.txt",
      target: { providerId: "claude" },
    });
    expect(first.isError).toBe(false);
    await until(async () => (await childrenOf(fx, parent.threadId))[0]?.status === "completed");
    const threadCount = async () => (await fx.engine.store.all("SELECT id FROM threads")).length;
    const before = await threadCount();

    reached = "budget_daily";
    const delegated = await call<{ code: string; message: string }>(agent, "mythra_delegate", {
      task: "Review it again",
      target: { providerId: "claude" },
    });
    expect(delegated).toMatchObject({ isError: true, body: { code: "spending_limit" } });
    expect(delegated.body.message).toContain("budget_daily");
    const launched = await call(agent, "mythra_thread_launch", {
      brief: "Fix notes.txt",
      target: { providerId: "claude" },
      isolation: "shared",
    });
    expect(launched).toMatchObject({ isError: true, body: { code: "spending_limit" } });
    // A send that would start a new run on the idle paid child is refused too (F23).
    const sent = await call(agent, "mythra_thread_send", {
      threadId: first.body.childThreadId,
      message: "one more thing",
    });
    expect(sent).toMatchObject({ isError: true, body: { code: "spending_limit" } });
    expect(await threadCount()).toBe(before);
    expect(await childrenOf(f, parent.threadId)).toHaveLength(1);

    // A subscription target is never held by a budget.
    const sub = await call(agent, "mythra_delegate", {
      task: "Subscription child",
      target: { providerId: "codex" },
    });
    expect(sub.isError).toBe(false);
  });

  it("gives a worktree child its own checkout with the parent's uncommitted edits", async () => {
    f = await McpFixture.start({ parent: blocking, child: quickChild, git: true });
    writeFileSync(join(f.projectDir, "notes.txt"), "edited, not committed\n");
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const inWorktree = () =>
      call<{ childThreadId: string; checkoutPath: string; isolation: string; code?: string }>(
        agent,
        "mythra_delegate",
        { task: "Fix notes.txt", target: { providerId: "claude" }, isolation: "worktree" },
      );
    // The user's disk budget is reached (M4.6): no worktree, and nothing is created.
    const budget = async (diskBudgetBytes: number | null) => {
      const row = await f?.engine.store.get<{ rev: number }>("SELECT rev FROM settings");
      const patch = { worktrees: { diskBudgetBytes } };
      await f?.ok("settings.update", { patch }, row?.rev ?? 0);
    };
    await budget(0);
    const refused = await inWorktree();
    expect(refused).toMatchObject({ isError: true, body: { code: "disk_budget" } });
    expect(await childrenOf(f, parent.threadId)).toEqual([]);
    await budget(null);
    const { settings } = (await f.engine.snapshot("settings", {})).snapshot as {
      settings: { worktrees: object };
    };
    expect(settings.worktrees).not.toHaveProperty("diskBudgetBytes");
    const d = await inWorktree();
    expect(d.isError).toBe(false);
    const fx = f;
    await until(async () => (await childrenOf(fx, parent.threadId))[0]?.status === "completed");
    const checkout = (await f.thread(d.body.childThreadId)).checkout;
    expect(checkout).toMatchObject({ kind: "worktree", setup: "done" });
    const path = (checkout as { path: string }).path;
    expect(path).not.toBe(f.projectDir);
    // Line endings follow the machine's Git settings (autocrlf).
    expect(readFileSync(join(path, "notes.txt"), "utf8").trimEnd()).toBe("edited, not committed");
  });

  it("lists targets, steers a child with thread_send and reads its messages", async () => {
    f = await McpFixture.start({ parent: blocking, child: blocking });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const targets = await call<{ providers: { providerId: string }[]; yourCeiling: string }>(
      agent,
      "mythra_delegate_targets",
    );
    expect(targets.body.providers.map((p) => p.providerId)).toContain("claude");
    expect(targets.body.yourCeiling).toBe("ask");
    const d = await call<{ taskId: string; childThreadId: string }>(agent, "mythra_delegate", {
      task: "Long job",
      target: { providerId: "claude" },
    });
    const fx = f;
    await until(async () => (await childrenOf(fx, parent.threadId))[0]?.status === "running");
    const sent = await call<{ delivery: string }>(agent, "mythra_thread_send", {
      threadId: d.body.childThreadId,
      message: "finish now",
      mode: "steer",
    });
    expect(sent.body.delivery).toBe("steered");
    await until(async () => (await childrenOf(fx, parent.threadId))[0]?.status === "completed");
    const read = await call<{ items: { type: string; text?: string }[] }>(
      agent,
      "mythra_thread_read",
      {
        threadId: d.body.childThreadId,
      },
    );
    const texts = read.body.items.map((i) => i.text);
    expect(texts).toContain("Long job");
    expect(texts).toContain("finish now");
  });

  it("cancels one child and cascades the parent's Stop to the rest", async () => {
    f = await McpFixture.start({ parent: blocking, child: blocking });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const a = await call<{ taskId: string }>(agent, "mythra_delegate", {
      task: "A",
      target: { providerId: "claude" },
    });
    const b = await call<{ taskId: string }>(agent, "mythra_delegate", {
      task: "B",
      target: { providerId: "claude" },
    });
    const fx = f;
    await until(async () =>
      (await childrenOf(fx, parent.threadId)).every((t) => t.status === "running"),
    );

    const cancel = await call<{ status: string }>(agent, "mythra_task_cancel", {
      taskId: a.body.taskId,
    });
    expect(cancel.isError).toBe(false);
    await until(async () =>
      (await childrenOf(fx, parent.threadId)).find(
        (t) => t.id === a.body.taskId && t.status === "cancelled",
      ),
    );

    await f.ok("turn.stop", { threadId: parent.threadId });
    // §5.3: the parent's Stop walks the tree; the cancelling parent gets no wake for either.
    const b2 = await until(async () =>
      (await childrenOf(fx, parent.threadId)).find(
        (t) => t.id === b.body.taskId && t.status === "interrupted",
      ),
    );
    expect(b2).toMatchObject({ stopCause: "cascade", delivery: "disposed" });

    // The parent's run is over: its credential can no longer start work.
    const late = await call<{ code: string }>(agent, "mythra_delegate", {
      task: "C",
      target: { providerId: "claude" },
    });
    expect(late).toMatchObject({ isError: true, body: { code: "parent_not_active" } });
  });

  it("after a crash, ends live children interrupted and holds their results (I-C5)", async () => {
    f = await McpFixture.start({ parent: blocking, child: blocking });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    await call(agent, "mythra_delegate", { task: "Long job", target: { providerId: "claude" } });
    const fx = f;
    await until(async () => (await childrenOf(fx, parent.threadId))[0]?.status === "running");
    await f.crashAndRestart();
    const [task] = await childrenOf(f, parent.threadId);
    expect(task?.status).toBe("interrupted");
    // Nothing is replayed silently: no new parent run starts on its own, and no child session opens.
    await f.engine.settle();
    const turns = (await f.thread(parent.threadId)).turns;
    expect(turns.some((t) => t.origin === "childWake")).toBe(false);
    expect(f.childServers).toHaveLength(1);
    expect(f.endpoint.tokens.size).toBe(0);
    // The user hears that the run was cut off once the engine is back.
    expect(await finished(f)).toEqual([[parent.turnId, "interrupted"]]);
  });

  it("enforces depth and fan-out limits, idempotency, and per-session tokens", async () => {
    // The default depth: one level of sub-agents (decisions/0008).
    f = await McpFixture.start({
      parent: blocking,
      child: blocking,
      limits: { maxActiveChildren: 1 },
    });
    await setGuidance(f, GUIDANCE);
    const parent = await f.parentRunning();
    // The parent can delegate, so it gets the user's sub-agent guidance (M3.24).
    expect(f.parentInstructions[0]?.join("\n")).toContain(`${GUIDANCE_INTRO}\n${GUIDANCE}`);
    const agent = await f.client(parent.server);
    // It got them in the prompt. A provider without one (quirk: CURSOR-018) asks the server.
    expect(agent.getInstructions()).toBeUndefined();
    const asking = { ...parent.server.headers, [MCP_INSTRUCTIONS_HEADER]: "1" };
    const told = (await f.client({ ...parent.server, headers: asking })).getInstructions();
    expect(told).toBe(f.parentInstructions[0]?.join("\n\n"));
    const args = { task: "A", target: { providerId: "claude" }, clientRequestId: "req-1" };
    const first = await call<{ taskId: string }>(agent, "mythra_delegate", args);
    const again = await call<{ taskId: string }>(agent, "mythra_delegate", args);
    expect(again.body.taskId).toBe(first.body.taskId);
    const conflict = await call<{ code: string }>(agent, "mythra_delegate", { ...args, task: "B" });
    expect(conflict.body.code).toBe("idempotency_conflict");
    const fanout = await call<{ code: string }>(agent, "mythra_delegate", {
      task: "B",
      target: { providerId: "claude" },
    });
    expect(fanout.body.code).toBe("fanout_limit");

    // The child sits at the maximum depth: no delegation tools, and a direct call is refused. It
    // can't delegate, so it doesn't get the guidance either.
    const childServer = await until(() => f?.childServers[0]);
    expect(f.childInstructions[0]?.join("\n")).not.toContain(GUIDANCE_INTRO);
    const child = await f.client(childServer);
    expect((await child.listTools()).tools.map((t) => t.name)).not.toContain("mythra_delegate");
    const deep = await call<{ code: string }>(child, "mythra_delegate", { task: "C" });
    expect(deep.body.code).toBe("depth_limit");
    // Another session's credential can't see the parent's task.
    const foreign = await call<{ code: string }>(child, "mythra_task_status", {
      taskId: first.body.taskId,
    });
    expect(foreign.body.code).toBe("not_found");
    // Run goes through the engine's commands as the agent; this engine has no Run feature yet.
    const run = await call<{ code: string }>(agent, "mythra_run_start");
    expect(run.body.code).toBe("unsupported");

    // A token that was never minted, or no token at all, gets 401 before any MCP method runs.
    await expect(
      f.client({ url: parent.server.url, headers: { Authorization: "Bearer nope" } }),
    ).rejects.toThrow();
    await expect(f.client({ url: parent.server.url, headers: {} })).rejects.toThrow();
  });

  it("gives new sub-agent guidance to the next run, never to a running one", async () => {
    f = await McpFixture.start({ parent: blocking, child: quickChild });
    const parent = await f.parentRunning();
    expect(f.parentInstructions[0]?.join("\n")).not.toContain(GUIDANCE_INTRO);

    await setGuidance(f, GUIDANCE);
    await f.engine.settle();
    expect(f.parentInstructions).toHaveLength(1);
    const fx = f;
    await f.ok("turn.steer", { ...parent, input: { text: "done" } });
    await until(async () => (await fx.thread(parent.threadId)).thread.activeTurnId === null);

    await f.ok("turn.send", { threadId: parent.threadId, input: { text: "next" } });
    const next = await until(() => fx.parentInstructions[1]);
    expect(next.join("\n")).toContain(`${GUIDANCE_INTRO}\n${GUIDANCE}`);
  });

  it("a session idle for a day has its tools again from its next turn", async () => {
    const clock = new TestClock();
    // Something it left in the background keeps its process, or it would close long before.
    const once: FakeScript = {
      turns: [...(quickChild.turns ?? []), ...(blocking.turns ?? [])],
      caps: { backgroundWork: true },
    };
    f = await McpFixture.start({ parent: once, child: quickChild, clock });
    const fx = f;
    const running = async (threadId: string) =>
      (await fx.thread(threadId)).turns.some((t) => t.status === "running");
    const { projectId } = await f.ok<{ projectId: string }>("project.add", { path: f.projectDir });
    const { threadId } = await f.ok<{ threadId: string }>("thread.create", {
      projectId,
      binding: BINDING,
      checkout: { kind: "projectFolder" },
      message: { text: "go" },
    });
    await until(async () => (await fx.thread(threadId)).turns[0]?.status === "completed");
    clock.advance(25 * 3_600_000);
    const server = await until(() => fx.parentServers[0]);
    await f.ok("turn.send", { threadId, input: { text: "good morning" } });
    await until(() => running(threadId));
    expect(f.parentServers).toHaveLength(1);
    expect((await (await f.client(server)).listTools()).tools.length).toBeGreaterThan(0);
  });

  it("a retried message to a finished child isn't sent twice", async () => {
    const child: FakeScript = { turns: [...(quickChild.turns ?? []), ...(blocking.turns ?? [])] };
    f = await McpFixture.start({ parent: blocking, child });
    const fx = f;
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const d = await call<{ childThreadId: string }>(agent, "mythra_delegate", {
      task: "Quick job",
      target: { providerId: "claude" },
      mode: "wait",
    });
    const args = { threadId: d.body.childThreadId, message: "one more", clientRequestId: "m-1" };
    const first = await call<{ taskId: string }>(agent, "mythra_thread_send", args);
    await until(async () =>
      (await fx.thread(args.threadId)).turns.some((t) => t.status === "running"),
    );
    const again = await call<{ taskId: string }>(agent, "mythra_thread_send", args);
    expect(again.body).toMatchObject({ delivery: "started", taskId: first.body.taskId });
  });

  it("revokes a session's token when the session closes", async () => {
    f = await McpFixture.start({ parent: blocking, child: quickChild });
    const parent = await f.parentRunning();
    expect(f.endpoint.tokens.size).toBe(1);
    await f.engine.close();
    expect(f.endpoint.tokens.size).toBe(0);
    await expect(f.client(parent.server)).rejects.toThrow();
  });
});

describe("/mcp tool definitions", () => {
  it("keep every description inside Claude's budget", () => {
    // quirk: CLAUDE-065
    for (const [name, text] of Object.entries(TOOL_DESCRIPTIONS)) checkToolDescription(name, text);
  });

  it("keep the instructions block under 2 KB at every depth", () => {
    for (const p of [
      { depth: 0, maxDepth: 1, canDelegate: true },
      { depth: 1, maxDepth: 1, canDelegate: false },
      { depth: 0, maxDepth: 1, canDelegate: true, chat: true },
    ]) {
      expect(Buffer.byteLength(agentInstructions(p))).toBeLessThan(2048);
    }
    expect(agentInstructions({ depth: 1, maxDepth: 2, canDelegate: true })).toContain(
      "depth 1 of 2",
    );
  });

  // Told to use its provider's own sub-agents for quick helpers, a model did, and nothing showed.
  it("send every sub-agent through mythra_delegate, and never to a provider's own tool", () => {
    for (const chat of [false, true]) {
      const text = agentInstructions({ depth: 0, maxDepth: 1, canDelegate: true, chat });
      expect(text).toContain("To start a sub-agent, call mythra_delegate. It is the only way");
      expect(text).not.toMatch(/native|provider's own/i);
    }
    // What a user says when they want one, on the tool the model sees without looking it up.
    for (const said of ["sub-agent", "subagent", "helper", "parallel", "spin up", "delegate"]) {
      expect(TOOL_DESCRIPTIONS.mythra_delegate).toContain(said);
    }
    expect(ALWAYS_LOAD).toContain("mythra_delegate");
  });

  it("keep the sub-agent guidance block inside Codex's per-block limit, even for emoji", () => {
    const longest = "🧪".repeat(SUBAGENT_GUIDANCE_MAX);
    const block = engine.guidanceBlock(longest, { depth: 0, maxDepth: 1 });
    expect(Buffer.byteLength(block ?? "")).toBeLessThan(4000);
    expect(block).toContain("🧪🧪");
    expect(engine.guidanceBlock(longest, { depth: 1, maxDepth: 1 })).toBeNull();
  });
});
