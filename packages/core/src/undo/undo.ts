// `turn.undo` (decisions/0010, protocol.md §6): the files go back to how they were when a turn
// started (plan.ts says which). Like Keep, it holds the checkout's Git-op lease throughout, so no
// turn, check or other Git op writes there meanwhile:
//
// 1. A step checks the thread and the turn, refuses while work runs there, and takes the lease.
// 2. A snapshot pins what the checkout holds now (the backup); the plan is made against it, and the
//    preview must still describe it (else STALE_SOURCE).
// 3. A step writes the backup's row and the undo notice (`running`): the intent, before any file.
// 4. The planned paths are restored in place and verified (@mythra/git `restorePaths`). Then a merge,
//    rebase, cherry-pick or revert that one of the undone turns began is called off (plan.ts
//    `operationToCallOff`); if Git refuses, the files go back.
// 5. A step settles the notice and frees the lease, with the command's receipt.
// A failure settles the notice as `failed` (nothing changed) or `partial`; recovery marks one left
// `running` as `interrupted`. Redo (redo.ts) puts the backup back. Commits and
// branches are never touched, Git's index only to call something off, and HEAD only to go back to the branch
// a rebase left. The thread's Receipt is then the one of the work that's left (standing.ts); check results
// go stale by the usual freshness rules.
import { GitError, headOnceCalledOff, isGitError, operationKind } from "@mythra/git";
import type { Checkout, Item, ThreadId, TurnId, UndoRecord } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { checkRev, EngineError, invalidState } from "../engine/errors.ts";
import { acquireGitOp, fromGitError, releaseGitOp } from "../engine/git-ops.ts";
import type { Handled, HandlerCtx } from "../engine/handlers/context.ts";
import { leaseState, leaseView, loadLeaseRow } from "../engine/leases.ts";
import type { GitPort } from "../engine/ports/git.ts";
import type { ThreadStep } from "../engine/view.ts";
import { insertRow } from "../store/sql.ts";
import {
  BUSY_TEXT,
  busyReason,
  type Live,
  planUndo,
  staleReason,
  type UndoPlan,
  undoableTurn,
  undoRevision,
} from "./plan.ts";
import { receiptAfterUndo, type Standing, standOn } from "./standing.ts";
import { quoteOf, undoWords } from "./words.ts";

interface UndoArgs {
  threadId: ThreadId;
  turnId: TurnId;
  previewId: string;
}

export async function undoTurn(ctx: HandlerCtx, a: UndoArgs): Promise<Handled> {
  const { core } = ctx;
  const actor = core.actor(a.threadId);
  const x = (
    await actor.step(async (s) => {
      checkRev(s.thread.rev, ctx.expectRev);
      const found = await undoableTurn(core, s.view, a.turnId);
      await refuseBusy(core, s, found.checkout);
      await acquireGitOp(s, core.store, found.checkout, "undo", ctx.cmd.id);
      return { ...found, view: s.view };
    })
  ).value;
  const c = x.checkout;

  let live: Live & { head: string };
  let plan: UndoPlan;
  let saved: string | undefined;
  try {
    const snap = await core.ports.git.snapshot(c.path, "undo");
    if (!snap.head) throw invalidState("unborn", "Undo needs a commit on this branch.");
    const operation = await core.ports.git.operation(c.path);
    live = { tree: snap.tree, head: snap.head, operation };
    const stale = staleReason(a.previewId, undoRevision(x.view, x.turn.id, live));
    if (stale) {
      const what = stale === "ran" ? "The thread ran" : "The files changed";
      throw new EngineError("STALE_SOURCE", `${what} since this was shown; look again.`, {
        details: { reason: stale },
      });
    }
    plan = await planUndo(core, c, x.turn, x.target, live);
    if (plan.files.length === 0 && !plan.callOff) {
      throw invalidState("nothingToUndo", "The files are already as they were before this turn.");
    }
    if (plan.callOff) saved = await core.ports.git.saveOperation(c.path);
  } catch (err) {
    await actor.step((s) => release(core, s, ctx.cmd.id));
    throw fromGitError(err);
  }

  const q = quoteOf(x.turn);
  const intent = (
    await actor.step((s) => {
      const id = s.env.next("SnapshotId");
      s.tx.write(
        insertRow("snapshots", {
          id,
          checkout_id: c.id,
          kind: "undo",
          head: live.head,
          tree: live.tree,
          captured_at: s.at,
        }),
      );
      return s.addItem({
        type: "notice",
        turnId: null,
        notice: "undo",
        text: undoWords.running(q),
        refs: [{ type: "turn", id: x.turn.id }],
        undo: {
          turnId: x.turn.id,
          backupSnapshotId: id,
          ...(saved ? { merge: saved } : {}),
          state: "running",
        },
      });
    })
  ).value;

  let restored: { tree: string; changed: number };
  try {
    restored = await restore(core, c.path, live.tree, x.target.tree, plan);
  } catch (err) {
    const partial = isGitError(err, "restore-partial");
    const e = undoError(err);
    await actor.step(async (s) => {
      await release(core, s, ctx.cmd.id);
      const text = partial ? undoWords.partial(q, e.why) : undoWords.failed(q, e.why);
      settle(s, intent, partial ? "partial" : "failed", text);
    });
    throw e.error;
  }

  let standing: Standing | null = null;
  try {
    const head = headOnceCalledOff(plan.callOff ?? "", live.head);
    const at = { path: c.path, head, tree: restored.tree };
    standing = await receiptAfterUndo(core, x.view.thread, x.turn, at);
  } catch (err) {
    core.log(`finding the Receipt after undoing ${x.turn.id} failed`, err);
  }
  const r = await actor.step(async (s) => {
    await release(core, s, ctx.cmd.id);
    const done = {
      files: restored.changed,
      later: plan.laterTurns,
      kept: plan.kept.length,
      calledOff: plan.callOff ? operationKind(plan.callOff) : null,
    };
    const before = standing ? standOn(s, standing) : null;
    settle(s, intent, "done", undoWords.done(q, done), {
      afterTree: restored.tree,
      ...(before ? { receiptBefore: before } : {}),
    });
    s.tx.result = { itemId: intent.id, files: restored.changed };
  }, ctx.cmd);
  return { tx: r.tx, commit: r.commit };
}

