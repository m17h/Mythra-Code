// A sub-agent's approvals and questions go to its parent agent, never to Morgan (decisions/0006,
// subagents.md §4.5): a real engine, the scripted fake provider as parent and child, and the
// official MCP SDK client as the parent agent. No paid calls.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { DeskEntry, Item, Request, SnapshotOf } from "@mythra/protocol";
import type { FakeScript } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { call, McpFixture, TestClock, until } from "./testing.ts";

const MIN = 60_000;

/** Keeps the parent's turn running through every steer a test sends it (requests, results). */
const steady: FakeScript = {
  turns: [
    {
      steps: [
        { op: "waitSteer" },
        { op: "waitSteer" },
        { op: "waitSteer" },
        { op: "waitSteer" },
        { op: "end", status: "completed" },
      ],
    },
  ],
};
/** Ends the parent's turn after the first steer, without answering. */
const oneSteer: FakeScript = {
  turns: [{ steps: [{ op: "waitSteer" }, { op: "end", status: "completed" }] }],
};
const READ_ONLY_MODES = [
  { id: "plan", label: "Read only", level: "readOnly" },
  { id: "ask", label: "Ask", level: "ask" },
] as const;

const approval = {
  op: "approval",
  id: "a1",
  title: "Run the tests",
  action: "command",
  command: "pnpm test",
} as const;
const asking = (extra: Partial<FakeScript> = {}): FakeScript => ({
  ...extra,
  turns: [
    {
      steps: [approval, { op: "text", text: "tests ran" }, { op: "end", status: "completed" }],
    },
  ],
});

let f: McpFixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

interface Delegated {
  taskId: string;
  childThreadId: string;
  access: string;
  status: string;
  pending: { requests?: { requestId: string }[] };
}

const delegate = async (agent: Client, extra: Record<string, unknown> = {}) => {
  const d = await call<Delegated>(agent, "mythra_delegate", {
    task: "Run the tests",
    target: { providerId: "claude" },
    ...extra,
  });
  expect(d.isError).toBe(false);
  return d.body;
};

const openRequest = (fx: McpFixture, threadId: string, kind = "approval") =>
  until(async () =>
    (await fx.thread(threadId)).requests.find((r) => r.kind === kind && r.state === "open"),
  );

/** The `<mythra_child_requests>` blocks woken into the parent's transcript. */
const requestWakes = async (fx: McpFixture, threadId: string): Promise<string[]> =>
  ((await fx.thread(threadId)).items as Item[])
    .filter((i) => i.type === "user" && i.origin === "childWake")
    .map((i) => ("text" in i ? i.text : ""))
    .filter((t) => t.includes("<mythra_child_requests>"));

const firstWake = (fx: McpFixture, threadId: string) =>
  until(async () => (await requestWakes(fx, threadId))[0]);

/** The request as stored, answered or not (the thread snapshot only keeps open ones). */
async function stored(fx: McpFixture, id: string) {
  const row = await fx.engine.store.get<{ state: string; claimed_by: string | null; doc: string }>(
    "SELECT state, claimed_by, doc FROM requests WHERE id = ?",
    [id],
  );
  const doc = JSON.parse(row?.doc ?? "{}") as Request;
  return { state: row?.state, by: row?.claimed_by ?? null, answer: doc.claim?.answer };
}

const routeOf = (fx: McpFixture, id: string) =>
  fx.engine.store.get<{ state: string; outcome: string | null; reason: string | null }>(
    "SELECT state, outcome, reason FROM child_requests WHERE request_id = ?",
    [id],
  );

/** The route once it closed; the child's claim commits on its own actor just before that. */
const closedRoute = (fx: McpFixture, id: string) =>
  until(async () => {
    const r = await routeOf(fx, id);
    return r?.state === "closed" ? r : null;
  });

/** Desk entries asking Morgan to answer a request (the shell's tray count and toasts read these). */
const requestsOnDesk = async (fx: McpFixture): Promise<DeskEntry[]> =>
  ((await fx.engine.snapshot("desk", {})).snapshot as SnapshotOf<"desk">).entries.filter(
    (e) => e.refs.requestId !== undefined,
  );

const notices = async (fx: McpFixture, threadId: string): Promise<string[]> =>
  ((await fx.thread(threadId)).items as Item[]).flatMap((i) =>
    i.type === "notice" && "text" in i ? [i.text] : [],
  );

