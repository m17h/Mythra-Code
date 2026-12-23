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
import { newThreadStep, pendingWorktree } from "../engine/new-thread.ts";
import { enqueueInStep, reachedBudget } from "../engine/queue.ts";
import { createTurnInStep } from "../engine/turn-create.ts";
import type { NewItem, ThreadStep, ThreadView } from "../engine/view.ts";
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
  const { source } = o;
  const isNew = o.checkout === "newWorktree";
  const checkout = isNew ? pendingWorktree(core, source.project.id, o.at) : source.checkout;
  const binding = resolveBinding(core.ports.providers, o.binding, checkout);
  requireImages(core.ports, binding.provider, o.input);
  const step = newThreadStep(core, {
    id: core.ports.ids.next("ThreadId"),
    project: source.project,
    task: source.thread.taskId,
    label: o.label,
    title: source.thread.title,
    binding,
    checkout,
    newCheckout: isNew,
    lineage: o.lineage,
    at: o.at,
  });
  step.addItem(o.notice);
  const reached = reachedBudget(core.ports, binding, step.thread.id);
  if (reached !== null) {
    enqueueInStep(step, o.input, binding, reached);
    return { step, thread: step.thread, checkout, isNew, turn: null };
  }
  const turn = createTurnInStep(step, core.actor(step.thread.id), {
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
