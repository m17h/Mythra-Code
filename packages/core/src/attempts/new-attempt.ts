// One more attempt at a task: what a hand-off (A → A2) and Try another approach (A → B) both write.
// The thread, its checkout when that's a new worktree, the notice saying where it came from and its
// first message, as an unfinished step the caller merges into its own transaction (`mergeTx`). The
// worktree itself is created after the commit (`setupWorktree`); until then the first turn waits.
import type {
  BindingInput,
  Checkout,
  SnapshotId,
  Thread,
  ThreadId,
  ThreadLineage,
  Turn,
  TurnInput,
  TurnOrigin,
} from "@mythra/protocol";
import { resolveBinding } from "../engine/binding.ts";
import type { EngineCore } from "../engine/core.ts";
import { leaseView } from "../engine/leases.ts";
import { enqueueInStep, reachedBudget } from "../engine/queue.ts";
import { createTurnInStep } from "../engine/turn-create.ts";
import { type NewItem, ThreadStep, type ThreadView } from "../engine/view.ts";
import { FREE_LEASE } from "../lifecycle/lease.ts";
import type { Store } from "../store/store.ts";
import { requireImages } from "../visuals/attachments.ts";

export interface NewAttempt {
  /** The attempt it comes from: same project, task and title. */
  source: ThreadView;
  label: string;
  binding: BindingInput;
  /** The source's own checkout, or a pending worktree. */
  checkout: "same" | "newWorktree";
  lineage: ThreadLineage;
  /** The new thread's first line: where it came from. */
  notice: NewItem;
  input: TurnInput;
  origin: TurnOrigin;
  at: string;
}

export interface BuiltAttempt {
  step: ThreadStep;
  thread: Thread;
  checkout: Checkout | null;
  /** The checkout is a pending worktree made in this step. */
  isNew: boolean;
  /** Null when a reached spending limit holds the first message as a queued one (Q1b). */
  turn: Turn | null;
}

/** The new attempt, its checkout and its first turn, unfinished. */
export function buildAttempt(core: EngineCore, o: NewAttempt): BuiltAttempt {
  const ids = core.ports.ids;
  const { source } = o;
  let checkout = source.checkout;
  const isNew = o.checkout === "newWorktree";
  if (isNew) {
    const id = ids.next("CheckoutId");
    checkout = {
      id,
      rev: 0,
      projectId: source.project.id,
      kind: "worktree",
      path: "",
      identity: `pending:${id}`,
      setup: "pending",
      lease: leaseView(FREE_LEASE),
      createdAt: o.at,
    };
  }
  const binding = resolveBinding(core.ports.providers, o.binding, checkout);
  requireImages(core.ports, binding.provider, o.input);
  const thread: Thread = {
    id: ids.next("ThreadId"),
    rev: 0,
    projectId: source.project.id,
    taskId: source.thread.taskId,
    label: o.label,
    title: source.thread.title,
    binding,
    checkoutId: checkout?.id ?? null,
    lineage: o.lineage,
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
    project: source.project,
    checkout,
    activeTurn: null,
    requests: [],
    queue: [],
    latestTurn: null,
  };
  const env = { hostId: core.hostId, next: ids.next.bind(ids) };
  const step = new ThreadStep({ view, maxItemSeq: 0, maxTurnSeq: 0 }, env, o.at, true);
  if (isNew && checkout) step.create("checkout", checkout);
  step.addItem(o.notice);
  const reached = reachedBudget(core.ports, binding, thread.id);
  if (reached !== null) {
    enqueueInStep(step, o.input, binding, reached);
    return { step, thread: step.thread, checkout, isNew, turn: null };
  }
  const turn = createTurnInStep(step, core.actor(thread.id), {
    input: o.input,
    origin: o.origin,
    binding,
  });
  return { step, thread: step.thread, checkout, isNew, turn };
}

/**
 * Where a thread's first run started: the snapshot its task's cumulative diffs start from when the
 * task has no base of its own yet (a task whose first attempt works in the project folder).
 */
export async function firstStart(store: Store, threadId: ThreadId): Promise<SnapshotId | null> {
  const row = await store.get<{ id: string | null }>(
    `SELECT json_extract(doc, '$.startSnapshotId') AS id FROM turns WHERE thread_id = ?
       AND json_extract(doc, '$.startSnapshotId') IS NOT NULL ORDER BY seq LIMIT 1`,
    [threadId],
  );
  return (row?.id as SnapshotId | null | undefined) ?? null;
}
