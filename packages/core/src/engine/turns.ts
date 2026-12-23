// The turn machine inside a thread step: the reducer's state is read from the Turn row, its result
// written back, and its effects interpreted (lifecycle.md §2). Effects that touch the provider or a
// timer run after commit; §2.1's terminal effects run inside the same transaction as the transition.
import type { Item, SnapshotId, Turn } from "@mythra/protocol";
import {
  isTerminalTurn,
  reduceTurn,
  type TurnEffect,
  type TurnEvent,
  type TurnState,
} from "../lifecycle/turn.ts";
import { insertRow } from "../store/sql.ts";
import { bindingInput, isResolved, resolveBinding } from "./binding.ts";
import { fromRejection } from "./errors.ts";
import type { ActorIo } from "./io.ts";
import { applyLease } from "./leases.ts";
import type { TurnEndedEvent } from "./ports.ts";
import { dispatchQueue } from "./queue.ts";
import { requestEvent } from "./requests.ts";
import { parseDocs } from "./rows.ts";
import { clean } from "./support.ts";
import { createTurnInStep, inputDigest, isGitCheckout } from "./turn-create.ts";
import type { ThreadStep } from "./view.ts";

export interface TurnFailureInfo {
  kind: NonNullable<Turn["error"]>["kind"];
  message: string;
  retryAt?: string;
}

function toTurnState(t: Turn, step: ThreadStep): TurnState {
  return clean({
    id: t.id,
    threadId: t.threadId,
    origin: t.origin,
    status: t.status,
    delivery: t.delivery,
    stopRequested: t.stopRequested,
    // Parent stops come from delegation; a stop recorded here was the user's.
    stopBy: t.stopRequested ? ("user" as const) : undefined,
    waitingFor: t.waitingFor,
    endReason: t.endReason,
    errorKind: t.error?.kind,
    runtime: clean(t.runtime),
    inputDigest: inputDigest(t.input),
    isChild: step.thread.lineage.kind === "child",
    gitCheckout: isGitCheckout(step.view),
  });
}

const ERROR_TEXT: Record<TurnFailureInfo["kind"], string> = {
  usageLimit: "The provider's usage limit was reached.",
  auth: "The provider is signed out.",
  billingRefused: "The provider's billing source didn't match this thread's.",
  crash: "The provider process exited.",
  protocol: "The provider sent something Mythra couldn't read.",
  startTimeout: "The provider didn't confirm the start in time.",
  unknown: "The provider reported an error.",
};

function mergeTurn(t: Turn, s: TurnState, at: string, failure?: TurnFailureInfo): Turn {
  const { waitingFor: _w, endReason: _e, ...rest } = t;
  const next: Turn = {
    ...rest,
    status: s.status,
    delivery: s.delivery,
    stopRequested: s.stopRequested,
    runtime: clean({ ...s.runtime }),
    ...(s.status === "queued" && s.waitingFor ? { waitingFor: s.waitingFor } : {}),
    ...(s.endReason ? { endReason: s.endReason } : {}),
  };
  if (s.status !== "queued" && !next.startedAt) next.startedAt = at;
  if (isTerminalTurn(s.status) && !next.endedAt) next.endedAt = at;
  if (s.errorKind && !next.error) {
    next.error = clean({
      kind: s.errorKind,
      message: failure?.message ?? ERROR_TEXT[s.errorKind],
      retryAt: failure?.retryAt,
    });
  }
  return next;
}

/**
 * Applies one turn event. Returns the turn after it, or null when the reducer refused (thrown
 * instead when `strict`, which commands use to answer with the right error).
 */
export async function turnEvent(
  step: ThreadStep,
  io: ActorIo,
  turn: Turn,
  event: TurnEvent,
  opts: { strict?: boolean; failure?: TurnFailureInfo } = {},
): Promise<Turn | null> {
  const r = reduceTurn(toTurnState(turn, step), event);
  if (!r.ok) {
    if (opts.strict) throw fromRejection(r.rejection, turn);
    return null;
  }
  const next = mergeTurn(turn, r.state, step.at, opts.failure);
  if (JSON.stringify(next) !== JSON.stringify(turn)) step.setTurn(next);
  const after = await applyEffects(step, io, next, r.effects);
  if (after.status !== turn.status || after.delivery !== turn.delivery) {
    announceChange(step, io, after);
  }
  if (isTerminalTurn(after.status) && !isTerminalTurn(turn.status)) announceSpend(step, io, after);
  return after;
}

