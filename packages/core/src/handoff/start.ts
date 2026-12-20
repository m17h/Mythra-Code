// handoff.start (protocol.md §6, lifecycle.md L10, product.md §2.12). One step on the source's
// actor, so it serializes with the source's own sends: refuse a busy or stale source, pin the
// source's checkout as a `handoff` snapshot, and write the new attempt (same task, label A2,
// lineage `handoff`) with the briefing as its first message, verbatim, in the same transaction.
// `same` hands the checkout's writer lease to the new thread's turn (L1 then L10) and makes the
// source read-only (`handedOff`); `newWorktree` restores the snapshot into a new worktree after
// the commit, and the source stays open. Nothing is sent to a provider before the commit.
import type {
  BindingInput,
  Checkout,
  SnapshotId,
  Thread,
  ThreadId,
  Turn,
  TurnInput,
} from "@mythra/protocol";
import { activeChildCount } from "../delegation/tasks.ts";
import type { ThreadActor } from "../engine/actor.ts";
import { isResolved, resolveBinding } from "../engine/binding.ts";
import type { EngineCore } from "../engine/core.ts";
import { checkRev, EngineError, invalidState } from "../engine/errors.ts";
import { type HandlerCtx, type HandlerTable, onThread } from "../engine/handlers/context.ts";
import { applyLease, leaseState, leaseView, loadLeaseRow } from "../engine/leases.ts";
import { enqueueInStep, queueCommand, reachedBudget } from "../engine/queue.ts";
import { loadTask, parseDocs } from "../engine/rows.ts";
import { createTurnInStep } from "../engine/turn-create.ts";
import type { Tx } from "../engine/tx.ts";
import { ThreadStep, type ThreadView } from "../engine/view.ts";
import { setupWorktree } from "../engine/worktree.ts";
import { FREE_LEASE } from "../lifecycle/lease.ts";
import { sha256Hex } from "../store/hash.ts";
import { insertRow } from "../store/sql.ts";
import { gitCheckoutOf, revisionOf } from "./facts.ts";
import { refuseSource } from "./preview.ts";

interface StartArgs {
  sourceThreadId: ThreadId;
  previewId: string;
  sourceTree: string | null;
  briefing: string;
  target: BindingInput;
  checkout: "same" | "newWorktree";
}

export const handoffHandlers: HandlerTable = {
  "handoff.start": (ctx, a: StartArgs) =>
    onThread(ctx, a.sourceThreadId, (s, actor) => start(ctx, s, actor, a)),
};

function stale(reason: "ran" | "files"): EngineError {
  const why =
    reason === "ran" ? "it ran again, or its queue changed" : "the files in its checkout changed";
  return new EngineError(
    "STALE_SOURCE",
    `The source changed since this briefing was made: ${why}. Make a new briefing.`,
    { details: { reason } },
  );
}

function busy(message: string): EngineError {
  return new EngineError("THREAD_BUSY", message);
}

