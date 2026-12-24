// M1.9: the engine killed in the middle of everything at once. One real engine process has a
// turn with a running tool and an open approval, a queued message, a draft and a Run session; a send
// its provider hasn't confirmed; an answer the user gave that its provider hasn't got; and a parent
// agent with four sub-agents (one that has finished, one at work, one whose provider is still
// opening, one whose worktree is being made) and a thread it launched, whose worktree is being made
// too. The engine is killed, by the process this test spawned, and a new one starts on the same home
// (lifecycle.md §10.4, I-E5). The fake provider plays them all (no paid calls), through mythra-spawn
// as real provider trees do. Needs a current mythra-spawn build; skips without one.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { EntityOf } from "@mythra/client";
import { git } from "@mythra/git/testing";
import type { ProviderId } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call } from "./mcp/testing.ts";
import { findSpawnHelper, HELPER_NAME, type ProcInfo } from "./testing/engine-process.ts";
import { armHold, clearHolds, heldAt } from "./testing/holds.ts";
import { KillFixture, type StartedThread } from "./testing/kill-fixture.ts";

const RUN = `node -e "setInterval(()=>console.log('tick'),100)"`;
const ALLOW = { kind: "approval", optionId: "allow" } as const;

/** What each provider plays before the kill: every thread and sub-agent on it plays the same. */
const BEFORE = {
  codex: {
    // A sub-agent's result can't be steered into its turn, so it waits for the turn's end.
    caps: { midTurnSafe: false },
    turns: [
      turn()
        .tool("t1", "command", "long job", { cmd: "build" })
        .process()
        .approval("a1", "Run it", "echo hi")
        .text("done")
        .end(),
    ],
  },
  // The send is written, but the start reply never comes: its delivery stays in flight.
  claude: { turns: [turn("manual").sleep(600_000).end()] },
  cursor: { turns: [turn().approval("a1", "Edit it").text("done").end()] },
  openrouter: { turns: [turn().text("the sub-agent's findings").end()] },
};
/** The new engine's providers would answer anything they're sent; nothing must be. */
const reply = { turns: [turn().text("after the restart").end()] };
const AFTER = { codex: reply, claude: reply, cursor: reply, openrouter: reply };

type Request = EntityOf<"request">;
type SubAgent = { taskId: string; childThreadId: string };

const helper = findSpawnHelper();
let f: KillFixture;
/** What ran below the engine when it was killed. */
let tree: ProcInfo[];
/** The running tool, the open approval, the queued message, the draft and the Run session. */
let busy: StartedThread;
let approval: Request;
let queueEntryId: string;
let run: { runSessionId: string; outputId: string };
let runPid: number | null | undefined;
/** The send its provider hasn't confirmed. */
let sending: StartedThread;
/** The answer its provider hasn't got. */
let answered: StartedThread;
let claimed: Request;
let answer: Promise<unknown>;
/** The parent agent, its sub-agents, and the thread it launched. */
let parent: StartedThread;
let finished: SubAgent;
let working: SubAgent;
let asked: Request;
let opening: SubAgent;
let making: SubAgent;
let launched: string;

const answerArgs = (r: Request) => ({ requestId: r.id, answer: ALLOW });
const childTask = (s: SubAgent) => f.state.entities.childTask.get(s.taskId);
const turnsOf = (threadId: string) =>
  [...f.state.entities.turn.values()].filter((t) => t.threadId === threadId);
const callsNow = (kind: string) => f.calls(f.engine.pid).filter((c) => c.startsWith(`${kind} `));
const onDesk = (threadId: string, kind: string) =>
  [...f.state.entities.deskEntry.values()].find((e) => e.threadId === threadId && e.kind === kind);

