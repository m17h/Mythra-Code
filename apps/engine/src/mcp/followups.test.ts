// Thread launch and follow-ups end to end (followups.md, PLAN M3.19): a real engine, the scripted
// fake provider as launcher (codex) and launched thread (claude), and the official MCP SDK client
// as the agent. Time moves through the engine's clock port, never a sleep. No paid calls.
import type { DeskEntry, FollowUp, Item, SnapshotOf } from "@mythra/protocol";
import type { FollowUpListOutcome, FollowUpView, LaunchView } from "@mythra/protocol/mcp";
import type { FakeScript } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { call, McpFixture, TestClock, until } from "./testing.ts";

const MIN = 60_000;

const blocking: FakeScript = {
  turns: [{ steps: [{ op: "waitSteer" }, { op: "end", status: "completed" }] }],
};
/** Works until steered, then answers and completes. */
const worker: FakeScript = {
  turns: [
    {
      steps: [
        { op: "waitSteer" },
        { op: "text", text: "fixed 3 bugs" },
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

const followUpsOf = async (fx: McpFixture, threadId: string): Promise<FollowUp[]> =>
  (await fx.thread(threadId)).followUps;

const deskOf = async (fx: McpFixture, threadId: string): Promise<DeskEntry[]> =>
  ((await fx.engine.snapshot("desk", {})).snapshot as SnapshotOf<"desk">).entries.filter(
    (e) => e.threadId === threadId,
  );

const wakeItems = async (fx: McpFixture, threadId: string): Promise<string[]> =>
  ((await fx.thread(threadId)).items as Item[])
    .filter((i) => i.type === "user" && i.origin === "childWake")
    .map((i) => ("text" in i ? i.text : ""))
    .filter((t) => t.includes("<mythra_follow_ups>"));

async function steerRunning(fx: McpFixture, threadId: string, text: string): Promise<void> {
  const turn = await until(async () =>
    (await fx.thread(threadId)).turns.find((t) => t.status === "running"),
  );
  await fx.ok("turn.steer", { threadId, turnId: turn.id, input: { text } });
}

describe("/mcp thread launch and follow-ups", () => {
  // quirk: GIT-019
  it("copies nothing while the repository has no commit: a worktree is refused, a launch shares", async () => {
    f = await McpFixture.start({ parent: blocking, child: worker, git: "noCommit" });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const target = { providerId: "claude" };
    const refused = { isError: true, body: { code: "isolation_unavailable" } };
    const isolation = "worktree";
    const child = { task: "Fix it", target, isolation };
    expect(await call(agent, "mythra_delegate", child)).toMatchObject(refused);
    const asked = { brief: "Fix it", target, isolation };
    expect(await call(agent, "mythra_thread_launch", asked)).toMatchObject(refused);
    const { children, launches } = await f.thread(parent.threadId);
    expect([children, launches]).toEqual([[], []]);

    const l = await call<LaunchView>(agent, "mythra_thread_launch", { brief: "Fix it", target });
    expect(l.body).toMatchObject({ isolation: "shared" });
    expect(l.body.notes).toContainEqual(expect.stringContaining("no commits yet"));
    expect((await f.thread(l.body.threadId)).checkout?.kind).toBe("projectFolder");
  });

  it("launches a top-level thread on a brief and wakes the launcher once when it finishes", async () => {
    const childModels = [{ id: "opus", label: "Opus", default: true, efforts: ["low", "medium"] }];
    f = await McpFixture.start({ parent: blocking, child: worker, childModels, git: true });
    const fx = f;
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const tools = (await agent.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(
      expect.arrayContaining([
        "mythra_thread_launch",
        "mythra_followup_create",
        "mythra_followup_list",
        "mythra_followup_cancel",
      ]),
    );

    const l = await call<LaunchView>(agent, "mythra_thread_launch", {
      brief: "Fix the bugs in notes.txt.",
      target: { providerId: "claude" },
    });
    expect(l.isError).toBe(false);
    expect(l.body.launchId).toMatch(/^lch_/);
    expect(l.body).toMatchObject({
      isolation: "worktree",
      target: { providerId: "claude" },
      followUp: { when: "finished", status: "waiting" },
    });

    // A normal top-level thread: its own root, the brief as its first message, linked both ways.
    const launched = await f.thread(l.body.threadId);
    expect(launched.thread.lineage).toEqual({ kind: "root" });
    // No effort was asked for: it starts on the user's default, like any new thread.
    expect(launched.thread.binding).toMatchObject({ model: "opus", effort: "medium" });
    expect(launched.launchedBy).toMatchObject({ launcherThreadId: parent.threadId, chain: 1 });
    expect((launched.items as Item[]).find((i) => i.type === "user")).toMatchObject({
      text: "Fix the bugs in notes.txt.",
    });
    expect((await f.thread(parent.threadId)).launches.map((x) => x.threadId)).toEqual([
      l.body.threadId,
    ]);

    // The launcher may read and message the thread it launched (it isn't a child).
    const read = await call<{ messages: { text: string }[] }>(agent, "mythra_thread_read", {
      threadId: l.body.threadId,
    });
    expect(read.isError).toBe(false);
    await until(async () =>
      (await fx.thread(l.body.threadId)).turns.find((t) => t.status === "running"),
    );
    const sent = await call<{ delivery: string }>(agent, "mythra_thread_send", {
      threadId: l.body.threadId,
      message: "go ahead",
    });
    expect(sent.body.delivery).toBe("steered");

    // It finishes: the follow-up fires and its wake is steered into the launcher's running turn.
    const done = await until(async () =>
      (await followUpsOf(fx, parent.threadId)).find((x) => x.status === "done"),
    );
    expect(done).toMatchObject({
      delivery: "delivered",
      outcome: { source: "lastMessage", summary: "fixed 3 bugs", lastTurnStatus: "completed" },
    });
    const [wake] = await wakeItems(f, parent.threadId);
    expect(wake).toContain("fixed 3 bugs");

    // Fires once (I-F1): the launched thread running again wakes nobody.
    await until(async () =>
      (await fx.thread(parent.threadId)).turns.every((t) => t.status === "completed"),
    );
    await f.ok("turn.send", { threadId: l.body.threadId, input: { text: "one more thing" } });
    await until(async () => {
      const turns = (await fx.thread(l.body.threadId)).turns;
      return turns.length === 2 && turns.every((t) => t.status === "completed");
    });
    await f.engine.settle();
    expect(await wakeItems(f, parent.threadId)).toHaveLength(1);
    expect((await f.thread(parent.threadId)).turns).toHaveLength(1);
  });

  it("fires an after-delay follow-up once across an engine restart", async () => {
    const clock = new TestClock();
    f = await McpFixture.start({ parent: blocking, child: blocking, clock });
    const fx = f;
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const l = await call<LaunchView>(agent, "mythra_thread_launch", {
      brief: "Long job",
      target: { providerId: "claude" },
      followUp: { when: "after_delay", delayMinutes: 30, note: "check the build" },
    });
    expect(l.body.followUp).toMatchObject({ when: "after_delay", status: "waiting" });

    await f.crashAndRestart();
    clock.advance(10 * MIN);
    await f.engine.settle();
    expect((await followUpsOf(f, parent.threadId))[0]?.status).toBe("waiting");

    // Due while the new engine runs: it fires now and starts a launcher run (not replayed work).
    clock.advance(21 * MIN);
    const done = await until(async () =>
      (await followUpsOf(fx, parent.threadId)).find((x) => x.status === "done"),
    );
    expect(done.firedLate).toBeUndefined();
    const [wake] = await wakeItems(f, parent.threadId);
    expect(wake).toContain("check the build");

    clock.advance(60 * MIN);
    await f.engine.settle();
    expect(await wakeItems(f, parent.threadId)).toHaveLength(1);
    expect(f.errors).toEqual([]);
  });

  it("holds a follow-up that came due while the engine was down for Morgan to release", async () => {
    const clock = new TestClock();
    f = await McpFixture.start({ parent: blocking, child: blocking, clock });
    const fx = f;
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    await call(agent, "mythra_thread_launch", {
      brief: "Long job",
      target: { providerId: "claude" },
      followUp: { when: "after_delay", delayMinutes: 5 },
    });
    await f.engine.halt();
    clock.advance(6 * MIN);
    await f.crashAndRestart();
    await f.engine.settle();

    // Nothing is sent on its own after a restart: fired late, its wake held.
    const [held] = await followUpsOf(f, parent.threadId);
    expect(held).toMatchObject({ status: "fired", firedLate: true, delivery: "claimed" });
    expect((await f.thread(parent.threadId)).turns.some((t) => t.origin === "childWake")).toBe(
      false,
    );
    // The Desk asks Morgan: one bucket-1 entry on the launcher, and it isn't also "running".
    expect(await deskOf(f, parent.threadId)).toMatchObject([
      {
        bucket: 1,
        kind: "childResultsHeld",
        detail: "1 follow-up is held for you. Deliver or dismiss.",
      },
    ]);

    const rev = (await f.thread(parent.threadId)).thread.rev;
    await f.ok("child.deliverHeld", { parentThreadId: parent.threadId }, rev);
    await until(async () => (await followUpsOf(fx, parent.threadId))[0]?.status === "done");
    expect((await wakeItems(f, parent.threadId))[0]).toContain("the user released it");
    await f.engine.settle();
    expect((await deskOf(f, parent.threadId)).some((e) => e.kind === "childResultsHeld")).toBe(
      false,
    );
  });

  it("never fires a cancelled follow-up, whether the agent or Morgan cancelled it", async () => {
    const clock = new TestClock();
    f = await McpFixture.start({ parent: blocking, child: blocking, clock, git: true });
    const fx = f;
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const l = await call<LaunchView>(agent, "mythra_thread_launch", {
      brief: "Long job",
      target: { providerId: "claude" },
      followUp: { when: "after_delay", delayMinutes: 5 },
    });
    const byAgent = await call<{ status: string }>(agent, "mythra_followup_cancel", {
      followUpId: l.body.followUp?.followUpId,
    });
    expect(byAgent.body.status).toBe("cancelled");

    const second = await call<FollowUpView>(agent, "mythra_followup_create", {
      threadId: l.body.threadId,
      when: "finished",
    });
    expect(second.body.status).toBe("waiting");
    await f.ok("followUp.cancel", { followUpId: second.body.followUpId });

    clock.advance(10 * MIN);
    await steerRunning(f, l.body.threadId, "finish");
    await until(async () =>
      (await fx.thread(l.body.threadId)).turns.every((t) => t.status === "completed"),
    );
    await f.engine.settle();
    const all = await followUpsOf(f, parent.threadId);
    expect(all.map((x) => [x.status, x.cancelledBy])).toEqual([
      ["cancelled", "agent"],
      ["cancelled", "user"],
    ]);
    expect(await wakeItems(f, parent.threadId)).toEqual([]);
    expect((await f.thread(parent.threadId)).turns.at(-1)?.status).toBe("running");
  });

  it("refuses launches the project's policy doesn't allow", async () => {
    f = await McpFixture.start({ parent: blocking, child: blocking, followUps: { maxPending: 1 } });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const launch = (extra: Record<string, unknown> = {}) =>
      call<{ code?: string; threadId?: string }>(agent, "mythra_thread_launch", {
        brief: "Job",
        target: { providerId: "claude" },
        ...extra,
      });
    expect((await launch()).isError).toBe(false);
    expect((await launch()).body.code).toBe("followup_limit");
    // A launch without a follow-up doesn't count against the follow-up limit.
    expect((await launch({ followUp: { when: "none" } })).isError).toBe(false);

    f.followUpPolicy = { ...f.followUpPolicy, agentsMayLaunch: false };
    expect((await launch({ followUp: { when: "none" } })).body.code).toBe("launch_disabled");
    const list = await call<FollowUpListOutcome>(agent, "mythra_followup_list");
    expect(list.body.limits).toEqual({ open: 1, maxOpen: 1, agentsMayLaunch: false });
  });

  it("refuses another session's token and a token whose run has ended", async () => {
    f = await McpFixture.start({ parent: blocking, child: blocking, git: true });
    const fx = f;
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const l = await call<LaunchView>(agent, "mythra_thread_launch", {
      brief: "Job",
      target: { providerId: "claude" },
    });
    const fupId = l.body.followUp?.followUpId;

    // The launched thread's own session can't see or cancel its launcher's follow-up.
    await until(async () =>
      (await fx.thread(l.body.threadId)).turns.find((t) => t.status === "running"),
    );
    const theirs = await f.client(await until(() => fx.childServers[0]));
    const cancel = await call<{ code: string }>(theirs, "mythra_followup_cancel", {
      followUpId: fupId,
    });
    expect(cancel.body.code).toBe("not_found");
    const list = await call<FollowUpListOutcome>(theirs, "mythra_followup_list");
    expect(list.body.followUps).toEqual([]);

    // The launcher's run ends: its credential can no longer launch or cancel.
    await steerRunning(f, parent.threadId, "wrap up");
    await until(async () =>
      (await fx.thread(parent.threadId)).turns.every((t) => t.status === "completed"),
    );
    const late = await call<{ code: string }>(agent, "mythra_thread_launch", { brief: "Again" });
    expect(late.body.code).toBe("parent_not_active");
    const lateCancel = await call<{ code: string }>(agent, "mythra_followup_cancel", {
      followUpId: fupId,
    });
    expect(lateCancel.body.code).toBe("parent_not_active");
    expect((await followUpsOf(f, parent.threadId))[0]?.status).toBe("waiting");
  });
});
