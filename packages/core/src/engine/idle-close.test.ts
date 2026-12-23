// An idle provider process ends after a while, and the next message resumes its session as it was
// (lifecycle.md §2.3).
import type { AgentContext } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { sessionPlan } from "./account-session.ts";
import { IDLE_CLOSE_MS } from "./idle-close.ts";
import type { OpenSessionRequest } from "./ports.ts";
import { realClock } from "./support.ts";
import { Harness, principal, until } from "./testing/harness.ts";

let h: Harness;
afterEach(() => h.close());

/** The idle waits, which pass when the test says; every other timer keeps its time. */
const waits = new Set<() => void>();
const clock = {
  now: realClock.now,
  setTimer(ms: number, fn: () => void) {
    if (ms !== IDLE_CLOSE_MS) return realClock.setTimer(ms, fn);
    waits.add(fn);
    return () => waits.delete(fn);
  },
};
function pass(): void {
  const due = [...waits];
  waits.clear();
  for (const fn of due) fn();
}

it("closes an idle session, not one still at work, and resumes it as it was", async () => {
  waits.clear();
  const first = turn().approval("r1", "Run it?").text("one").end();
  h = await Harness.start({ turns: [first], resumeTurns: [turn().text("two").end()] }, { clock });
  // What each session is opened with, the background work the first one reports, and its end.
  const asked: OpenSessionRequest[] = [];
  let work = Promise.resolve(true);
  let closed = false;
  const open = h.providers.open.bind(h.providers);
  h.providers.open = async (req) => {
    asked.push(req);
    const opened = await open(req);
    if (asked.length > 1) return opened;
    const { session } = opened;
    const close = session.close.bind(session);
    session.backgroundWork = () => work;
    session.close = () =>
      close().then(() => {
        closed = true;
      });
    return opened;
  };
  const { threadId } = await h.newThread(await h.project(), "hello");
  const snap = () => h.thread(threadId);
  const request = await until(async () => (await snap()).requests[0]);
  expect(waits.size).toBe(0); // a run waiting on the user isn't idle
  const answer = { kind: "approval", optionId: "allow" };
  await h.ok("request.answer", { requestId: request.id, answer }, { expectRev: request.rev });

  // Something runs in the background, then the provider can't say: it stays, and is asked again.
  await until(() => waits.size === 1);
  pass();
  await until(() => waits.size === 1);
  work = Promise.reject(new Error("no answer"));
  work.catch(() => {});
  pass();
  await until(() => waits.size === 1);
  const before = (await snap()).thread;
  expect(before.providerSession?.idleClosedAt).toBeUndefined();

  work = Promise.resolve(false);
  pass();
  const idle = await until(async () => {
    const { thread } = await snap();
    return thread.providerSession?.idleClosedAt ? thread : null;
  });
  expect(idle.updatedAt).toBe(before.updatedAt); // no news: it keeps its place in the sidebar
  const context = await h.engine.dispatch(principal(), {
    method: "thread.agentContext",
    params: { threadId },
  });
  expect(context.ok).toBe(true);
  expect((context as unknown as { result: AgentContext }).result.session).toMatchObject({
    live: false,
    idleClosedAt: idle.providerSession?.idleClosedAt,
  });

  await h.ok("turn.send", { threadId, input: { text: "again" } }, { expectRev: idle.rev });
  const after = await until(async () => {
    const s = await snap();
    return s.turns.length === 2 && s.turns.every((t) => t.status === "completed") ? s : null;
  });
  expect(closed).toBe(true);
  expect(after.thread.providerSession?.idleClosedAt).toBeUndefined();
  // The same session with the same settings and instructions; only the generation moved on.
  const [was, now] = asked.map(({ onSessionEvent: _, ...o }) => o);
  const resumeSessionId = before.providerSession?.sessionId;
  expect(now).toEqual({ ...was, generation: 2, resumeSessionId });
  expect(JSON.stringify(after.items)).not.toContain("started fresh");
});

const mayRun = (id: string, title: string) =>
  ({ op: "approval", id, title, session: true }) as const;

/** Sends `text`, answers what the turn asks with `optionId`, and says what that was. */
async function ask(threadId: string, text: string, optionId: string, times: number) {
  const { rev } = (await h.thread(threadId)).thread;
  const input = { text };
  const { turnId } = await h.ok("turn.send", { threadId, input }, { expectRev: rev });
  const asked: string[] = [];
  for (let i = 0; i < times; i++) {
    const r = await until(async () =>
      (await h.thread(threadId)).requests.find((q) => q.state === "open"),
    );
    asked.push(r.prompt.kind === "approval" ? r.prompt.title : r.prompt.kind);
    const answer = { kind: "approval", optionId };
    await h.ok("request.answer", { requestId: r.id, answer }, { expectRev: r.rev });
  }
  // A request nobody expected would keep the turn from ever completing.
  await until(async () => (await h.turn(threadId, String(turnId))).status === "completed");
  return asked;
}
const allowedOf = async (threadId: string) =>
  (await h.thread(threadId)).thread.providerSession?.allowed;

it("keeps what the user allowed for the session, through an idle close and a restart", async () => {
  waits.clear();
  const first = turn().step(mayRun("r1", "Run tests?")).end();
  const later = turn().step(mayRun("r1", "Run tests?")).step(mayRun("r2", "Push?")).end();
  h = await Harness.start({ turns: [first], resumeTurns: [later] }, { clock });
  const { threadId } = await h.newThread(await h.project());
  expect(await ask(threadId, "one", "session", 1)).toEqual(["Run tests?"]);

  await until(() => waits.size === 1);
  pass();
  await until(async () => (await h.thread(threadId)).thread.providerSession?.idleClosedAt);
  expect(await ask(threadId, "two", "allow", 1)).toEqual(["Push?"]);

  await h.crashAndRestart();
  expect(await ask(threadId, "three", "allow", 1)).toEqual(["Push?"]);
  expect(await allowedOf(threadId)).toEqual({ permissionMode: "ask", grants: ["Run tests?"] });
  const { rev } = (await h.thread(threadId)).thread;
  await h.ok("thread.archive", { threadId, archived: true }, { expectRev: rev });
  expect(await allowedOf(threadId)).toBeUndefined();
});

it("a session that can't be resumed starts with nothing allowed", async () => {
  const both = turn().step(mayRun("r1", "Run tests?")).end();
  h = await Harness.start({ session: { resumable: false }, turns: [both] });
  const { threadId } = await h.newThread(await h.project());
  await ask(threadId, "one", "session", 1);
  expect(await allowedOf(threadId)).toBeDefined();
  await h.crashAndRestart();
  expect(await ask(threadId, "two", "allow", 1)).toEqual(["Run tests?"]);
  expect(await allowedOf(threadId)).toBeUndefined();

  // Nor does another mode or account get it.
  const { thread } = await h.thread(threadId);
  const session = thread.providerSession;
  if (!session) throw new Error("no session");
  const allowed = { permissionMode: "ask", grants: ["g"] };
  const kept = { ...thread, providerSession: { ...session, allowed } };
  const plan = (change: object) =>
    sessionPlan(kept, { ...kept.binding, ...change }).sessionGrants ?? null;
  expect(plan({})).toEqual(["g"]);
  expect([plan({ permissionMode: "full" }), plan({ account: "work" })]).toEqual([null, null]);
});