/** The user lets a held thread go on: its first message goes to its provider, once. */
async function release(threadId: string, provider: ProviderId, brief: string): Promise<void> {
  expect(f.threadRow(threadId)?.hold).toMatchObject({ reason: "engineRestart" });
  expect(turnsOf(threadId)).toMatchObject([{ status: "queued", delivery: "notSent" }]);
  await f.client.call("thread.releaseHold", { threadId });
  await f.until("its turn", () => turnsOf(threadId).some((t) => t.status === "completed"));
  expect(callsNow(`send ${provider}`).filter((c) => c.includes(brief))).toHaveLength(1);
}

/** A project folder of its own (its checkout lease is the thread's alone). */
async function folder(name: string): Promise<string> {
  const dir = join(f.root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "notes.txt"), "hello\n");
  return f.project(dir);
}

async function startBusy(): Promise<void> {
  const projectId = await folder("busy");
  const where = { projectId, provider: "codex", checkout: "projectFolder" } as const;
  busy = await f.thread({ ...where, text: "build" });
  const { threadId } = busy;
  approval = await f.openRequest(threadId);
  const sent = await f.client.call("turn.send", { threadId, input: { text: "next" } });
  ({ queueEntryId } = sent.result as { queueEntryId: string });
  await f.client.call("draft.set", { threadId, text: "half-typed", attachments: [] });
  const save = [{ name: "App", run: RUN, beforeEachRun: null }];
  await f.client.call("runConfig.edit", { projectId, save });
  run = (await f.client.call("runSession.start", { threadId })).result as typeof run;
  f.client.subscribe("output", { outputId: run.outputId });
  await f.until("the Run's output", () =>
    /tick/.test(f.state.outputs.get(run.outputId)?.tail ?? ""),
  );
  runPid = f.state.entities.runSession.get(run.runSessionId)?.pid;
}

async function startSending(): Promise<void> {
  const where = { projectId: await folder("sending"), checkout: "projectFolder" } as const;
  sending = await f.thread({ ...where, provider: "claude", text: "go" });
  await f.until("the send", () => f.turnRow(sending.turnId)?.delivery === "inFlight");
}

async function startAnswered(): Promise<void> {
  const where = { projectId: await folder("answered"), checkout: "projectFolder" } as const;
  answered = await f.thread({ ...where, provider: "cursor", text: "edit" });
  claimed = await f.openRequest(answered.threadId);
  armHold(f.home, { id: "answer", step: "answer cursor", when: "before" });
  answer = f.client.call("request.answer", answerArgs(claimed)).then(
    (r) => r.result,
    (e) => e,
  );
  await f.until("the answer to be claimed", () => heldAt(f.home).includes("answer"));
}

/** The parent agent, on a Git project, and its side of `/mcp`. */
async function startParent(): Promise<Client> {
  const projectId = await f.project(f.repo("parent"));
  const where = { projectId, checkout: "projectFolder" } as const;
  parent = await f.thread({ ...where, provider: "codex", text: "go" });
  await f.openRequest(parent.threadId);
  return f.agent("codex");
}

async function startSubAgents(agent: Client): Promise<void> {
  const use = async <T>(tool: string, args: Record<string, unknown>): Promise<T> => {
    const r = await call<T>(agent, tool, args);
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    return r.body;
  };
  const delegate = async (providerId: string, isolation: string, task: string) => {
    const s = await use<SubAgent>("mythra_delegate", { task, target: { providerId }, isolation });
    f.client.subscribe("thread", { threadId: s.childThreadId });
    return s;
  };
  finished = await delegate("openrouter", "shared", "Find out");
  await f.until("the sub-agent to finish", () => childTask(finished)?.status === "completed");
  await f.until("its result to wait", () => childTask(finished)?.delivery === "claimed");
  working = await delegate("cursor", "shared", "Edit the notes");
  asked = await f.openRequest(working.childThreadId);
  await f.until("the parent to be asked", () => childTask(working)?.status === "blocked");
  const cwd = join(f.root, "parent");
  armHold(f.home, { id: "opening", step: "open claude", cwd, when: "before" });
  opening = await delegate("claude", "shared", "Look it up");
  await f.until("its provider to open", () => heldAt(f.home).includes("opening"));
  // The parent's own edit, uncommitted: both worktrees start from it.
  writeFileSync(join(cwd, "notes.txt"), "the parent's edit\n");
  armHold(f.home, { id: "making", step: "git read-tree --reset -u", when: "before" });
  making = await delegate("cursor", "worktree", "Edit them elsewhere");
  ({ threadId: launched } = await use<StartedThread>("mythra_thread_launch", {
    brief: "Edit them on your own",
    target: { providerId: "cursor" },
    isolation: "worktree",
    followUp: { when: "none" },
  }));
  f.client.subscribe("thread", { threadId: launched });
  const made = () => heldAt(f.home).filter((id) => id === "making");
  await f.until("both worktrees", () => made().length === 2);
}

