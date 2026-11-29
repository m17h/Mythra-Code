// Uses the real task store, so it needs the same bundling as the remote host
// tests: build with Vite's SSR mode, then run the emitted entry with
// node --test. Does not contact a native runtime.
//   npx vite build --ssr src/lib/engine/threadStream.test.mjs --outDir <dir> --emptyOutDir
//   node --test <dir>/threadStream.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { resetTaskStore, useTaskStore } from "../taskStore.ts";
import { applySubscribeResult, applyThreadEvent } from "./replica.ts";
import { createEventRing, createThreadStreams, diffThreadTask } from "./threadStream.ts";
import { createLocalEngineTransport } from "./localTransport.ts";
import { compareReplica, engineSelfCheck } from "./index.ts";

const store = () => useTaskStore.getState();

function follow(streams, threadId, after) {
  const events = [];
  const subscription = streams.subscribe(threadId, after, (envelope) => events.push(envelope));
  return { ...subscription, events };
}

function replay(threadId, subscription) {
  let replica = applySubscribeResult(null, `thread:${threadId}`, subscription.result).state;
  for (const envelope of subscription.events) {
    const result = applyThreadEvent(replica, envelope);
    assert.equal(result.status, "applied", `seq ${envelope.seq}: ${result.reason ?? ""}`);
    replica = result.state;
  }
  return replica;
}

function streamTurn(threadId) {
  store().appendUserMessage(threadId, { id: "u1", role: "user", text: "Summarize", clientMessageId: "c1" });
  store().setActiveTurn(threadId, "turn-1");
  store().queueReasoningDelta(threadId, "r1", "Looking at", "content", "turn-1");
  store().flushDeltas();
  store().queueReasoningDelta(threadId, "r1", " the files", "content", "turn-1");
  store().flushDeltas();
  store().queueAssistantDelta(threadId, "a1", "Hello", "turn-1");
  store().flushDeltas();
  store().queueAssistantDelta(threadId, "a1", " world", "turn-1");
  store().flushDeltas();
  store().upsertActivity(threadId, { id: "cmd1", kind: "command", title: "ls", status: "inProgress", turnId: "turn-1" });
  store().upsertActivity(threadId, { id: "cmd1", kind: "command", title: "ls", status: "completed", detail: "a\nb", turnId: "turn-1" });
  store().enqueueApproval({ id: 3, threadId, method: "item/commandExecution/requestApproval", params: { command: "rm -rf build" }, receivedAt: 1 });
  store().resolveApproval(threadId, 3);
  store().completeMessage(threadId, { id: "a1", role: "assistant", text: "Hello world.", turnId: "turn-1" });
  store().completeTurn(threadId, "turn-1", "completed");
}

test("a streamed turn produces appends and a replica identical to the store", () => {
  resetTaskStore();
  store().ensureTask("t1", "/repo");
  const streams = createThreadStreams({ providerOf: () => "claude" });
  const subscription = follow(streams, "t1");
  assert.equal(subscription.result.seq, 0);
  assert.ok(subscription.result.snapshot);
  streamTurn("t1");
  const types = subscription.events.map((envelope) => envelope.event.type);
  assert.ok(types.includes("turn.started"));
  assert.equal(types.at(-1), "turn.completed");
  const frames = subscription.events.filter((envelope) => envelope.event.type === "thread.frame").map((envelope) => envelope.event.frame);
  assert.ok(frames.some((frame) => frame.appendMessageText?.some((entry) => entry.id === "a1" && entry.text === " world")), "token growth is sent as an append");
  assert.ok(frames.some((frame) => frame.appendReasoningText?.some((entry) => entry.id === "r1" && entry.text === " the files")), "reasoning growth is sent as an append");
  assert.ok(frames.every((frame) => !frame.reset), "plain streaming never resets");
  subscription.events.forEach((envelope, index) => assert.equal(envelope.seq, index + 1));
  const replica = replay("t1", subscription);
  assert.deepEqual(compareReplica(replica, store().tasks.t1), []);
  subscription.unsubscribe();
  assert.deepEqual(streams.threadIds(), []);
});

