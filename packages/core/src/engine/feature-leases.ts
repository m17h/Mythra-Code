// Leases a feature takes outside the turn lifecycle (FeatureHost.lease): a check run's writer
// lease (K2) and its release, the shared holds of Run sessions and terminals (S1, S7), and Git ops.
// Each change is a step in the thread's actor, so it serializes with that thread's turn dispatch,
// and the lease row's compare-and-set keeps other threads on the same folder honest (I-L1).
import type { ThreadId } from "@mythra/protocol";
import { type LeaseEvent, reduceLease } from "../lifecycle/lease.ts";
import type { ActorHost, ThreadActor } from "./actor.ts";
import { isResolved } from "./binding.ts";
import { EngineError } from "./errors.ts";
import { applyLease, leaseState, leaseView, loadLeaseRow } from "./leases.ts";
import type { FeatureLeaseOp, FeatureLeaseReply, FeatureLeaseRequest } from "./ports.ts";
import type { ThreadStep } from "./view.ts";

/** What a feature lease needs from the core (not the core itself: no import cycle). */
export interface LeaseHost extends ActorHost {
  actor(threadId: ThreadId): ThreadActor;
}

function eventFor(op: FeatureLeaseOp, threadId: ThreadId): LeaseEvent {
  switch (op.type) {
    case "acquireCheck":
      return { type: "acquire", holder: { kind: "checkRun", checkRunId: op.checkRunId, threadId } };
    case "release":
      return { type: "release", holderId: op.holderId };
    case "sharedAcquire":
    case "sharedRelease":
      return { type: op.type, kind: op.kind };
    case "acquireGitOp":
      return { type: "acquire", holder: { kind: "gitOp", op: op.op, opId: op.opId } };
  }
}

async function leaseStep(
  core: LeaseHost,
  s: ThreadStep,
  req: FeatureLeaseRequest,
): Promise<FeatureLeaseReply> {
  const c = s.view.checkout;
  if (!c || c.kind === "conversationOnly" || !isResolved(c)) {
    return { ok: false, reason: "noCheckout", lease: null };
  }
  const op = req.op;
  const event = eventFor(op, s.thread.id);
  if (op.type === "acquireCheck" || op.type === "acquireGitOp") {
    // A writer that isn't a turn never queues behind one: it's refused now (I-K3).
    if (op.type === "acquireCheck" && s.view.activeTurn) {
      return { ok: false, reason: "turnActive", lease: c.lease };
    }
    const prev = leaseState(await loadLeaseRow(core.store, c.identity));
    if (prev.state !== "free" || !reduceLease(prev, event).ok) {
      return { ok: false, reason: "busy", lease: leaseView(prev) };
    }
  }
  // Releasing what isn't held (recovery already freed it) is a no-op, and the caller's rows are
  // still written: a release never fails.
  const releasing = op.type === "release" || op.type === "sharedRelease";
  let r: Awaited<ReturnType<typeof applyLease>> | null = null;
  try {
    r = await applyLease(s, core.store, c, event);
  } catch (err) {
    if (!releasing || !(err instanceof EngineError)) throw err;
  }
  if (r?.effects.some((e) => e.type === "wakeWaiters")) {
    s.tx.afterCommit(() => core.wakeLeaseWaiters(c.identity));
  }
  const checkout = s.view.checkout ?? c;
  req.write?.(s.tx, s.at, checkout, s);
  return { ok: true, checkout, lease: checkout.lease };
}

export async function featureLease(
  core: LeaseHost,
  req: FeatureLeaseRequest,
): Promise<FeatureLeaseReply> {
  const { value } = await core.actor(req.threadId).step((s) => leaseStep(core, s, req));
  return value;
}
