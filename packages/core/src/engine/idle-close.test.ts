// An idle provider process ends after a while, and the next message resumes its session as it was
// (lifecycle.md §2.3).
import type { AgentContext } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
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