test("a quiet thread produces no frames while another streams", () => {
  resetTaskStore();
  store().ensureTask("quiet");
  store().ensureTask("busy");
  const streams = createThreadStreams();
  const quiet = follow(streams, "quiet");
  streamTurn("busy");
  store().setUsage("quiet", null);
  store().setDiff("quiet", store().tasks.quiet.diff);
  assert.deepEqual(quiet.events, []);
  quiet.unsubscribe();
});

test("streams without subscribers do no work and hold nothing", () => {
  resetTaskStore();
  store().ensureTask("t1");
  const subscribe = useTaskStore.subscribe;
  let storeListeners = 0;
  useTaskStore.subscribe = (listener) => {
    storeListeners += 1;
    const stop = subscribe(listener);
    return () => { storeListeners -= 1; stop(); };
  };
  try {
    const streams = createThreadStreams();
    assert.equal(storeListeners, 0, "creating streams does not listen to the store");
    let calls = 0;
    const first = streams.subscribe("t1", undefined, () => { calls += 1; });
    const second = streams.subscribe("t2", undefined, () => { calls += 1; });
    assert.equal(storeListeners, 1, "one store listener serves every stream");
    first.unsubscribe();
    first.unsubscribe();
    assert.equal(storeListeners, 1);
    second.unsubscribe();
    assert.equal(storeListeners, 0, "the last unsubscribe detaches from the store");
    streamTurn("t1");
    assert.equal(calls, 0);
    assert.equal(streams.cursor("t1"), null);
    assert.deepEqual(streams.threadIds(), []);
  } finally {
    useTaskStore.subscribe = subscribe;
  }
});

test("resume replays retained events, falls back to a snapshot past the ring or after an epoch change", () => {
  resetTaskStore();
  store().ensureTask("t1");
  const streams = createThreadStreams({ ringFrames: 3 });
  const keeper = follow(streams, "t1");
  const epoch = keeper.result.epoch;
  store().appendUserMessage("t1", { id: "u1", role: "user", text: "One" });
  const afterFirst = streams.cursor("t1").seq;
  store().setTaskStatus("t1", "running");
  const resumed = follow(streams, "t1", { epoch, seq: afterFirst });
  assert.ok(resumed.result.replay);
  assert.equal(resumed.result.replay.length, resumed.result.seq - afterFirst);
  for (let index = 0; index < 5; index += 1) store().appendUserMessage("t1", { id: `u${index + 2}`, role: "user", text: `More ${index}` });
  const stale = follow(streams, "t1", { epoch, seq: afterFirst });
  assert.ok(stale.result.snapshot, "resume point fell out of the ring");
  const otherEpoch = follow(streams, "t1", { epoch: "old", seq: 1 });
  assert.ok(otherEpoch.result.snapshot);
  for (const subscription of [keeper, resumed, stale, otherEpoch]) subscription.unsubscribe();
  // A brand-new stream starts a new epoch.
  const fresh = follow(streams, "t1", { epoch, seq: 1 });
  assert.notEqual(fresh.result.epoch, epoch);
  assert.ok(fresh.result.snapshot);
  fresh.unsubscribe();
});

test("insertions in the middle become a reset; removals become removeMessageIds", () => {
  const a = { id: "a", role: "user", text: "a" }, b = { id: "b", role: "assistant", text: "b" }, c = { id: "c", role: "user", text: "c" };
  const base = { threadId: "t", status: "idle", messages: [a, c], activities: [], approvals: [], queuedTurns: [], history: { nextCursor: null, hasMore: false, loading: false, paginated: false } };
  const inserted = diffThreadTask("t", base, { ...base, messages: [a, b, c] }).frame;
  assert.ok(inserted.reset);
  const removed = diffThreadTask("t", base, { ...base, messages: [c] }).frame;
  assert.deepEqual(removed.removeMessageIds, ["a"]);
  assert.equal(removed.reset, undefined);
  assert.equal(diffThreadTask("t", base, { ...base, updatedAt: 5 }).frame, null);
});