/** The turn just ended: what its provider bills may have changed (M3.34), after commit. */
function announceSpend(step: ThreadStep, io: ActorIo, t: Turn): void {
  const { usage } = io.ports.features;
  if (!usage.providerTurnEnded) return;
  const provider = t.binding.provider;
  const account = t.binding.account;
  step.tx.afterCommit(() =>
    usage.providerTurnEnded?.({ provider, ...(account ? { account } : {}) }),
  );
}

/**
 * Delegation follows child turns (task status) and wake runs (acceptance), and generated titles
 * follow a thread's first turn (M3.22), after commit.
 */
function announceChange(step: ThreadStep, io: ActorIo, t: Turn): void {
  const { delegation, titles } = io.ports.features;
  if (!delegation.turnChanged && !titles.turnChanged) return;
  const e = {
    threadId: t.threadId,
    turnId: t.id,
    origin: t.origin,
    status: t.status,
    delivery: t.delivery,
    isChild: step.thread.lineage.kind === "child",
    generation: t.runtime.generation,
  };
  step.tx.afterCommit(() => {
    delegation.turnChanged?.(e);
    titles.turnChanged?.(e);
  });
}

async function applyEffects(
  step: ThreadStep,
  io: ActorIo,
  turn: Turn,
  effects: readonly TurnEffect[],
): Promise<Turn> {
  let cur = turn;
  const ended: Partial<Record<"receipt" | "checks" | "child", boolean>> = {};
  for (const e of effects) {
    switch (e.type) {
      case "acquireResources":
        step.tx.afterCommit(() => io.kick());
        break;
      case "captureStartSnapshot": // the runner captures it, opens the session, checks billing
        step.tx.afterCommit(() => io.begin(cur.id));
        break;
      case "armTimer":
        step.tx.afterCommit(() => io.armTimer(cur.id, e.timer, e.ms));
        break;
      case "sendInterrupt":
        step.tx.afterCommit(() => io.interrupt());
        break;
      case "cascadeStop": {
        const ref = { threadId: cur.threadId, turnId: cur.id };
        step.tx.afterCommit(() => io.ports.features.delegation.cascadeStop?.(ref));
        break;
      }
      case "killProviderJob":
        step.tx.afterCommit(() => io.dropSession());
        break;
      case "bumpGeneration": {
        const ps = step.thread.providerSession;
        if (ps) step.view.thread = { ...step.thread, providerSession: bump(ps) };
        step.tx.afterCommit(() => io.dropSession());
        break;
      }
      case "setThreadHold":
        step.view.thread = {
          ...step.thread,
          hold: { reason: e.reason, since: step.at, turnId: cur.id },
        };
        if (e.reason === "deliveryUnknown") notifyUnknown(step, io);
        break;
      case "clearThreadHold": {
        const reason = step.thread.hold?.reason;
        if (reason === "deliveryUnknown" || reason === "engineRestart") {
          step.view.thread = { ...step.thread, hold: null };
        }
        break;
      }
      case "createRetryTurn": {
        const binding = resolveBinding(
          io.ports.providers,
          bindingInput(cur.binding),
          step.view.checkout,
        );
        const retry = createTurnInStep(step, io, {
          input: cur.input,
          origin: "retry",
          binding,
          retryOf: e.retryOf,
        });
        step.tx.result = { newTurnId: retry.id };
        break;
      }
      case "settleOpenItems":
        await settleItems(step, io, cur);
        break;
      case "expireOpenRequests":
        // A child-launch approval outlives the run that asked: the parent usually ends its turn
        // while Morgan decides (subagents.md §5.4). Delegation expires it when the launch ends.
        for (const r of step.view.requests.filter(
          (x) => x.turnId === cur.id && x.kind !== "childLaunch",
        )) {
          requestEvent(step, r, { type: "turnEnded" });
        }
        break;
      case "captureEndSnapshot": {
        const id = await snapshot(step, io, `turnEnd`);
        if (id) cur = { ...cur, endSnapshotId: id };
        break;
      }
      case "leaveWriterGroup":
        await leaveGroup(step, io, cur);
        break;
      case "advanceChildTask":
        ended.child = true;
        break;
      case "buildReceipt":
        ended.receipt = true;
        break;
      case "triggerPostRunChecks":
        ended.checks = true;
        break;
      case "dispatchNextQueueEntry":
        dispatchQueue(step, io);
        break;
      // setActiveTurn / clearActiveTurn: `setTurn` keeps the view's active turn; the thread row's
      // activeTurnId follows it in `finish`. sendToProvider: the runner sends after writeBegin
      // commits. quarantineCheckout: recovery's lease pass. Desk effects: the Desk is derived.
      default:
        break;
    }
  }
  if (cur !== turn) step.setTurn(cur);
  if (isTerminalTurn(cur.status)) announceEnd(step, io, cur, ended);
  return cur;
}

