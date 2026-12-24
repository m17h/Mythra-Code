// The Git snapshots around a turn (lifecycle.md §2.1): one before its message is sent, one when it ends.
// The Receipt compares them and Undo goes back to the first. One that fails never holds the turn up; the
// thread says so, once per turn, with why and what it costs.
//
// Repositories inside the checkout are in no snapshot, so what they hold is noted at both ends too, and
// the Receipt names those the turn changed. The first note is only in memory: a turn the engine died in
// has no such line.
import { changedNested, type NestedRepos } from "@mythra/git";
import type { SnapshotId, Turn, TurnId } from "@mythra/protocol";
import { insertRow } from "../store/sql.ts";
import type { Store } from "../store/store.ts";
import { isResolved } from "./binding.ts";
import type { ActorIo } from "./io.ts";
import { snapshotWords, whySnapshotFailed } from "./snapshot-words.ts";
import { isGitCheckout } from "./turn-create.ts";
import type { ThreadStep } from "./view.ts";

const NONE: NestedRepos = new Map();
/** What the repositories inside the checkout held when each running turn started. */
const starts = new WeakMap<Store, Map<TurnId, NestedRepos>>();

interface Pinned {
  id: SnapshotId | null;
  nested: NestedRepos;
}

/**
 * What the task's diffs start from, in a worktree just made. Without it they start at the first turn's
 * snapshot, so a failure here costs nothing to tell of.
 */
export async function baseSnapshot(step: ThreadStep, io: ActorIo): Promise<SnapshotId | null> {
  return (await pin(step, io, null)).id;
}

/** Before the turn's message is sent. Null without a Git checkout or a commit, or when it failed. */
export async function startSnapshot(
  step: ThreadStep,
  io: ActorIo,
  turn: Turn,
): Promise<SnapshotId | null> {
  const { id, nested } = await pin(step, io, { turn, kind: "turnStart" });
  if (id) {
    const known = starts.get(io.store) ?? new Map<TurnId, NestedRepos>();
    starts.set(io.store, known.set(turn.id, nested));
  }
  return id;
}

/** When the turn ended. `nestedRepos`: repositories inside the checkout that changed during it. */
export async function endSnapshot(
  step: ThreadStep,
  io: ActorIo,
  turn: Turn,
): Promise<{ id: SnapshotId | null; nestedRepos: string[] | undefined }> {
  const before = starts.get(io.store)?.get(turn.id);
  starts.get(io.store)?.delete(turn.id);
  const { id, nested } = await pin(step, io, { turn, kind: "turnEnd" });
  const changed = id && before ? changedNested(before, nested) : [];
  return { id, nestedRepos: changed.length > 0 ? changed : undefined };
}

async function pin(
  step: ThreadStep,
  io: ActorIo,
  at: { turn: Turn; kind: "turnStart" | "turnEnd" } | null,
): Promise<Pinned> {
  const kind = at?.kind ?? "base";
  const c = step.view.checkout;
  if (!isGitCheckout(step.view) || !c || !isResolved(c)) return { id: null, nested: NONE };
  try {
    const [snap, operation] = await Promise.all([
      io.ports.git.snapshot(c.path, kind, { nested: at !== null }),
      at && io.ports.git.operation(c.path),
    ]);
    if (!snap.head) return { id: null, nested: NONE };
    const id = step.env.next("SnapshotId");
    step.tx.write(
      insertRow("snapshots", {
        id,
        checkout_id: c.id,
        kind,
        head: snap.head,
        tree: snap.tree,
        merging: operation,
        captured_at: step.at,
      }),
    );
    return { id, nested: snap.nested ?? NONE };
  } catch (err) {
    io.log(`the ${kind} snapshot of ${step.thread.id} failed`, err);
    if (at) await say(step, io, at.turn, at.kind, err);
    return { id: null, nested: NONE };
  }
}

/** The notice, unless this turn has one: what fails before a turn mostly fails after it too. */
async function say(
  step: ThreadStep,
  io: ActorIo,
  turn: Turn,
  kind: "turnStart" | "turnEnd",
  err: unknown,
): Promise<void> {
  // A sub-agent's turn is undone from its parent's thread, by the parent's own snapshots.
  if (step.thread.lineage.kind === "child") return;
  const said = await io.store.get(
    `SELECT 1 FROM items WHERE turn_id = ? AND type = 'notice'
       AND json_extract(doc, '$.notice') = 'snapshotFailed' LIMIT 1`,
    [turn.id],
  );
  if (said) return;
  const text = snapshotWords[kind](whySnapshotFailed(err));
  step.addItem({ type: "notice", turnId: turn.id, notice: "snapshotFailed", text });
}