test("the ring is bounded by frames and bytes", () => {
  const ring = createEventRing("thread:t", { maxFrames: 4, maxBytes: 1000 });
  for (let index = 0; index < 10; index += 1) ring.push({ type: "engine.ready", protocolVersion: 1 }, 100);
  assert.equal(ring.size.frames, 4);
  assert.equal(ring.since(5), null);
  assert.equal(ring.since(6).length, 4);
  ring.push({ type: "engine.ready", protocolVersion: 1 }, 950);
  assert.equal(ring.size.frames, 1, "the newest envelope is kept even when it fills the budget");
  assert.deepEqual(ring.since(11), []);
  assert.equal(ring.since(12), null);
});

test("commands dedupe by opId and report unsupported ops", async () => {
  let runs = 0;
  const handlers = { "thread.rename": async ({ threadId }) => { runs += 1; return { opId: "ignored", state: "accepted", threadId }; } };
  const transport = createLocalEngineTransport({ handlers, dedupeLimit: 2 });
  const origin = { kind: "ui", windowLabel: "main" };
  const rename = { opId: "op-1", op: "thread.rename", args: { threadId: "t", name: "New" }, origin };
  const [first, second] = await Promise.all([transport.command(rename), transport.command(rename)]);
  assert.equal(runs, 1);
  assert.deepEqual(first, { opId: "op-1", state: "accepted", threadId: "t" });
  assert.equal(second, first);
  const conflict = await transport.command({ ...rename, op: "thread.archive", args: { threadId: "t" } });
  assert.equal(conflict.error.code, "invalid_args");
  const unsupported = await transport.command({ opId: "op-2", op: "thread.pin", args: { threadId: "t", pinned: true }, origin });
  assert.equal(unsupported.state, "rejected");
  assert.equal(unsupported.error.code, "unsupported");
  handlers["thread.pin"] = async () => ({ opId: "op-2", state: "accepted" });
  assert.equal((await transport.command({ opId: "op-2", op: "thread.pin", args: { threadId: "t", pinned: true }, origin })).state, "accepted");
  handlers["thread.archive"] = async () => { throw new Error("lost"); };
  assert.equal((await transport.command({ opId: "op-3", op: "thread.archive", args: { threadId: "t" }, origin })).state, "uncertain");
  await assert.rejects(transport.subscribe({ stream: "registry" }, () => {}), (error) => error.code === "unsupported");
  transport.dispose();
});

test("registry stream follows the source while subscribed", async () => {
  const listeners = new Set();
  const row = (id) => ({ thread: { id, name: id, preview: "", cwd: "/repo" }, projectPath: "/repo", provider: "openai", status: "idle", archived: false, pinned: false, unread: false, waiting: false });
  let rows = [row("a")];
  const source = { rows: () => rows, subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } };
  const transport = createLocalEngineTransport({ registry: source, handlers: {} });
  const events = [];
  const { result, unsubscribe } = await transport.subscribe({ stream: "registry" }, (envelope) => events.push(envelope));
  assert.deepEqual(result.snapshot.threads, rows);
  rows = [row("a"), row("b")];
  for (const listener of listeners) listener({ type: "thread.upserted", thread: rows[1] });
  assert.equal(events.length, 1);
  assert.equal(events[0].seq, 1);
  unsubscribe();
  assert.equal(listeners.size, 0);
  transport.dispose();
});

test("engineSelfCheck reports no mismatch for a streamed turn", async () => {
  resetTaskStore();
  store().ensureTask("t1");
  const run = engineSelfCheck(["t1"], { allowOutsideDev: true, timeoutMs: 2000 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  streamTurn("t1");
  const [report] = await run;
  assert.equal(report.endedBy, "turn.completed");
  assert.ok(report.frames > 0);
  assert.ok(report.maxFrameBytes < 64 * 1024, `per-frame size stays small (${report.maxFrameBytes})`);
  assert.deepEqual(report.mismatches, []);
  assert.equal(report.ok, true);
});
