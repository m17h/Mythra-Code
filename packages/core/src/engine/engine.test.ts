// End-to-end through `dispatch`: the real engine, store and fake provider child process.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Item, makeId, type ThreadSnapshot } from "@mythra/protocol";
import { hold, turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import type { SubItem } from "./publish.ts";
import { Harness, principal, until } from "./testing/harness.ts";

let h: Harness | null = null;
afterEach(async () => {
  const errors = h?.errors ?? [];
  await h?.close();
  h = null;
  if (errors.length) console.log("ENGINE ERRORS", errors);
});

const terminal = (s: string) =>
  ["completed", "failed", "interrupted", "cancelled", "abandoned"].includes(s);

/** Waits for the turn to reach a terminal status and returns it. */
const ended = (threadId: string, turnId: string) =>
  until(async () => {
    const t = await h?.turn(threadId, turnId);
    return t && terminal(t.status) ? t : null;
  });

describe("engine", () => {
  it("sends a message, streams it into items, and completes", async () => {
    h = await Harness.start({
      turns: [turn().text("Hello streaming world", { chunk: 4 }).usage(12, 5).end()],
    });
    const projectId = await h.project();
    const { threadId } = await h.newThread(projectId);
    const seen: SubItem[] = [];
    const { subscription } = await h.engine.subscribe(
      "thread",
      { threadId },
      {
        wake: () => seen.push(...subscription.take()),
      },
    );
    const thread = (await h.thread(threadId)).thread;
    const sent = await h.ok(
      "turn.send",
      { threadId, input: { text: "hi" } },
      { expectRev: thread.rev },
    );
    const turnId = sent.turnId as string;

    expect(await ended(threadId, turnId)).toMatchObject({
      status: "completed",
      delivery: "accepted",
      endReason: "completed",
    });
    const snap: ThreadSnapshot = await h.thread(threadId);
    const assistant = snap.items.find(
      (i): i is Extract<Item, { type: "assistant" }> => i.type === "assistant",
    );
    expect(assistant).toMatchObject({ text: "Hello streaming world", streaming: false, turnId });
    expect(snap.items.map((i) => i.type)).toEqual(["user", "assistant"]);
    expect(snap.thread).toMatchObject({ activity: "idle", activeTurnId: null });

    // Deltas arrived only after commit, in order, and the stream text matches the item.
    const ops = seen.flatMap((s) => (s.kind === "delta" ? s.ops : []));
    const streamed = ops.flatMap((o) => (o.op === "text" ? [o.append] : [])).join("");
    const created = ops.find(
      (o) => o.op === "upsert" && o.ref.type === "item" && (o.value as Item).type === "assistant",
    );
    expect(
      (created?.op === "upsert" && (created.value as { text: string }).text) + streamed,
    ).toContain("Hello");
    expect(
      ops.some(
        (o) =>
          o.op === "upsert" &&
          o.ref.type === "turn" &&
          (o.value as { status: string }).status === "completed",
      ),
    ).toBe(true);

    const usage = await h.engine.store.all(
      "SELECT input_tokens, output_tokens FROM usage_records WHERE turn_id = ?",
      [turnId],
    );
    expect(usage).toEqual([{ input_tokens: 12, output_tokens: 5 }]);
    expect(await h.desk()).toMatchObject([{ kind: "finished", outcome: "completed" }]);
    subscription.close();
  });

  it("claims an approval once when two clients answer at the same moment", async () => {
    h = await Harness.start({
      turns: [turn().approval("ap-1", "Run the tests", "pnpm test").text("ran").end()],
    });
    const { threadId, turnId } = await h.newThread(await h.project(), "run the tests");
    const req = await until(async () =>
      (await h?.thread(threadId))?.requests.find((r) => r.state === "open"),
    );
    expect((await h.desk()).map((e) => e.kind)).toContain("approval");
    const answer = { kind: "approval", optionId: "allow" };
    const args = { requestId: req.id, answer };
    const [a, b] = await Promise.all([
      h.dispatch("request.answer", args, { expectRev: req.rev, as: principal("alice") }),
      h.dispatch("request.answer", args, { expectRev: req.rev, as: principal("bob") }),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const winner = a.ok ? "local:alice" : "local:bob";
    const loss = a.ok ? b : a;
    expect(!loss.ok && loss.error.data).toMatchObject({
      code: "REQUEST_ALREADY_CLAIMED",
      details: { claimedBy: winner, answerSummary: "allow" },
    });
    expect(await ended(threadId, turnId as string)).toMatchObject({ status: "completed" });
    const row = await h.engine.store.get("SELECT state, claimed_by FROM requests WHERE id = ?", [
      req.id,
    ]);
    expect(row).toEqual({ state: "answered", claimed_by: winner });
    expect(h.counts.responds).toBe(1);
  });

  it("stops a turn while it starts: cancelled before the write, latched after it", async () => {
    const start = hold();
    h = await Harness.start({
      turns: [turn("manual").step(start.step).startReply().text("late").sleep(5_000).end()],
    });
    const projectId = await h.project();
    // Stop while the provider is still starting, before any byte was written: cancelled (T7).
    const release = h.holdOpens();
    const early = await h.newThread(projectId, "never mind");
    await until(
      async () => (await h?.turn(early.threadId, early.turnId as string))?.status === "starting",
    );
    expect(await h.ok("turn.stop", { threadId: early.threadId })).toEqual({ latched: false });
    release();
    expect(await ended(early.threadId, early.turnId as string)).toMatchObject({
      status: "cancelled",
      delivery: "notSent",
    });

    // Stop while the input is in flight: latched, then delivered as an interrupt on the start reply (T8/T10).
    const { threadId, turnId } = await h.newThread(projectId, "go");
    await until(async () => {
      const t = await h?.turn(threadId, turnId as string);
      return t?.status === "starting" && t.delivery === "inFlight";
    });
    expect(await h.ok("turn.stop", { threadId })).toEqual({ latched: true });
    start.release();
    expect(await ended(threadId, turnId as string)).toMatchObject({
      status: "interrupted",
      endReason: "userStop",
      delivery: "accepted",
      stopRequested: true,
    });
    expect(h.counts.sends).toBe(1);
  });

  it("completes a turn whose end arrives before its start reply", async () => {
    h = await Harness.start({ turns: [turn("manual").end().startReply()] });
    const { threadId, turnId } = await h.newThread(await h.project(), "quick");
    expect(await ended(threadId, turnId as string)).toMatchObject({
      status: "completed",
      delivery: "accepted",
    });
    expect((await h.thread(threadId)).thread.hold).toBeNull();
  });

  it("after a crash mid-send, shows delivery unknown and never resends on its own", async () => {
    h = await Harness.start({
      turns: [turn("manual").sleep(8_000).end()],
      resumeTurns: [turn().text("retried").end()],
    });
    const { threadId, turnId } = await h.newThread(await h.project(), "deploy it");
    await until(async () => (await h?.turn(threadId, turnId as string))?.delivery === "inFlight");
    await h.crashAndRestart();

    const snap = await h.thread(threadId);
    expect(snap.turns.find((t) => t.id === turnId)).toMatchObject({
      status: "unresolved",
      delivery: "unknown",
    });
    expect(snap.thread).toMatchObject({
      activity: "unresolved",
      hold: { reason: "deliveryUnknown" },
    });
    expect((await h.desk()).map((e) => e.kind)).toEqual(["deliveryUnknown"]);
    await h.engine.settle();
    expect(h.counts.sends).toBe(1);

    // Only the user's choice sends it again.
    const { newTurnId } = await h.ok(
      "turn.resolve",
      { turnId, decision: "retry" },
      { expectRev: snap.thread.rev },
    );
    expect(await ended(threadId, newTurnId as string)).toMatchObject({
      status: "completed",
      origin: "retry",
    });
    expect(h.counts.sends).toBe(2);
  });

  it("holds a queued message whose binding changed, and dispatches it after a rebind", async () => {
    const first = hold();
    h = await Harness.start({
      turns: [turn().step(first.step).text("first").end(), turn().text("second").end()],
    });
    const { threadId, turnId } = await h.newThread(await h.project(), "first");
    await until(async () => (await h?.turn(threadId, turnId as string))?.status === "running");
    let snap = await h.thread(threadId);
    const { queueEntryId } = await h.ok(
      "turn.send",
      { threadId, input: { text: "second" } },
      { expectRev: snap.thread.rev },
    );
    snap = await h.thread(threadId);
    await h.ok(
      "thread.update",
      { threadId, binding: { model: "fake-model-2" } },
      { expectRev: snap.thread.rev },
    );
    first.release();

    const held = await until(async () =>
      (await h?.thread(threadId))?.queue.find((q) => q.state === "held"),
    );
    expect(held).toMatchObject({
      id: queueEntryId,
      hold: {
        reason: "contextChanged",
        diff: { model: { queued: "fake-model", current: "fake-model-2" } },
      },
    });
    expect(await h.turn(threadId, turnId as string)).toMatchObject({ status: "completed" });
    expect((await h.thread(threadId)).thread.activity).toBe("held");
    expect((await h.desk()).map((e) => e.kind)).toEqual(["queueHeld"]);

    await h.ok("queue.release", { queueEntryId, rebind: true }, { expectRev: held.rev });
    const second = await until(async () =>
      (await h?.thread(threadId))?.turns.find((t) => t.origin === "queue" && terminal(t.status)),
    );
    expect(second).toMatchObject({
      status: "completed",
      queueEntryId,
      binding: { model: "fake-model-2" },
    });
  });

  it("answers a retried command id with its stored receipt, applied or refused", async () => {
    h = await Harness.start({ turns: [turn().text("once").end()] });
    const addId = randomUUID();
    const add = await h.dispatch("project.add", { path: h.projectDir }, { id: addId });
    const again = await h.dispatch("project.add", { path: h.projectDir }, { id: addId });
    expect(add.ok && again.ok).toBe(true);
    expect(again.ok && again.result).toMatchObject({
      duplicate: true,
      commandId: addId,
      result: add.ok && (add.result as { result: unknown }).result,
    });

    const { threadId } = await h.newThread(await h.project());
    const rev = (await h.thread(threadId)).thread.rev;
    const sendId = randomUUID();
    const args = { threadId, input: { text: "x" } };
    const s1 = await h.dispatch("turn.send", args, { id: sendId, expectRev: rev });
    const s2 = await h.dispatch("turn.send", args, { id: sendId, expectRev: rev });
    const r1 = s1.ok ? (s1.result as { result: { turnId: string } }).result : null;
    expect(s2.ok && s2.result).toMatchObject({ duplicate: true, result: r1 });
    await ended(threadId, r1?.turnId as string);
    expect((await h.thread(threadId)).turns).toHaveLength(1);
    expect(h.counts.sends).toBe(1);

    const stopId = randomUUID();
    const refused = await h.dispatch("turn.stop", { threadId }, { id: stopId });
    const refusedAgain = await h.dispatch("turn.stop", { threadId }, { id: stopId });
    expect(!refused.ok && refused.error.data.code).toBe("INVALID_STATE");
    expect(refusedAgain).toEqual(refused);
    const reused = await h.dispatch(
      "turn.stop",
      { threadId, turnId: makeId("TurnId", "X1") },
      { id: stopId },
    );
    expect(!reused.ok && reused.error.data.code).toBe("COMMAND_ID_REUSED");
  });

  it("makes a second thread on the same checkout wait for the writer lease", async () => {
    const writing = hold();
    h = await Harness.start({ turns: [turn().step(writing.step).text("writing").end()] });
    const projectId = await h.project();
    const a = await h.newThread(projectId, "A writes");
    await until(async () => (await h?.turn(a.threadId, a.turnId as string))?.status === "running");
    const b = await h.newThread(projectId, "B writes too");
    await until(async () => {
      const t = await h?.turn(b.threadId, b.turnId as string);
      return t?.status === "queued" && t.waitingFor === "lease";
    });
    const project = await h.snapshot<{ checkouts: { lease: unknown }[] }>("project", { projectId });
    expect(project.checkouts).toHaveLength(1);
    expect(project.checkouts[0]?.lease).toMatchObject({
      state: "held",
      writer: { kind: "turnGroup", threadId: a.threadId },
    });
    writing.release();
    const aDone = await ended(a.threadId, a.turnId as string);
    const bDone = await ended(b.threadId, b.turnId as string);
    expect(bDone.status).toBe("completed");
    expect((bDone.startedAt ?? "") >= (aDone.endedAt ?? "~")).toBe(true);
  });

  it("creates a managed worktree and diffs it through Git", async () => {
    h = await Harness.start({ turns: [turn().text("edited").end()] }, { git: true });
    const { threadId, turnId } = await h.newThread(await h.project(), "add a file", {
      kind: "newWorktree",
    });
    const done = await ended(threadId, turnId as string);
    expect(done).toMatchObject({ status: "completed" });
    expect(done.startSnapshotId && done.endSnapshotId).toBeTruthy();
    const checkout = (await h.thread(threadId)).checkout;
    expect(checkout).toMatchObject({ kind: "worktree", setup: "done", lease: { state: "free" } });
    expect(checkout?.branch).toMatch(/^mythra\//);
    expect(existsSync(checkout?.path ?? "")).toBe(true);

    writeFileSync(join(checkout?.path ?? "", "new.txt"), "one line\n");
    const diff = await h.engine.dispatch(principal(), {
      method: "diff.summary",
      params: { threadId, scope: { kind: "cumulative" } },
    });
    expect(diff.ok && diff.result).toMatchObject({
      to: { snapshotId: "live" },
      files: [{ path: "new.txt", status: "added", insertions: 1, deletions: 0 }],
    });
  });

  it("leaves nothing of a worktree it couldn't make: no folder and no branch", async () => {
    const x = await Harness.start({ turns: [] }, { git: true });
    h = x;
    const { projectDir } = x;
    // Git reports the hook's failure, though it made the branch and the folder.
    mkdirSync(join(projectDir, ".git", "hooks"), { recursive: true });
    writeFileSync(join(projectDir, ".git", "hooks", "post-checkout"), "#!/bin/sh\nexit 1\n", {
      mode: 0o755,
    });
    const { threadId } = await x.newThread(await x.project(), "hello", { kind: "newWorktree" });
    await until(async () => (await x.thread(threadId)).checkout?.setup === "failed");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: projectDir, encoding: "utf8" });
    await until(() => git("branch", "--list", "mythra/*") === "");
    expect(git("worktree", "list").trim().split("\n")).toHaveLength(1);
  });
});
