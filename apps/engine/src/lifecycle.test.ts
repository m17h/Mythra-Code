// The engine process lifecycle (lifecycle.md §10) on the composed engine with the fake provider:
// recovery on start, drain (wait and stop) through the admin endpoints, and idle exit.
import type { MythraClient } from "@mythra/client";
import { hold, turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import {
  BINDING,
  ok,
  removeHome,
  startTestEngine,
  type TestEngine,
  threadOf,
  until,
} from "./test-support.ts";

const engines: TestEngine[] = [];
const homes = new Set<string>();
const clients: MythraClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const e of engines.splice(0)) await e.stop();
  for (const h of homes) removeHome(h);
  homes.clear();
});

async function start(o: Parameters<typeof startTestEngine>[0]) {
  const e = await startTestEngine(o);
  engines.push(e);
  homes.add(e.home);
  return e;
}

/** A project and a thread whose first message starts a turn at once. */
async function threadWithTurn(e: TestEngine) {
  const { projectId } = await ok(e, "project.add", { path: e.projectDir });
  const r = await ok(e, "thread.create", {
    projectId,
    binding: BINDING,
    checkout: { kind: "projectFolder" },
    message: { text: "do the thing" },
  });
  return { threadId: r.threadId as string, turnId: r.turnId as string };
}

const turnOf = async (e: TestEngine, threadId: string, turnId: string) =>
  (await threadOf(e, threadId)).turns.find((t) => t.id === turnId);

describe("engine lifecycle", () => {
  it("after a crash mid-send, restarts with delivery unknown and resends nothing", async () => {
    const script = { turns: [turn("manual").sleep(8_000).end()] };
    const first = await start({ script });
    const { threadId, turnId } = await threadWithTurn(first);
    await until(async () => (await turnOf(first, threadId, turnId))?.delivery === "inFlight");
    expect(first.counts.sends).toBe(1);
    // A crash: nothing more reaches the store, then the process goes.
    await first.composed.engine.halt();
    await first.stop();

    const second = await start({ script, home: first.home });
    expect(await turnOf(second, threadId, turnId)).toMatchObject({
      status: "unresolved",
      delivery: "unknown",
    });
    expect((await threadOf(second, threadId)).thread.hold).toMatchObject({
      reason: "deliveryUnknown",
    });
    await second.composed.engine.settle();
    expect(second.counts).toEqual({ opens: 0, sends: 0, responds: 0 });
  });

  // Found live (M1.9): the port opens before detection ends, and a send in that window answered
  // PROVIDER_UNAVAILABLE for an installed provider (a reopened app sending a kept draft at once).
  it("a send right after start-up waits for provider detection instead of failing", async () => {
    const e = await start({
      script: { turns: [turn().text("hi").end()] },
      detectDelayMs: 300,
      detectWaitMs: 0,
    });
    expect(e.composed.providers.info("codex")).toBeNull();
    const { threadId, turnId } = await threadWithTurn(e);
    await until(async () => (await turnOf(e, threadId, turnId))?.status === "completed");
  });

  it("drain(wait) lets the running turn finish, refuses new work, then stops", async () => {
    // If the turn ended before the drain assertions below, the engine would stop before the
    // "draining" notice can arrive.
    const work = hold();
    const e = await start({
      script: { turns: [turn().text("working").step(work.step).text(" done").end()] },
      timings: { drainPollMs: 20 },
    });
    const c = e.client();
    clients.push(c);
    await until(() => c.store.getSnapshot().connection.phase === "ready");
    const { threadId, turnId } = await threadWithTurn(e);
    await until(async () => (await turnOf(e, threadId, turnId))?.status === "running");
    expect((await e.http("GET", "/admin/status", { secret: true })).body).toEqual({
      state: "ready",
      activeWork: 1,
      openRequests: 0,
    });

    const drained = await e.http("POST", "/admin/drain", { secret: true, body: { mode: "wait" } });
    expect(drained).toEqual({ status: 202, body: { state: "draining" } });
    expect((await e.http("POST", "/auth/ticket", { secret: true })).status).toBe(503);
    const refused = await c.call("project.add", { path: e.projectDir }).catch((err) => err);
    expect(refused).toMatchObject({ code: "ENGINE_DRAINING" });
    await until(() => c.store.getSnapshot().lastNotice?.kind === "draining");
    expect(e.stops).toEqual([]);
    work.release();

    await until(() => e.stops.includes("drain(wait)"));
    await until(() => c.store.getSnapshot().connection.lastClose?.code === 4009);
    // The engine stops, closing its store, the moment the turn ends, so polling the turn here
    // raced the stop and failed under load with StoreClosed. Read it from a fresh engine on the
    // same home instead: the turn finished, it wasn't interrupted.
    await e.stop();
    const after = await start({ script: { turns: [] }, home: e.home });
    expect(await turnOf(after, threadId, turnId)).toMatchObject({ status: "completed" });
  });

  it("drain(stop) interrupts the running turn and stops well before it would end", async () => {
    const e = await start({
      script: { turns: [turn().text("working").sleep(8_000).end()] },
      timings: { drainPollMs: 20 },
    });
    const { threadId, turnId } = await threadWithTurn(e);
    await until(async () => (await turnOf(e, threadId, turnId))?.status === "running");
    const t0 = Date.now();
    await e.http("POST", "/admin/drain", { secret: true, body: { mode: "stop" } });
    await until(async () => (await turnOf(e, threadId, turnId))?.status === "interrupted");
    await until(() => e.stops.includes("drain(stop)"));
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  // The reopened app's Stop them: after drain(wait) no window gets in to answer.
  it("drain(stop) after drain(wait) ends a turn that waits for an answer, and status counts it", async () => {
    const e = await start({
      script: { turns: [turn().approval("a1", "Run it", "echo hi").text("done").end()] },
      timings: { drainPollMs: 20 },
    });
    const { threadId, turnId } = await threadWithTurn(e);
    const status = async () => (await e.http("GET", "/admin/status", { secret: true })).body;
    await until(async () => ((await status()) as { openRequests: number }).openRequests === 1);
    await e.http("POST", "/admin/drain", { secret: true, body: { mode: "wait" } });
    expect(await status()).toEqual({ state: "draining", activeWork: 1, openRequests: 1 });

    await e.http("POST", "/admin/drain", { secret: true, body: { mode: "stop" } });
    await until(() => e.stops.includes("drain(stop)"));
    await e.stop();
    const after = await start({ script: { turns: [] }, home: e.home });
    expect(await turnOf(after, threadId, turnId)).toMatchObject({ status: "interrupted" });
  });

  it("exits when idle, but not while a client is connected", async () => {
    const e = await start({
      script: { turns: [] },
      timings: { idleMs: 200, idleCheckMs: 25 },
    });
    const c = e.client();
    clients.push(c);
    await until(() => c.store.getSnapshot().connection.phase === "ready");
    await new Promise((r) => setTimeout(r, 600));
    expect(e.stops).toEqual([]);

    c.close();
    await until(() => e.stops.includes("idle"));
    expect(e.composed.lifecycle.state).toBe("stopping");
  });
});
