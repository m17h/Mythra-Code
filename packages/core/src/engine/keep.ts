// `attempt.keep` (product.md §2.9, protocol.md §6): a reviewed commit of what the Receipt shows, on
// the attempt's branch (a shared folder's own branch), never pushed. The commit is HEAD with every
// path the Receipt changed set as the Receipt's tree has it: exactly that tree when the task started
// clean, and without changes that were already uncommitted before the task (they stay uncommitted).
//
// 1. A step checks the thread and takes the checkout's Git-op lease (no turn or check can start).
// 2. Git reads: HEAD must still be where the Receipt saw it, and the live tree must still be the
//    Receipt's (else STALE_EVIDENCE, unless `acceptStale`).
// 3. The commit, a compare-and-set of the branch from that HEAD.
// 4. A step commits the result with the command's receipt and frees the lease.
// A retry after a crash between 3 and 4 finds HEAD already holding that commit's tree on the
// expected parent and records it without committing again (writes are never retried blindly); it
// only sets the index entries that commit changed, which the crash may have cut off.
// When Git refuses to update the index (a lock), the attempt is kept all the same and the notice says what
// is still to do (`unfinishedKeep`), which `attempt.finishKeep` does when the user asks (finish-keep.ts).
// Keep never makes an empty commit: an attempt that changed no files has nothing to keep, and when
// HEAD already holds the Receipt's changes (the agent committed them), HEAD is recorded as kept.
import type {
  Receipt,
  ReceiptId,
  Snapshot,
  Task,
  ThreadId,
  UnfinishedKeep,
} from "@mythra/protocol";
import type { EngineCore } from "./core.ts";
import { checkRev, EngineError, invalidState, notFound } from "./errors.ts";
import { acquireGitOp, fromGitError, releaseGitOp } from "./git-ops.ts";
import type { Handled, HandlerCtx } from "./handlers/context.ts";
import { loadTask, parseDoc } from "./rows.ts";
import type { ThreadStep } from "./view.ts";

interface KeepArgs {
  threadId: ThreadId;
  receiptId: ReceiptId;
  message: string;
  acceptStale?: boolean;
}

interface Target {
  path: string;
  receipt: Receipt;
  head: Snapshot;
  base: Snapshot;
}

async function loadSnapshot(core: EngineCore, id: string): Promise<Snapshot> {
  const row = await core.store.get<Record<string, string>>(
    "SELECT id, checkout_id, kind, head, tree, captured_at FROM snapshots WHERE id = ?",
    [id],
  );
  if (!row) throw notFound("snapshot", id);
  return {
    id: row.id,
    checkoutId: row.checkout_id,
    head: row.head,
    tree: row.tree,
    capturedAt: row.captured_at,
    kind: row.kind,
  } as Snapshot;
}

/** Step 1's checks, in the thread's actor; the lease is taken in the same step. */
async function check(ctx: HandlerCtx, s: ThreadStep, a: KeepArgs): Promise<Target> {
  const { core } = ctx;
  checkRev(s.thread.rev, ctx.expectRev);
  const t = s.thread;
  const c = s.view.checkout;
  if (t.state !== "open") throw invalidState(t.state, "only an open attempt can be kept");
  if (s.view.project.kind !== "git" || !c || c.kind === "conversationOnly") {
    throw new EngineError("NOT_GIT", "Keep needs a Git checkout");
  }
  if (c.removedAt) throw invalidState("checkoutRemoved", "this attempt's worktree was removed");
  const receipt = parseDoc<Receipt>(
    await core.store.get("SELECT doc FROM receipts WHERE id = ? AND thread_id = ?", [
      a.receiptId,
      t.id,
    ]),
  );
  if (!receipt) throw notFound("receipt", a.receiptId);
  if (t.latestReceiptId !== receipt.id) {
    throw invalidState("notLatest", "a newer Receipt replaced this one; keep that one instead");
  }
  if (t.review === "kept" || t.review === "discarded") {
    throw invalidState(t.review, `this attempt was already ${t.review}`);
  }
  if (s.view.activeTurn) throw new EngineError("THREAD_BUSY", "a turn is running in this attempt");
  if ((s.view.review?.live.length ?? 0) > 0) {
    throw new EngineError("THREAD_BUSY", "checks are still running for this attempt");
  }
  const [head, base] = await Promise.all([
    loadSnapshot(core, receipt.snapshotId),
    loadSnapshot(core, receipt.baseSnapshotId),
  ]);
  await acquireGitOp(s, core.store, c, "keep", ctx.cmd.id);
  return { path: c.path, receipt, head, base };
}

function unfinishedText(o: { what: string | null; conflicts: string[] }): string {
  const { conflicts: c } = o;
  const names = c.slice(0, 3).join(", ") + (c.length > 3 ? ` and ${c.length - 3} more` : "");
  const what = o.what ? `${o.what} isn't finished here` : "a merge left conflicts here";
  const where = c.length > 0 ? ` (conflicts in ${names})` : "";
  return `${what}${where}. Ask the agent to finish it, or to call it off, then keep.`;
}

/** The tree Keep commits on `onto`: the Receipt's changes from the task's base. */
function keptTree(core: EngineCore, x: Target, onto: string): Promise<string> {
  return core.ports.git.applyChanges(x.path, { onto, from: x.base.tree, to: x.receipt.tree });
}

