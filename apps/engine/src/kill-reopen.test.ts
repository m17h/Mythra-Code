// M1.9 (PC): kill-and-reopen with a real engine process. The fake provider plays Claude and Codex
// (no paid calls) and starts through mythra-spawn, as real provider trees do. One engine holds a
// turn with a running tool and an open approval, a queued message, a draft, a send still waiting
// for its start reply, and a Run session; it is then killed by the PID this test spawned and
// started again on the same home. Checks lifecycle.md §10.4 and I-E5 end to end, through the same
// client reconnecting. Needs a current mythra-spawn build; skips cleanly without one. The window
// side (the shell killed while the engine lives on) runs in-process and always.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import type { EntityOf, MythraClient } from "@mythra/client";
import { type FakeScript, turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { BINDING, removeHome, startTestEngine } from "./test-support.ts";
import {
  connectClient,
  descendants,
  describeProcs,
  FAKE_MAIN,
  findSpawnHelper,
  startEngineProcess,
  until,
  untilGone,
} from "./testing/engine-process.ts";

const RUN = `node -e "setInterval(()=>console.log('tick'),100)"`;
const ASK = { model: "fake-model", permissionMode: "ask" } as const;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function engineOn(home: string, helper: string, scripts: Record<string, FakeScript>) {
  return startEngineProcess({
    main: FAKE_MAIN,
    home,
    env: { MYTHRA_SPAWN: helper, MYTHRA_FAKE_SCRIPTS: JSON.stringify(scripts) },
  }).then((e) => {
    cleanups.push(async () => {
      await e.stop(10_000);
    });
    return e;
  });
}

const S = (c: MythraClient) => c.store.getSnapshot();
const turnOf = (c: MythraClient, id: string) => S(c).entities.turn.get(id);
const topicLive = (c: MythraClient, key: string) => S(c).topics.get(key)?.phase === "live";
/** The fake calls made by one engine process (see fake-engine.ts). */
const callsOf = (home: string, pid: number) =>
  readFileSync(join(home, "fake-calls.log"), "utf8")
    .split("\n")
    .filter((l) => l.startsWith(`${pid} `));

describe("kill and reopen (M1.9, PC)", () => {
  it("recovers every kind of in-flight work after the engine process is killed", async (ctx) => {
    const helper = findSpawnHelper();
    if ("skip" in helper) return ctx.skip(helper.skip);
    const root = mkdtempSync(join(tmpdir(), "mythra-kill-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const home = join(root, "home");
    const dirs = { a: join(root, "a"), b: join(root, "b") };
    for (const d of Object.values(dirs)) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "notes.txt"), "hello\n");
    }

    const first = await engineOn(home, helper.bin, {
      // Thread A: a running tool, then an approval that is never answered.
      codex: {
        turns: [
          turn()
            .tool("t1", "command", "long job", { cmd: "build" })
            .approval("a1", "Run it", "echo hi")
            .text("done")
            .end(),
        ],
      },
      // Thread B: the send is written but the start reply never comes (delivery in flight).
      claude: { turns: [turn("manual").sleep(30_000).end()] },
    });
    const c = connectClient(home);
    cleanups.push(() => c.close());
    await until(() => S(c).connection.phase === "ready", 10_000, "the client");

    const add = async (path: string) => {
      const { projectId } = (await c.call("project.add", { path })).result as { projectId: string };
      await c.call("project.trust", { projectId, trusted: true });
      return projectId;
    };
    const create = async (projectId: string, provider: "claude" | "codex") => {
      const r = (
        await c.call("thread.create", {
          projectId,
          binding: { provider, ...ASK },
          checkout: { kind: "projectFolder" },
          message: { text: `go ${provider}` },
        })
      ).result as { threadId: string; turnId: string };
      return { ...r, sub: c.subscribe("thread", { threadId: r.threadId }) };
    };
    const projectA = await add(dirs.a);
    const a = await create(projectA, "codex");
    const b = await create(await add(dirs.b), "claude");
    const request = await until(
      () =>
        [...S(c).entities.request.values()].find(
          (r) => r.threadId === a.threadId && r.state === "open",
        ),
      10_000,
      "the approval",
    );
    expect(
      [...S(c).entities.item.values()].some((i) => i.type === "tool" && i.status === "running"),
    ).toBe(true);
    const queued = (await c.call("turn.send", { threadId: a.threadId, input: { text: "next" } }))
      .result as { queueEntryId: string };
    await c.call("draft.set", { threadId: a.threadId, text: "half-typed", attachments: [] });
    await until(() => turnOf(c, b.turnId)?.delivery === "inFlight", 10_000, "B in flight");

    await c.call("runConfig.set", { projectId: projectA, run: RUN, beforeEachRun: null });
    const run = (await c.call("runSession.start", { threadId: a.threadId })).result as {
      runSessionId: string;
      outputId: string;
    };
    c.subscribe("output", { outputId: run.outputId });
    await until(
      () => /tick/.test(S(c).outputs.get(run.outputId)?.tail ?? ""),
      10_000,
      "Run output",
    );

    // The crash: TerminateProcess on our engine PID. Every process it started must go with it.
    const tree = descendants(first.pid);
    const runPid = S(c).entities.runSession.get(run.runSessionId)?.pid;
    expect(tree.some((p) => p.pid === runPid)).toBe(true);
    expect(tree.filter((p) => p.name.toLowerCase() === "node.exe").length).toBeGreaterThanOrEqual(
      3,
    );
    await first.kill();
    const left = await untilGone(tree);
    expect(left, `left from the killed engine's tree:\n${describeProcs(left)}`).toEqual([]);
    await until(() => S(c).connection.phase !== "ready", 5_000, "the client to notice");

    // Reopen on the same home. The new fake scripts would answer anything sent; nothing must be.
    const second = await engineOn(home, helper.bin, {
      codex: { turns: [turn().text("after the restart").end()] },
      claude: { turns: [turn().text("must not run").end()] },
    });
    await until(() => topicLive(c, a.sub.key) && topicLive(c, b.sub.key), 10_000, "a resnapshot");

    const ta = turnOf(c, a.turnId) as EntityOf<"turn">;
    expect(ta).toMatchObject({
      status: "interrupted",
      endReason: "engineLost",
      delivery: "accepted",
    });
    const tools = [...S(c).entities.item.values()].filter(
      (i) => i.threadId === a.threadId && i.type === "tool",
    );
    expect(tools.map((i) => (i.type === "tool" ? i.status : null))).toEqual(["cancelled"]);
    expect(S(c).entities.queueEntry.get(queued.queueEntryId)).toMatchObject({
      state: "held",
      hold: { reason: "engineRestart" },
    });
    expect(S(c).entities.draft.get(a.threadId)?.text).toBe("half-typed");
    // The snapshot carries only open and claimed requests; a late answer is refused.
    expect(S(c).entities.request.get(request.id)).toBeUndefined();
    await expect(
      c.call(
        "request.answer",
        { requestId: request.id, answer: { kind: "approval", optionId: "allow" } },
        { expectRev: Number(request.rev) },
      ),
    ).rejects.toMatchObject({ code: "REQUEST_EXPIRED" });

    expect(turnOf(c, b.turnId)).toMatchObject({ status: "unresolved", delivery: "unknown" });
    expect(S(c).entities.thread.get(b.threadId)?.hold).toMatchObject({ reason: "deliveryUnknown" });
    expect(S(c).entities.runSession.get(run.runSessionId)?.status).toBe("lost");
    expect(callsOf(home, second.pid)).toEqual([]); // I-E5: nothing resent on its own

    // Releasing the held message is the user's call; then it, and only it, is sent once.
    await c.call("queue.release", { queueEntryId: queued.queueEntryId, rebind: true });
    const next = await until(
      () =>
        [...S(c).entities.turn.values()].find(
          (t) => t.threadId === a.threadId && t.origin === "queue",
        ),
      10_000,
      "the released turn",
    );
    await until(() => turnOf(c, next.id)?.status === "completed", 10_000, "it to complete");
    expect(callsOf(home, second.pid).filter((l) => l.includes(" send "))).toEqual([
      `${second.pid} send codex next`,
    ]);
  }, 60_000);

  // M1's deliverable: "the shell is killed and reopened, the approval is answered exactly once".
  it("a window killed mid-approval: the reopened one answers it exactly once", async () => {
    let socket: Duplex | null = null;
    const e = await startTestEngine({
      script: { turns: [turn().approval("a1", "Run it", "echo hi").text("done").end()] },
      ws: { onSocket: (s) => (socket ??= s) },
    });
    cleanups.push(async () => {
      await e.stop();
      removeHome(e.home);
    });
    const old = e.client();
    cleanups.push(() => old.close());
    await until(() => S(old).connection.phase === "ready", 5_000, "the first window");
    const { projectId } = (await old.call("project.add", { path: e.projectDir })).result as {
      projectId: string;
    };
    const { threadId, turnId } = (
      await old.call("thread.create", {
        projectId,
        binding: BINDING,
        checkout: { kind: "projectFolder" },
        message: { text: "go" },
      })
    ).result as { threadId: string; turnId: string };
    old.subscribe("thread", { threadId });
    await until(
      () => [...S(old).entities.request.values()].some((r) => r.state === "open"),
      5_000,
      "the approval",
    );
    // The window dies: its socket is gone without a close frame, and it never comes back.
    (socket as Duplex | null)?.destroy();
    old.close();

    const reopened = e.client();
    cleanups.push(() => reopened.close());
    reopened.subscribe("thread", { threadId });
    const req = await until(
      () => [...S(reopened).entities.request.values()].find((r) => r.state === "open"),
      5_000,
      "the approval in the new window's snapshot",
    );
    const answer = { requestId: req.id, answer: { kind: "approval" as const, optionId: "allow" } };
    const commandId = reopened.newCommandId();
    const first = await reopened.call("request.answer", answer, {
      commandId,
      expectRev: Number(req.rev),
    });
    // A re-send after a lost reply gets the stored receipt; a second answer loses.
    const resent = await reopened.call("request.answer", answer, {
      commandId,
      expectRev: Number(req.rev),
    });
    expect(resent).toMatchObject({ duplicate: true, result: first.result });
    await expect(
      reopened.call("request.answer", answer, { expectRev: Number(req.rev) }),
    ).rejects.toMatchObject({ code: "REQUEST_ALREADY_CLAIMED" });
    await until(() => turnOf(reopened, turnId)?.status === "completed", 5_000, "the turn");
    expect(e.counts).toMatchObject({ sends: 1, responds: 1 });
  });
});