function bump(ps: NonNullable<ThreadStep["thread"]["providerSession"]>) {
  return { ...ps, runtimeGeneration: ps.runtimeGeneration + 1 };
}

function notifyUnknown(step: ThreadStep, io: ActorIo): void {
  const t = step.thread;
  step.tx.afterCommit(() =>
    io.ports.notify.notify({
      kind: "deliveryUnknown",
      threadId: t.id,
      title: t.title,
      body: "Mythra can't tell whether your message reached the provider. Nothing was resent.",
    }),
  );
}

/** §2.1 step 1: streaming text stops streaming, running tools are cancelled. */
async function settleItems(step: ThreadStep, io: ActorIo, turn: Turn): Promise<void> {
  const rows = parseDocs<Item>(
    await io.store.all(
      `SELECT doc FROM items WHERE turn_id = ? AND (json_extract(doc, '$.streaming') = 1
         OR json_extract(doc, '$.status') = 'running')`,
      [turn.id],
    ),
  );
  const open = new Map(rows.map((i) => [i.id, i]));
  // What this step (or the live stream) knows is newer than the row read before it.
  for (const i of step.known.values()) if (i.turnId === turn.id) open.set(i.id, i);
  for (const item of open.values()) {
    if ((item.type === "assistant" || item.type === "reasoning") && item.streaming) {
      step.updateItem({ ...item, streaming: false });
    } else if (item.type === "tool" && item.status === "running") {
      step.updateItem({ ...item, status: "cancelled" });
    }
  }
}

/** Pins the checkout's tree (§2.1 step 3). A failure here never blocks the turn from ending. */
export async function snapshot(
  step: ThreadStep,
  io: ActorIo,
  kind: "base" | "turnStart" | "turnEnd",
): Promise<SnapshotId | null> {
  const c = step.view.checkout;
  if (!isGitCheckout(step.view) || !c || !isResolved(c)) return null;
  try {
    const snap = await io.ports.git.snapshot(c.path, kind);
    if (!snap.head) return null;
    const id = step.env.next("SnapshotId");
    step.tx.write(
      insertRow("snapshots", {
        id,
        checkout_id: c.id,
        kind,
        head: snap.head,
        tree: snap.tree,
        captured_at: step.at,
      }),
    );
    return id;
  } catch (err) {
    // The turn has no Receipt and can't be undone then: at least the log says why.
    io.log(`the ${kind} snapshot of ${step.thread.id} failed`, err);
    return null;
  }
}

/** L3/L4: the turn leaves its writer group; the lease frees only when it was the last member. */
async function leaveGroup(step: ThreadStep, io: ActorIo, turn: Turn): Promise<void> {
  const c = step.view.checkout;
  if (!c || c.kind === "conversationOnly" || !isResolved(c)) return;
  const r = await applyLease(step, io.store, c, { type: "release", holderId: turn.id });
  if (r.effects.some((e) => e.type === "wakeWaiters")) {
    step.tx.afterCommit(() => io.wakeLeaseWaiters(c.identity));
  }
}

function announceEnd(
  step: ThreadStep,
  io: ActorIo,
  turn: Turn,
  ended: Partial<Record<"receipt" | "checks" | "child", boolean>>,
): void {
  const e: TurnEndedEvent = clean({
    threadId: turn.threadId,
    turnId: turn.id,
    status: turn.status,
    accepted: turn.delivery === "accepted",
    gitCheckout: isGitCheckout(step.view),
    startSnapshotId: turn.startSnapshotId,
    endSnapshotId: turn.endSnapshotId,
  });
  const f = io.ports.features;
  step.tx.afterCommit(async () => {
    if (ended.child) f.delegation.childTurnEnded?.(e);
    await Promise.allSettled([
      ended.receipt && f.receipts.turnEnded?.(e),
      ended.checks && f.checks.turnEnded?.(e),
    ]);
    io.workEnded({ turn });
  });
}