async function start(
  ctx: HandlerCtx,
  s: ThreadStep,
  actor: ThreadActor,
  a: StartArgs,
): Promise<void> {
  const { core } = ctx;
  const v = s.view;
  checkRev(s.thread.rev, ctx.expectRev);
  refuseSource(v);
  if (v.activeTurn) throw busy("The source is still running. Stop it, then hand off.");
  if ((await activeChildCount(core.store, v.thread.id)) > 0) {
    throw busy("The source's sub-agents are still running. Stop them, then hand off.");
  }
  if (revisionOf(v) !== a.previewId) throw stale("ran");
  const git = gitCheckoutOf(v);
  if (a.checkout === "newWorktree" && !git) {
    throw new EngineError("NOT_GIT", "A new worktree needs the source to have a Git checkout.");
  }
  // Pin the checkout as it is now: the snapshot is the tree the briefing must describe.
  const snap = git ? await core.ports.git.snapshot(git.path, "handoff") : null;
  if ((snap?.tree ?? null) !== a.sourceTree) throw stale("files");
  if (a.checkout === "newWorktree" && !snap?.head) {
    throw invalidState("unborn", "The repository has no commit to start a worktree from.");
  }
  if (a.checkout === "same") await requireFreeLease(core, v);
  let snapshotId: SnapshotId | null = null;
  if (git && snap?.head) {
    snapshotId = s.env.next("SnapshotId");
    s.tx.write(
      insertRow("snapshots", {
        id: snapshotId,
        checkout_id: git.id,
        kind: "handoff",
        head: snap.head,
        tree: snap.tree,
        captured_at: s.at,
      }),
    );
  }
  await anchorTask(core, s, snapshotId);
  const label = await nextLabel(core, v.thread);
  const target = buildTarget(core, v, { ...a, snapshotId, label, at: s.at });
  const t = target.thread;
  const c = v.checkout;
  if (a.checkout === "same" && target.turn && c && c.kind !== "conversationOnly") {
    // L1 then L10 in this transaction: nothing else can take the checkout in between.
    await applyLease(s, core.store, c, [
      { type: "acquire", holder: { kind: "gitOp", op: "handoff", opId: `handoff:${t.id}` } },
      {
        type: "handoff",
        sourceGroupIdle: true,
        targetThreadId: t.id,
        targetTurnId: target.turn.id,
      },
    ]);
  }
  const where = `${label} on ${t.binding.provider} · ${t.binding.model}`;
  let text: string;
  if (a.checkout === "same") {
    const queued = [...v.queue];
    s.view.thread = { ...s.thread, state: "handedOff" };
    for (const q of queued) queueCommand(s, actor, q.id, q.rev, { type: "remove" });
    // Read-only from now on, so its warm provider session has nothing left to run.
    s.tx.afterCommit(() => actor.dropSession());
    const moved = queued.length
      ? ` Its ${queued.length === 1 ? "queued message is" : `${queued.length} queued messages are`} in the briefing and no longer queued here.`
      : "";
    text = `Handed off to ${where}, in this checkout. This thread is now read-only.${moved}`;
  } else {
    text = `Handed off to ${where}, in a new worktree with this checkout's files. This thread stays open.`;
  }
  s.addItem({
    type: "notice",
    turnId: null,
    notice: "handoffOut",
    text,
    refs: [{ type: "thread", id: t.id }],
  });
  mergeTx(s.tx, target.step.finish());
  if (target.isNew && target.checkout && snap?.head) {
    const base = { head: snap.head, tree: snap.tree };
    const checkoutId = target.checkout.id;
    s.tx.afterCommit(() => setupWorktree(core, t.id, checkoutId, base));
  }
  s.tx.result = { threadId: t.id, turnId: target.turn?.id ?? null };
}

/** `same` takes the checkout from a free lease only (L6: a Git op never waits). */
async function requireFreeLease(core: EngineCore, v: ThreadView): Promise<void> {
  const c = v.checkout;
  if (!c || c.kind === "conversationOnly" || !isResolved(c)) return;
  const lease = leaseState(await loadLeaseRow(core.store, c.identity));
  if (lease.state === "quarantined") {
    throw new EngineError(
      "CHECKOUT_QUARANTINED",
      "This checkout's owner is unknown since the engine stopped.",
    );
  }
  if (lease.state !== "free") {
    throw new EngineError(
      "LEASE_BUSY",
      "Another writer (a check run, or another thread) holds this checkout. Wait for it, or hand off to a new worktree.",
      { details: { holder: lease.writer ?? null } },
    );
  }
}

/**
 * Both attempts diff from the same starting point: a task without a base gets the source's first
 * run's start snapshot (else the hand-off snapshot), which is what the source's diffs used anyway.
 */
async function anchorTask(core: EngineCore, s: ThreadStep, pinned: SnapshotId | null) {
  const task = await loadTask(core.store, s.thread.taskId);
  if (!task || task.baseSnapshotId) return;
  const first = await core.store.get<{ id: string | null }>(
    `SELECT json_extract(doc, '$.startSnapshotId') AS id FROM turns WHERE thread_id = ?
       AND json_extract(doc, '$.startSnapshotId') IS NOT NULL ORDER BY seq LIMIT 1`,
    [s.thread.id],
  );
  const base = (first?.id as SnapshotId | null | undefined) ?? pinned;
  if (!base) return;
  s.track("task", task);
  s.put("task", { ...task, baseSnapshotId: base });
}

