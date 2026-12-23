// `checkout.remove` (protocol.md §4.3): removes a managed worktree Mythra made, never another one.
// Refused while anything could still write there or read from it: a turn or queued send of any
// thread on it, a check run (the writer lease), a Run session or terminal (shared holders). Work
// that isn't committed stays unless the user explicitly discards it; the branch is deleted only when
// no commit on it is missing elsewhere, so kept work stays reachable. The row stays, marked removed.
import { isGitError } from "@mythra/git";
import type { Checkout, CheckoutId, ThreadId } from "@mythra/protocol";
import { checkRev, EngineError, invalidState, notFound } from "../errors.ts";
import { acquireGitOp, fromGitError, releaseGitOp } from "../git-ops.ts";
import { removeLock } from "../index-lock.ts";
import { LIVE_TURN_STATUSES, loadCheckout } from "../rows.ts";
import type { ThreadStep } from "../view.ts";
import type { Handled, HandlerCtx, HandlerTable } from "./context.ts";

interface RemoveArgs {
  checkoutId: CheckoutId;
  discardUncommitted: boolean;
}

type Removed = Awaited<ReturnType<HandlerCtx["core"]["ports"]["git"]["removeWorktree"]>>;

async function guard(ctx: HandlerCtx, s: ThreadStep, id: CheckoutId): Promise<Checkout> {
  const c = s.view.checkout;
  if (!c || c.id !== id) throw notFound("checkout", id);
  checkRev(c.rev, ctx.expectRev);
  if (c.kind !== "worktree") throw invalidState(c.kind, "only a managed worktree can be removed");
  if (c.removedAt) throw invalidState("removed", "this worktree was already removed");
  if (c.setup === "pending" || c.setup === "running" || c.identity.startsWith("pending:")) {
    throw invalidState(c.setup, "the worktree is still being set up");
  }
  const busy = await ctx.core.store.get(
    `SELECT 1 FROM threads t WHERE t.checkout_id = ? AND (
       EXISTS (SELECT 1 FROM turns WHERE thread_id = t.id AND status IN ${LIVE_TURN_STATUSES})
       OR EXISTS (SELECT 1 FROM queue_entries WHERE thread_id = t.id
                    AND state IN ('pending', 'held', 'dispatching')))`,
    [id],
  );
  if (busy) {
    throw new EngineError("THREAD_BUSY", "a turn is running or queued in this worktree");
  }
  return c;
}

async function remove(ctx: HandlerCtx, a: RemoveArgs): Promise<Handled> {
  const { core } = ctx;
  const known = await loadCheckout(core.store, a.checkoutId);
  if (!known) throw notFound("checkout", a.checkoutId);
  // Every thread on a checkout shares its lease; the first one's actor serializes the removal.
  const owner = await core.store.get<{ id: ThreadId }>(
    "SELECT id FROM threads WHERE checkout_id = ? ORDER BY created_at, id LIMIT 1",
    [a.checkoutId],
  );
  if (!owner) throw invalidState("noThread", "no thread uses this checkout");
  const project = await core.store.get<{ path: string }>("SELECT path FROM projects WHERE id = ?", [
    known.projectId,
  ]);
  if (!project) throw notFound("project", known.projectId);
  const actor = core.actor(owner.id);
  const opId = ctx.cmd.id;
  const wake = (identity: string) => core.wakeLeaseWaiters(identity);
  const c = (
    await actor.step(async (s) => {
      const checkout = await guard(ctx, s, a.checkoutId);
      await acquireGitOp(s, core.store, checkout, "remove", opId);
      return checkout;
    })
  ).value;
  let removed: Removed;
  try {
    // No turn runs here (the guard), but an idle provider process may still sit in the folder.
    // quirk: PLATFORM-028
    const threads = await core.store.all<{ id: ThreadId }>(
      "SELECT id FROM threads WHERE checkout_id = ?",
      [a.checkoutId],
    );
    await Promise.all(threads.map((t) => core.actor(t.id).runner.closeIdle()));
    removed = await core.ports.git.removeWorktree({
      repo: project.path,
      path: c.path,
      discardUncommitted: a.discardUncommitted,
    });
  } catch (err) {
    if (isGitError(err, "not-found")) {
      // Already gone from Git (a retry after a crash, or removed by hand): record it.
      removed = { freedBytes: 0, branch: { name: c.branch ?? "", deleted: false } };
    } else {
      await actor.step((s) => releaseGitOp(s, core.store, c, "remove", wake));
      throw fromGitError(err);
    }
  }
  const r = await actor.step(async (s) => {
    await releaseGitOp(s, core.store, c, "remove", wake);
    const now = s.view.checkout?.id === c.id ? s.view.checkout : c;
    s.setCheckout({ ...now, removedAt: s.at });
    const kept = removed.branch.deleted ? "" : ` The branch ${removed.branch.name} was kept.`;
    s.addItem({
      type: "notice",
      turnId: null,
      notice: "info",
      text: `The worktree was removed.${removed.branch.name ? kept : ""}`,
    });
    s.tx.result = {
      freedBytes: removed.freedBytes,
      ...(removed.branch.name ? { branch: removed.branch } : {}),
    };
  }, ctx.cmd);
  return { tx: r.tx, commit: r.commit };
}

export const checkoutHandlers: HandlerTable = {
  "checkout.remove": remove,
  "git.removeLock": removeLock,
};
