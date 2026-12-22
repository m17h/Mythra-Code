// M1.9 (PC): a provider's process killed under a running engine, as its own crash or Task Manager
// would. The composed engine runs here, with the fake provider behind mythra-spawn, so a session is
// a real process tree; the test ends it through the handle the engine started it with. Needs a
// current mythra-spawn build; skips cleanly without one.
import { turn } from "@mythra/provider-kit";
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
import {
  descendants,
  describeProcs,
  findSpawnHelper,
  untilGone,
} from "./testing/engine-process.ts";

const helper = findSpawnHelper();
const spawnHelper = "skip" in helper ? "" : helper.bin;

let e: TestEngine | undefined;
afterEach(async () => {
  await e?.stop();
  if (e) removeHome(e.home);
  e = undefined;
});

async function startThread(e: TestEngine): Promise<string> {
  const { projectId } = await ok(e, "project.add", { path: e.projectDir });
  const { threadId } = await ok(e, "thread.create", {
    projectId,
    binding: BINDING,
    checkout: { kind: "projectFolder" },
    message: { text: "build it" },
  });
  return threadId as string;
}

/** Ends the first session's process, and waits until all it had started is gone too. */
async function killProvider(e: TestEngine, atLeast: number): Promise<void> {
  const provider = e.processes[0];
  const tree = descendants(provider?.pid ?? 0);
  expect(tree.length, describeProcs(tree)).toBeGreaterThanOrEqual(atLeast);
  provider?.kill();
  const left = await untilGone(tree);
  expect(left, `left from the provider's tree:\n${describeProcs(left)}`).toEqual([]);
}

describe.skipIf("skip" in helper)("a provider's process killed under a running engine", () => {
  it("with a tool at work and an approval open: the turn fails, nothing is sent by itself, and the next message resumes", async () => {
    e = await startTestEngine({
      spawnHelper,
      script: {
        turns: [
          turn()
            .tool("t1", "command", "build", { cmd: "build" })
            .process()
            .approval("a1", "Run it", "echo hi")
            .text("done")
            .end(),
        ],
        resumeTurns: [turn().text("back").end()],
      },
    });
    const fx = e;
    const threadId = await startThread(fx);
    const request = await until(async () => (await threadOf(fx, threadId)).requests[0]);
    await ok(fx, "turn.send", { threadId, input: { text: "next" } });
    await killProvider(fx, 2);

    await until(async () => (await threadOf(fx, threadId)).thread.activeTurnId === null);
    const after = await threadOf(fx, threadId);
    expect(after.turns).toMatchObject([
      { status: "failed", endReason: "processExited", error: { kind: "crash" } },
    ]);
    const tool = after.items.find((i) => i.type === "tool");
    expect(tool?.type === "tool" && tool.status).toBe("cancelled");
    expect(after.requests).toEqual([]);
    const answer = { requestId: request.id, answer: { kind: "approval", optionId: "allow" } };
    await expect(ok(fx, "request.answer", answer, request.rev)).rejects.toThrow("REQUEST_EXPIRED");
    expect(after.checkout?.lease.state).toBe("free");
    expect(after.queue).toMatchObject([
      { state: "held", hold: { reason: "priorTurnNotCompleted" } },
    ]);
    expect(fx.counts).toEqual({ opens: 1, sends: 1, responds: 0 });

    const queued = after.queue[0];
    await ok(fx, "queue.release", { queueEntryId: queued?.id, rebind: true }, queued?.rev);
    await until(async () =>
      (await threadOf(fx, threadId)).items.some((i) => i.type === "assistant" && i.text === "back"),
    );
    expect(fx.counts).toEqual({ opens: 2, sends: 2, responds: 0 });
  });

  it("before it confirmed a send: delivery unknown, held for the user, never sent again", async () => {
    e = await startTestEngine({
      spawnHelper,
      script: { turns: [turn("manual").sleep(600_000).end()] },
    });
    const fx = e;
    const threadId = await startThread(fx);
    await until(async () => (await threadOf(fx, threadId)).turns[0]?.delivery === "inFlight");
    await killProvider(fx, 1);
    await until(async () => (await threadOf(fx, threadId)).turns[0]?.status === "unresolved");
    await fx.composed.engine.settle();
    const after = await threadOf(fx, threadId);
    expect(after.turns).toMatchObject([{ status: "unresolved", delivery: "unknown" }]);
    expect(after.thread.hold).toMatchObject({ reason: "deliveryUnknown" });
    expect(fx.counts).toEqual({ opens: 1, sends: 1, responds: 0 });
  });
});