/** Steps 4's two parts: both are done, or neither (else `restore-partial`). */
async function restore(core: EngineCore, at: string, from: string, to: string, plan: UndoPlan) {
  const git = core.ports.git;
  const paths = plan.files.map((f) => f.path);
  const restored = await git.restorePaths(at, { from, to, paths });
  if (!plan.callOff) return restored;
  try {
    await git.callOff(at, plan.callOff);
  } catch (err) {
    await putFilesBack(git, at, { from: restored.tree, to: from, paths }, err);
    throw err;
  }
  return restored;
}

/** After Git's part failed: undoes the files' part, or throws `restore-partial`. */
export async function putFilesBack(
  git: GitPort,
  at: string,
  o: { from: string; to: string; paths: readonly string[] },
  cause: unknown,
): Promise<void> {
  await git.restorePaths(at, o).catch(() => {
    const why = cause instanceof Error ? cause.message : String(cause);
    throw new GitError("restore-partial", why, { cause });
  });
}

/**
 * THREAD_BUSY while a turn, checks, a Run session or a sub-agent works there; another writer is
 * LEASE_BUSY, with the lease as its holder (as the Git-op lease says).
 */
export async function refuseBusy(core: EngineCore, s: ThreadStep, c: Checkout): Promise<void> {
  const why = await busyReason(core, s.view, c);
  if (why === "busy") {
    const holder = leaseView(leaseState(await loadLeaseRow(core.store, c.identity)));
    throw new EngineError("LEASE_BUSY", BUSY_TEXT.busy, { details: { holder } });
  }
  if (why) throw new EngineError("THREAD_BUSY", BUSY_TEXT[why]);
}

/** Frees the undo's Git-op lease and wakes turns waiting for it. */
export async function release(core: EngineCore, s: ThreadStep, opId: string): Promise<void> {
  const c = s.view.checkout;
  if (c) await releaseGitOp(s, core.store, c, opId, (id) => core.wakeLeaseWaiters(id));
}

/** The undo notice, settled. */
function settle(
  s: ThreadStep,
  item: Item,
  state: UndoRecord["state"],
  text: string,
  done: Pick<UndoRecord, "afterTree" | "receiptBefore"> = {},
): void {
  if (item.type !== "notice" || !item.undo) return;
  const undo = { ...item.undo, state, ...done };
  s.updateItem({ ...item, text, undo });
}

/** A failed restore as the protocol reports it, and in a few words for the notice. */
function undoError(err: unknown): { error: EngineError; why: string } {
  if (isGitError(err, "dirty")) {
    return {
      why: "a file it would change was saved meanwhile.",
      error: invalidState("filesChanged", "A file changed while undoing, so nothing changed."),
    };
  }
  if (isGitError(err, "invalid")) {
    return {
      why: `${err.message}.`,
      error: invalidState("inTheWay", `${err.message}, so nothing changed.`),
    };
  }
  const error = fromGitError(err);
  return { error, why: error.message.endsWith(".") ? error.message : `${error.message}.` };
}