/** What step 2 found: a commit to make, or one to record as it is. */
type GitState =
  /** An earlier Keep already made this commit, and the engine stopped before recording it. */
  | { kind: "retry"; commit: string; stale: boolean }
  /** HEAD already holds the Receipt's changes, so there is nothing to commit. */
  | { kind: "held"; commit: string; stale: boolean }
  | { kind: "commit"; tree: string; stale: boolean };

/** Step 2: what Git says now. */
async function gitChecks(core: EngineCore, x: Target, acceptStale: boolean): Promise<GitState> {
  const git = core.ports.git;
  if (!x.head.head) throw invalidState("unborn", "Keep needs a first commit on this branch");
  // quirk: GIT-054
  const half = await git.unfinished?.(x.path);
  if (half) throw invalidState("unfinished", unfinishedText(half));
  const head = await git.commitInfo(x.path, "HEAD");
  if (head.id !== x.head.head) {
    // HEAD is this Keep's commit on the Receipt's HEAD: it was kept, then the engine stopped before
    // recording it. Record it; commit nothing again.
    if (head.parents[0] === x.head.head) {
      const parent = await git.commitInfo(x.path, x.head.head);
      if (head.tree === (await keptTree(core, x, parent.tree))) {
        const stale = (await git.liveTree(x.path)) !== x.receipt.tree;
        return { kind: "retry", commit: head.id, stale };
      }
    }
    throw invalidState("headMoved", "HEAD moved since this Receipt (a commit or a checkout)");
  }
  const stale = (await git.liveTree(x.path)) !== x.receipt.tree;
  if (stale && !acceptStale) {
    throw new EngineError(
      "STALE_EVIDENCE",
      "the files changed after this Receipt; review them again, or keep the Receipt's version anyway",
    );
  }
  const tree = await keptTree(core, x, head.tree);
  if (tree !== head.tree) return { kind: "commit", tree, stale };
  // Nothing to commit, and never an empty commit.
  if (x.receipt.files.length === 0) {
    throw invalidState(
      "nothingToKeep",
      "this attempt changed no files, so there's nothing to keep",
    );
  }
  return { kind: "held", commit: head.id, stale };
}

export async function keep(ctx: HandlerCtx, a: KeepArgs): Promise<Handled> {
  const { core } = ctx;
  const actor = core.actor(a.threadId);
  const x = (await actor.step((s) => check(ctx, s, a))).value;
  let commit: string;
  let branch: string | null = null;
  let stale = false;
  let indexReset = true;
  let lock: string | undefined;
  let staged: string | undefined;
  let held = false;
  try {
    const git = core.ports.git;
    const parent = x.head.head;
    const g = await gitChecks(core, x, a.acceptStale === true);
    stale = g.stale;
    if (g.kind === "commit") {
      const o = { path: x.path, tree: g.tree, expectedHead: parent, message: a.message };
      ({ commit, branch, indexReset, lock, staged } = await git.keep(o));
    } else {
      commit = g.commit;
      held = g.kind === "held";
      if (!held) {
        ({ ok: indexReset, lock, staged } = await git.syncIndex({ path: x.path, parent, commit }));
      }
    }
  } catch (err) {
    await actor.step(async (s) => {
      const c = s.view.checkout;
      if (c) await releaseGitOp(s, core.store, c, ctx.cmd.id, (id) => core.wakeLeaseWaiters(id));
    });
    throw fromGitError(err);
  }
  const unfinished =
    indexReset || !x.head.head ? null : { commit, parent: x.head.head, staged: staged ?? "" };
  const r = await actor.step(
    (s) => record(core, s, { opId: ctx.cmd.id, commit, branch, stale, unfinished, lock, held }),
    ctx.cmd,
  );
  return { tx: r.tx, commit: r.commit };
}

/** Step 4: the attempt is kept, its task too; the lease is freed. */
async function record(
  core: EngineCore,
  s: ThreadStep,
  o: {
    opId: string;
    commit: string;
    branch: string | null;
    stale: boolean;
    unfinished: UnfinishedKeep | null;
    lock: string | undefined;
    held: boolean;
  },
): Promise<void> {
  const c = s.view.checkout;
  if (c) await releaseGitOp(s, core.store, c, o.opId, (id) => core.wakeLeaseWaiters(id));
  const branch = o.branch ?? c?.branch ?? "HEAD";
  s.view.thread = {
    ...s.thread,
    review: "kept",
    keptCommit: o.commit,
    ...(o.stale ? { keptStale: true } : {}),
  };
  const task = await loadTask(core.store, s.thread.taskId);
  if (task && task.state === "open") {
    s.track("task", task);
    s.put("task", { ...task, state: "kept" } satisfies Task);
  }
  const short = o.commit.slice(0, 7);
  const later = o.stale ? " Edits made after the Receipt stay uncommitted." : "";
  // quirk: PLATFORM-074
  const index = o.unfinished
    ? ` Git's index couldn't be updated${o.lock ? " because it's locked" : ""}. Until Keep is finished, Git shows the opposite of the kept changes as staged, and committing that would undo them.`
    : "";
  const kept = o.held
    ? `Kept at ${short} on ${branch}, which already holds these changes, so no new commit was made.`
    : `Kept as ${short} on ${branch}.`;
  s.addItem({
    type: "notice",
    turnId: null,
    notice: "info",
    text: `${kept} Nothing was pushed.${later}${index}`,
    ...(o.lock ? { lock: o.lock } : {}),
    ...(o.unfinished ? { unfinishedKeep: o.unfinished } : {}),
  });
  s.tx.result = { commit: o.commit, branch };
}