describe.skipIf("skip" in helper)("the engine killed in the middle of everything", () => {
  beforeAll(async () => {
    f = new KillFixture((helper as { bin: string }).bin);
    f.client.subscribe("desk");
    await f.start(BEFORE);
    await Promise.all([
      startBusy(),
      startSending(),
      startAnswered(),
      startParent().then(startSubAgents),
    ]);
    tree = await f.crash();
    clearHolds(f.home);
    await f.start(AFTER);
  }, 90_000);

  afterAll(async () => {
    await f?.close();
  });

  it("takes every process it had started with it, and sends nothing when it starts again", () => {
    // Five provider sessions and the Run, each through its own mythra-spawn; what two of the
    // sessions had started themselves; and the Run's own command.
    expect(tree.filter((p) => p.name === HELPER_NAME).length).toBeGreaterThanOrEqual(6);
    expect(tree.filter((p) => p.commandLine.includes("60_000"))).toHaveLength(2);
    expect(tree.some((p) => p.pid === runPid)).toBe(true);
    expect(f.calls(f.engine.pid)).toEqual([]);
  });

  it("a running turn with an open approval: both are over, and a late answer is refused", async () => {
    expect(f.turnRow(busy.turnId)).toMatchObject({
      status: "interrupted",
      endReason: "engineLost",
      delivery: "accepted",
    });
    const tools = f.items(busy.threadId).filter((i) => i.type === "tool");
    expect(tools.map((i) => (i.type === "tool" ? i.status : null))).toEqual(["cancelled"]);
    // The snapshot carries only open and claimed requests.
    expect(f.state.entities.request.get(approval.id)).toBeUndefined();
    const late = f.client.call("request.answer", answerArgs(approval), {
      expectRev: Number(approval.rev),
    });
    await expect(late).rejects.toMatchObject({ code: "REQUEST_EXPIRED" });
    expect(f.checkoutOf(busy.threadId)?.lease.state).toBe("free");
    expect(f.state.entities.runSession.get(run.runSessionId)?.status).toBe("lost");
    expect(f.state.entities.draft.get(busy.threadId)?.text).toBe("half-typed");
  });

  it("a send its provider hadn't confirmed: unknown, held for the user, never sent again", () => {
    expect(f.turnRow(sending.turnId)).toMatchObject({ status: "unresolved", delivery: "unknown" });
    expect(f.threadRow(sending.threadId)?.hold).toMatchObject({ reason: "deliveryUnknown" });
    expect(onDesk(sending.threadId, "deliveryUnknown")).toBeDefined();
  });

  it("an answer its provider hadn't got: over with its turn, and never given again", async () => {
    // The window sent its command again when it reconnected: that only reads back the claim.
    expect(await answer).toEqual({ state: "claimed" });
    expect(f.turnRow(answered.turnId)).toMatchObject({ status: "interrupted" });
    const again = f.client.call("request.answer", answerArgs(claimed), {
      expectRev: Number(claimed.rev),
    });
    await expect(again).rejects.toMatchObject({ code: "REQUEST_EXPIRED" });
    expect(callsNow("answer")).toEqual([]);
    expect(f.checkoutOf(answered.threadId)?.lease.state).toBe("free");
  });

  it("a sub-agent at work: interrupted by the restart, its request expired unanswered", async () => {
    expect(f.turnRow(parent.turnId)).toMatchObject({ status: "interrupted" });
    expect(turnsOf(working.childThreadId).map((t) => t.status)).toEqual(["interrupted"]);
    expect(childTask(working)).toMatchObject({
      status: "interrupted",
      stopCause: "engineRestart",
    });
    const { requests } = await f.client.call("child.requests", { threadId: parent.threadId });
    expect(requests.map((r) => [r.id, r.state])).toEqual([[asked.id, "expired"]]);
    // The parent's thread and its shared sub-agents held one lease.
    expect(f.checkoutOf(parent.threadId)?.lease.state).toBe("free");
  });

  it("the results of both sub-agents: held for the user, and given to the parent once", async () => {
    // One was waiting for the parent's turn to end when the engine died, one is the restart's own.
    const { threadId } = parent;
    const held = onDesk(threadId, "childResultsHeld");
    expect(held?.detail).toMatch(/^2 sub-agent results are held/);
    expect(turnsOf(threadId)).toHaveLength(1);
    await f.client.call("child.deliverHeld", { parentThreadId: threadId });
    await f.until("the parent's run", () =>
      turnsOf(threadId).some((t) => t.origin === "childWake" && t.status === "completed"),
    );
    expect(callsNow("send").filter((c) => /findings.*interrupted/.test(c))).toHaveLength(1);
    expect(turnsOf(threadId)).toHaveLength(2);
    expect(onDesk(threadId, "childResultsHeld")).toBeUndefined();
  });

  // From here on each test lets a thread of its own go on, so they run side by side.
  it.concurrent("a sub-agent nothing was sent to yet: queued again, and sent once released", async () => {
    expect(childTask(opening)?.status).toBe("queued");
    await release(opening.childThreadId, "claude", "Look it up");
    await f.until("the sub-agent", () => childTask(opening)?.status === "completed");
  });

  it.concurrent.each([
    ["a sub-agent", () => making.childThreadId, "Edit them elsewhere"],
    ["a thread it launched", () => launched, "Edit them on your own"],
  ])(
    "%s whose worktree was being made: made again from the parent's files, and sent once released",
    async (_, id, brief) => {
      const threadId = id();
      await f.until("both worktrees", () =>
        [making.childThreadId, launched].every((t) => f.checkoutOf(t)?.setup === "done"),
      );
      const file = join(f.checkoutOf(threadId)?.path ?? "", "notes.txt");
      expect(readFileSync(file, "utf8")).toBe("the parent's edit\n");
      // One branch each: what was made of the first try is gone.
      expect(git(join(f.root, "parent"), "branch", "--list", "mythra/*").split("\n")).toHaveLength(
        2,
      );
      // A launch doesn't record which files it asked for, so the thread says which it got.
      const said = f.notices(threadId, "info").filter((t) => t.includes("it was made again"));
      expect(said).toHaveLength(threadId === launched ? 1 : 0);
      await release(threadId, "cursor", brief);
    },
  );

  it.concurrent("a queued message: held, and sent once when the user releases it", async () => {
    const entry = () => f.state.entities.queueEntry.get(queueEntryId);
    expect(entry()).toMatchObject({ state: "held", hold: { reason: "engineRestart" } });
    await f.client.call("queue.release", { queueEntryId, rebind: true });
    await f.until("the released turn", () =>
      turnsOf(busy.threadId).some((t) => t.origin === "queue" && t.status === "completed"),
    );
    expect(callsNow("send").filter((c) => c === "send codex next")).toHaveLength(1);
  });
});
