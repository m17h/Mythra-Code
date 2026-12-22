// mythra_ask: an agent whose provider has no question tool to rely on asks the user through
// Mythra. A real engine, the scripted fake provider, and the MCP SDK client as the agent.
import type { FakeScript } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { call, McpFixture, TestClock, until } from "./testing.ts";

const script: FakeScript = {
  caps: { mythraAsk: true },
  permissionModes: [
    { id: "plan", label: "Read only", level: "readOnly" },
    { id: "ask", label: "Ask", level: "ask" },
  ],
  turns: [{ steps: [{ op: "waitSteer" }, { op: "end", status: "completed" }] }],
};
const questions = [
  {
    question: "Which database?",
    header: "Database",
    options: [{ label: "SQLite", description: "One file." }, { label: "Postgres" }],
  },
  { question: "Anything to avoid?" },
];

let f: McpFixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

async function started(clock?: TestClock) {
  const fx = await McpFixture.start({ parent: script, child: script, ...(clock ? { clock } : {}) });
  f = fx;
  const thread = await fx.parentRunning("go", "plan");
  const agent = await fx.client(thread.server);
  const open = () => until(async () => (await fx.thread(thread.threadId)).requests[0]);
  return { fx, thread, agent, open };
}

describe("mythra_ask", () => {
  it("asks the user in Read only too, and brings back what they picked and typed", async () => {
    const { fx, agent, open } = await started();
    const asked = call(agent, "mythra_ask", { questions });
    const req = await open();
    expect(req.prompt).toMatchObject({
      kind: "question",
      questions: [{ header: "Database", allowText: true }, { text: "Anything to avoid?" }],
    });
    const answers = [
      { questionId: "q0", optionIds: ["o1"], text: "with WAL" },
      { questionId: "q1", optionIds: [], text: "Docker" },
    ];
    const answer = { kind: "question", answers };
    await fx.ok("request.answer", { requestId: req.id, answer }, req.rev);
    expect((await asked).body).toMatchObject({
      status: "answered",
      answers: [
        { question: "Which database?", answers: ["Postgres", "with WAL"] },
        { question: "Anything to avoid?", answers: ["Docker"] },
      ],
    });
  });

  // quirk: CURSOR-027
  it("keeps the question open between calls, and Stop closes it", async () => {
    const clock = new TestClock();
    const { fx, thread, agent, open } = await started(clock);
    const first = call(agent, "mythra_ask", { questions });
    const { id } = await open();
    // The call may still be on its way to its wait, so the clock moves until it's back.
    let waited = false;
    void first.then(() => {
      waited = true;
    });
    await until(() => {
      clock.advance(45_000);
      return waited;
    });
    expect((await first).body).toMatchObject({ status: "waiting", requestId: id });
    expect((await open()).id).toBe(id);

    // Stop can end the session's credential before the call's answer is written.
    const second = call(agent, "mythra_ask", { requestId: id }).catch(() => null);
    await fx.ok("turn.stop", { threadId: thread.threadId });
    await second;
    await until(async () => (await fx.thread(thread.threadId)).requests.length === 0);
  });

  it("is offered only where the provider needs it", async () => {
    const { fx, agent } = await started();
    const names = async (c: typeof agent) => (await c.listTools()).tools.map((t) => t.name);
    expect(await names(agent)).toContain("mythra_ask");
    await fx.close();
    f = await McpFixture.start({ parent: { turns: script.turns ?? [] }, child: script });
    const other = await f.client((await f.parentRunning()).server);
    expect(await names(other)).not.toContain("mythra_ask");
  });
});
