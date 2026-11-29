import test from "node:test";
import assert from "node:assert/strict";
import { applySubscribeResult, applyThreadEvent, replicaFromSnapshot } from "./replica.ts";

const stream = "thread:t1";
const epoch = "epoch-a";
const state = { status: "running", availability: "ready", activeTurnId: "turn-1", assistantOutputActive: false, workingStartedAt: 100, error: null };
const user = { id: "u1", role: "user", text: "Hello", turnId: "turn-1", timelineOrder: 1 };
const thinking = { id: "r1", kind: "reasoning", title: "Model thinking", detail: "Plan", status: "inProgress", turnId: "turn-1", timelineOrder: 2 };
const snapshotEvent = { type: "thread.snapshot", threadId: "t1", frame: { ...state,
  reset: { messages: [user], activities: [thinking] }, approvals: [], queuedTurns: [], history: { hasMore: true, cursor: "c1" } } };
const envelope = (seq, event, overrides = {}) => ({ stream, epoch, seq, at: seq, event, ...overrides });
const frame = (frameBody) => ({ type: "thread.frame", threadId: "t1", frame: { ...state, ...frameBody } });

function fold(start, envelopes) {
  let current = start;
  for (const next of envelopes) {
    const result = applyThreadEvent(current, next);
    assert.equal(result.status, "applied", `seq ${next.seq}: ${result.reason ?? ""}`);
    current = result.state;
  }
  return current;
}

test("snapshot plus frames rebuilds the thread", () => {
  const seeded = applySubscribeResult(null, stream, { epoch, seq: 4, snapshot: snapshotEvent });
  assert.equal(seeded.status, "applied");
  const assistant = { id: "a1", role: "assistant", text: "Hi", streaming: true, turnId: "turn-1", timelineOrder: 3 };
  const command = { id: "c1", kind: "command", title: "ls", status: "inProgress", turnId: "turn-1", timelineOrder: 4 };
  const approval = { id: 7, threadId: "t1", kind: "command", method: "item/commandExecution/requestApproval", params: { command: "ls" }, receivedAt: 5 };
  const queued = { id: "q1", text: "next", status: "queued", createdAt: 6, attachmentNames: [] };
  const finalState = fold(seeded.state, [
    envelope(5, frame({ upsertMessages: [assistant], appendReasoningText: [{ id: "r1", text: " the answer", source: "content" }] })),
    envelope(6, frame({ appendMessageText: [{ id: "a1", text: " there" }], upsertActivities: [command], approvals: [approval] })),
    envelope(7, frame({ appendMessageText: [{ id: "a1", text: "!" }], upsertActivities: [{ ...command, status: "completed" }], queuedTurns: [queued] })),
    envelope(8, { type: "turn.completed", threadId: "t1", turnId: "turn-1", status: "completed" }),
    envelope(9, frame({ status: "completed", activeTurnId: null, workingStartedAt: null, approvals: [],
      upsertMessages: [{ ...assistant, text: "Hi there!", streaming: false }], removeActivityIds: ["r1"], history: { hasMore: false } })),
  ]);
  assert.equal(finalState.seq, 9);
  assert.equal(finalState.status, "completed");
  assert.equal(finalState.activeTurnId, null);
  assert.deepEqual(finalState.messages, [user, { ...assistant, text: "Hi there!", streaming: false }]);
  assert.deepEqual(finalState.activities, [{ ...command, status: "completed" }]);
  assert.deepEqual(finalState.approvals, []);
  assert.deepEqual(finalState.queuedTurns, [queued]);
  assert.deepEqual(finalState.history, { hasMore: false });
  // The snapshot's rows are never mutated in place.
  assert.equal(snapshotEvent.frame.reset.activities[0].detail, "Plan");
});

test("reasoning appends grow the activity detail and keep its position", () => {
  const seeded = replicaFromSnapshot(stream, epoch, 0, snapshotEvent);
  const next = fold(seeded, [envelope(1, frame({ appendReasoningText: [{ id: "r1", text: "ning", source: "content" }] }))]);
  assert.equal(next.activities[0].detail, "Planning");
  assert.equal(next.messages, seeded.messages, "untouched rows keep their identity");
});

test("a reset replaces both row lists", () => {
  const seeded = replicaFromSnapshot(stream, epoch, 2, snapshotEvent);
  const next = fold(seeded, [envelope(3, frame({ reset: { messages: [], activities: [] } }))]);
  assert.deepEqual(next.messages, []);
  assert.deepEqual(next.activities, []);
});

test("a gap is rejected and leaves the replica unchanged", () => {
  const seeded = replicaFromSnapshot(stream, epoch, 4, snapshotEvent);
  const result = applyThreadEvent(seeded, envelope(6, frame({})));
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "gap");
  assert.equal(result.state, seeded);
});

test("an epoch change is rejected", () => {
  const seeded = replicaFromSnapshot(stream, epoch, 4, snapshotEvent);
  const result = applyThreadEvent(seeded, envelope(5, frame({}), { epoch: "epoch-b" }));
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "epoch_changed");
  assert.equal(result.state, seeded);
  const resumed = applySubscribeResult(seeded, stream, { epoch: "epoch-b", seq: 9, replay: [] });
  assert.equal(resumed.reason, "epoch_changed");
});

test("replayed duplicates are ignored, other streams and unknown rows rejected", () => {
  const seeded = replicaFromSnapshot(stream, epoch, 4, snapshotEvent);
  assert.equal(applyThreadEvent(seeded, envelope(4, frame({ status: "error" }))).status, "duplicate");
  assert.equal(applyThreadEvent(seeded, envelope(5, frame({}), { stream: "thread:other" })).reason, "wrong_stream");
  assert.equal(applyThreadEvent(seeded, envelope(5, frame({ appendMessageText: [{ id: "nope", text: "x" }] }))).reason, "missing_row");
  assert.equal(applyThreadEvent(seeded, envelope(5, { type: "thread.frame", threadId: "other", frame: state })).reason, "unexpected_event");
});

test("subscribe replay resumes an existing replica", () => {
  const seeded = replicaFromSnapshot(stream, epoch, 4, snapshotEvent);
  const replay = [envelope(4, frame({})), envelope(5, frame({ status: "completed" })), envelope(6, frame({ status: "idle" }))];
  const resumed = applySubscribeResult(seeded, stream, { epoch, seq: 6, replay });
  assert.equal(resumed.status, "applied");
  assert.equal(resumed.state.seq, 6);
  assert.equal(resumed.state.status, "idle");
  const short = applySubscribeResult(seeded, stream, { epoch, seq: 7, replay });
  assert.equal(short.reason, "gap");
});