describe("sub-agent requests go to the parent agent (decisions/0006)", () => {
  it("routes a child's approval to its parent, never to Morgan, and the parent's allow lets it go on", async () => {
    f = await McpFixture.start({ parent: steady, child: asking() });
    const fx = f;
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const d = await delegate(agent);
    const req = await openRequest(f, d.childThreadId);
    expect(req.routedTo).toEqual({ kind: "parentAgent", parentThreadId: parent.threadId });

    // Steered into the parent's running turn, with what it needs to judge it.
    const wake = await firstWake(f, parent.threadId);
    expect(wake).toContain(req.id);
    expect(wake).toContain("pnpm test");
    expect(wake).toContain("mythra_request_answer");

    // Morgan is never asked: nothing on the Desk (so no tray count or toast) and no "needs you".
    expect(await requestsOnDesk(f)).toEqual([]);
    expect((await f.thread(d.childThreadId)).thread.activity).not.toBe("waitingOnYou");

    const s = await call(agent, "mythra_task_status", { taskId: d.taskId });
    expect(s.body).toMatchObject({
      status: "blocked",
      pending: {
        approval: true,
        requests: [{ requestId: req.id, command: "pnpm test", decisions: ["allow", "deny"] }],
      },
    });

    const a = await call(agent, "mythra_request_answer", {
      requestId: req.id,
      decision: "allow",
      note: "Go ahead.",
    });
    expect(a).toMatchObject({
      isError: false,
      body: { requestId: req.id, taskId: d.taskId, decision: "allow" },
    });
    await until(async () => (await fx.thread(parent.threadId)).children[0]?.status === "completed");
    // The child's transcript records the request and who answered it.
    expect(await stored(f, req.id)).toMatchObject({
      by: `agent:${parent.threadId}`,
      answer: { kind: "approval", optionId: "allow", feedback: "Go ahead." },
    });
    expect(await notices(f, d.childThreadId)).toContainEqual(
      expect.stringContaining("The parent agent answered"),
    );
    expect(await routeOf(f, req.id)).toMatchObject({ state: "closed", outcome: "answered" });

    // Claimed once: a second answer is refused.
    const again = await call(agent, "mythra_request_answer", {
      requestId: req.id,
      decision: "deny",
    });
    expect(again).toMatchObject({ isError: true, body: { code: "invalid_state" } });
  });

  it("returns a blocked child to a waiting call; the parent denies one request and answers a question", async () => {
    const child: FakeScript = {
      turns: [
        {
          steps: [
            approval,
            { op: "question", id: "q", text: "Which branch?", options: ["main", "dev"] },
            { op: "end", status: "completed" },
          ],
        },
      ],
    };
    f = await McpFixture.start({ parent: steady, child });
    const fx = f;
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const d = await delegate(agent, { mode: "wait" });
    expect(d).toMatchObject({ status: "blocked", pending: { requests: [{ kind: "approval" }] } });
    const requestId = d.pending.requests?.[0]?.requestId ?? "";

    const denied = await call(agent, "mythra_request_answer", {
      requestId,
      decision: "deny",
      note: "Not on this branch.",
    });
    expect(denied).toMatchObject({ isError: false, body: { decision: "deny" } });
    expect(await stored(f, requestId)).toMatchObject({
      by: `agent:${parent.threadId}`,
      answer: { kind: "approval", optionId: "deny", feedback: "Not on this branch." },
    });

    const q = await openRequest(f, d.childThreadId, "question");
    const wrong = await call(agent, "mythra_request_answer", {
      requestId: q.id,
      answers: [{ questionId: "q1", optionIds: ["o9"] }],
    });
    expect(wrong).toMatchObject({ isError: true, body: { code: "refused" } });
    const answered = await call(agent, "mythra_request_answer", {
      requestId: q.id,
      answers: [{ questionId: "q1", optionIds: ["o2"] }],
    });
    expect(answered).toMatchObject({ isError: false, body: { decision: "answered" } });
    await until(async () => (await fx.thread(parent.threadId)).children[0]?.status === "completed");
    expect((await stored(f, q.id)).answer).toEqual({
      kind: "question",
      answers: [{ questionId: "q1", optionIds: ["o2"] }],
    });
  });

  it("holds the parent to its own ceiling, and only the child's own parent can answer", async () => {
    const parentScript: FakeScript = { ...steady, permissionModes: [...READ_ONLY_MODES] };
    f = await McpFixture.start({
      parent: parentScript,
      child: asking({ permissionModes: [...READ_ONLY_MODES] }),
    });
    const parent = await f.parentRunning("go", "plan");
    const agent = await f.client(parent.server);
    const d = await delegate(agent);
    expect(d.access).toBe("read-only");
    const req = await openRequest(f, d.childThreadId);

    // A sibling's token and the child's own can't see the request: only its parent's can.
    const sibling = await delegate(agent, { task: "Run the linter" });
    await openRequest(f, sibling.childThreadId);
    const fx = f;
    const servers = await until(() => (fx.childServers.length === 2 ? fx.childServers : null));
    for (const server of servers) {
      const c = await f.client(server);
      const r = await call(c, "mythra_request_answer", { requestId: req.id, decision: "deny" });
      expect(r).toMatchObject({ isError: true, body: { code: "not_found" } });
    }

    // A read-only parent can't allow anything; denying grants nothing, so it always can.
    const allow = await call(agent, "mythra_request_answer", {
      requestId: req.id,
      decision: "allow",
    });
    expect(allow).toMatchObject({ isError: true, body: { code: "outside_ceiling" } });
    expect((await stored(f, req.id)).state).toBe("open");
    const deny = await call(agent, "mythra_request_answer", {
      requestId: req.id,
      decision: "deny",
    });
    expect(deny).toMatchObject({ isError: false, body: { decision: "deny" } });
  });

  it("denies the request when the parent's turn ends without answering it", async () => {
    f = await McpFixture.start({ parent: oneSteer, child: asking() });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const d = await delegate(agent);
    const fx = f;
    // The parent ends its turn at once, so the request may be denied before a poll sees it open.
    const req = await until(() =>
      fx.engine.store.get<{ id: string }>("SELECT id FROM requests WHERE thread_id = ?", [
        d.childThreadId,
      ]),
    );
    expect(await closedRoute(fx, req.id)).toMatchObject({ outcome: "denied" });
    expect(await stored(f, req.id)).toMatchObject({
      by: "engine",
      answer: { kind: "approval", optionId: "deny" },
    });
    expect(await notices(f, d.childThreadId)).toContainEqual(
      expect.stringContaining("Mythra denied this request"),
    );
    expect(await requestsOnDesk(f)).toEqual([]);
  });

  it("never leaves the request open when the parent is stopped", async () => {
    f = await McpFixture.start({ parent: steady, child: asking() });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const d = await delegate(agent);
    const req = await openRequest(f, d.childThreadId);
    await firstWake(f, parent.threadId);
    await f.ok("turn.stop", { threadId: parent.threadId });
    const fx = f;
    // The stop cascades to the child, so its turn may end first and expire the request; either
    // way it is never allowed and never reaches Morgan.
    const route = await closedRoute(fx, req.id);
    expect(["denied", "expired"]).toContain(route.outcome);
    const s = await stored(f, req.id);
    expect(s.state).not.toBe("open");
    if (s.by) expect(s).toMatchObject({ by: "engine", answer: { optionId: "deny" } });
    expect(await requestsOnDesk(f)).toEqual([]);
  });

  it("denies the request when the parent doesn't answer in time", async () => {
    const clock = new TestClock();
    f = await McpFixture.start({ parent: steady, child: asking(), clock });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const d = await delegate(agent);
    const req = await openRequest(f, d.childThreadId);
    await firstWake(f, parent.threadId);
    clock.advance(10 * MIN + 1_000);
    const fx = f;
    const route = await closedRoute(fx, req.id);
    expect(route).toMatchObject({ outcome: "denied" });
    expect(route.reason).toContain("10 minutes");
    expect((await stored(f, req.id)).by).toBe("engine");
  });

  it("denies rather than re-delivers a request after the engine restarts", async () => {
    f = await McpFixture.start({ parent: steady, child: asking() });
    const parent = await f.parentRunning();
    const agent = await f.client(parent.server);
    const d = await delegate(agent);
    const req = await openRequest(f, d.childThreadId);
    await firstWake(f, parent.threadId);

    await f.crashAndRestart();
    await f.engine.settle();
    // The child's provider session died with the engine, so the request can't be answered.
    expect((await stored(f, req.id)).state).toBe("expired");
    expect(await closedRoute(f, req.id)).toMatchObject({ outcome: "expired" });
    // Nothing is replayed: no new parent run, and the request was woken in exactly once.
    expect((await f.thread(parent.threadId)).turns.some((t) => t.origin === "childWake")).toBe(
      false,
    );
    expect(await requestWakes(f, parent.threadId)).toHaveLength(1);
    expect(await requestsOnDesk(f)).toEqual([]);
  });

  it("gives a full-access parent's child full access by default, so it has nothing to ask", async () => {
    const quiet: FakeScript = {
      turns: [
        {
          steps: [
            { op: "text", text: "done" },
            { op: "end", status: "completed" },
          ],
        },
      ],
    };
    f = await McpFixture.start({ parent: steady, child: quiet });
    const fx = f;
    const parent = await f.parentRunning("go", "full");
    const agent = await f.client(parent.server);
    const d = await delegate(agent);
    expect(d.access).toBe("full");
    expect((await f.thread(d.childThreadId)).thread.binding).toMatchObject({
      permissionMode: "full",
      accessLevel: "full",
    });
    await until(async () => (await fx.thread(parent.threadId)).children[0]?.status === "completed");
    const asked = await f.engine.store.get<{ n: number }>(
      "SELECT count(*) AS n FROM requests WHERE thread_id = ?",
      [d.childThreadId],
    );
    expect(asked?.n).toBe(0);
  });
});