/** A → A2 → A3 within the task (product.md §2.4). */
async function nextLabel(core: EngineCore, source: Thread): Promise<string> {
  const letter = source.label.replace(/\d+$/, "") || "A";
  const rows = await core.store.all("SELECT doc FROM threads WHERE task_id = ?", [source.taskId]);
  let max = 1;
  for (const t of parseDocs<Thread>(rows)) {
    const m = /^(.*?)(\d*)$/.exec(t.label);
    if (m?.[1] === letter) max = Math.max(max, m[2] ? Number(m[2]) : 1);
  }
  return `${letter}${max + 1}`;
}

interface Target {
  step: ThreadStep;
  thread: Thread;
  checkout: Checkout | null;
  isNew: boolean;
  /** Null when a reached spending limit holds the briefing as a queued message (Q1b). */
  turn: Turn | null;
}

/** The new attempt, its checkout (a pending worktree for `newWorktree`) and first turn, unfinished. */
function buildTarget(
  core: EngineCore,
  src: ThreadView,
  o: StartArgs & { snapshotId: SnapshotId | null; label: string; at: string },
): Target {
  const ids = core.ports.ids;
  let checkout = src.checkout;
  let isNew = false;
  if (o.checkout === "newWorktree") {
    const id = ids.next("CheckoutId");
    checkout = {
      id,
      rev: 0,
      projectId: src.project.id,
      kind: "worktree",
      path: "",
      identity: `pending:${id}`,
      setup: "pending",
      lease: leaseView(FREE_LEASE),
      createdAt: o.at,
    };
    isNew = true;
  }
  const binding = resolveBinding(core.ports.providers, o.target, checkout);
  const from = src.thread;
  const thread: Thread = {
    id: ids.next("ThreadId"),
    rev: 0,
    projectId: src.project.id,
    taskId: from.taskId,
    label: o.label,
    title: from.title,
    binding,
    checkoutId: checkout?.id ?? null,
    lineage: {
      kind: "handoff",
      from: from.id,
      snapshotId: o.snapshotId,
      briefingDigest: sha256Hex(o.briefing),
    },
    state: "open",
    review: "unreviewed",
    activity: "idle",
    hold: null,
    activeTurnId: null,
    latestReceiptId: null,
    createdAt: o.at,
    updatedAt: o.at,
  };
  const view = {
    thread,
    project: src.project,
    checkout,
    activeTurn: null,
    requests: [],
    queue: [],
    latestTurn: null,
  };
  const env = { hostId: core.hostId, next: ids.next.bind(ids) };
  const step = new ThreadStep({ view, maxItemSeq: 0, maxTurnSeq: 0 }, env, o.at, true);
  if (isNew && checkout) step.create("checkout", checkout);
  step.addItem({
    type: "notice",
    turnId: null,
    notice: "handoffIn",
    text: `Continued from ${from.label}, which ran on ${from.binding.provider} · ${from.binding.model}. The briefing below is this thread's first message.`,
    refs: [{ type: "thread", id: from.id }],
  });
  const input: TurnInput = { text: o.briefing };
  const reached = reachedBudget(core.ports, binding, thread.id);
  if (reached !== null) {
    enqueueInStep(step, input, binding, reached);
    return { step, thread: step.thread, checkout, isNew, turn: null };
  }
  const turn = createTurnInStep(step, core.actor(thread.id), { input, origin: "handoff", binding });
  return { step, thread: step.thread, checkout, isNew, turn };
}

function mergeTx(into: Tx, from: Tx): void {
  into.write(...from.writes);
  from.changes.forEach((c, i) => {
    into.change(c, from.routes[i] ?? []);
  });
  Object.assign(into.revs, from.revs);
  for (const h of from.hooks) into.afterCommit(h);
}
