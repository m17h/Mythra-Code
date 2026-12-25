// `attempt.finishKeep`: a Keep whose commit landed while Git's index couldn't be updated (a lock was in
// the way, index-lock.ts) says so on its notice (`unfinishedKeep`). This does that last step, only because
// the user asked: @mythra/git looks first whether the branch still has the kept commit and which files
// were staged or committed since. The notice stops offering it in the same step as the command's receipt.
// If the engine stops in between, the offer is still there, and doing it again changes nothing.
import { isGitError } from "@mythra/git";
import type { Item, ItemId, ThreadId } from "@mythra/protocol";
import { EngineError, invalidState, unsupported } from "./errors.ts";
import { acquireGitOp, fromGitError, releaseGitOp } from "./git-ops.ts";
import type { Handled, HandlerCtx } from "./handlers/context.ts";
import { parseDoc } from "./rows.ts";
import type { ThreadStep } from "./view.ts";

type Notice = Extract<Item, { type: "notice" }>;

const words = {
  done: "Finished Keep: Git's index has the kept files now.",
  left: (n: number) =>
    `Finished Keep: Git's index has the kept files now, except ${n === 1 ? "one that was" : `${n} that were`} staged or committed again since. ${n === 1 ? "It was" : "They were"} left alone: check what is staged before you commit.`,
  moved: (commit: string) =>
    `The branch checked out here no longer has the kept commit ${commit.slice(0, 7)}, so nothing was changed. Check what is staged before you commit.`,
  nothing: "There's nothing left to finish for this Keep.",
};

export async function finishKeep(
  ctx: HandlerCtx,
  a: { threadId: ThreadId; itemId: ItemId },
): Promise<Handled> {
  const { core } = ctx;
  const { git } = core.ports;
  if (!git.finishKeep) throw unsupported("attempt.finishKeep");
  const actor = core.actor(a.threadId);
  const load = async (s: ThreadStep): Promise<Notice | null> => {
    const item = parseDoc<Item>(
      await core.store.get("SELECT doc FROM items WHERE id = ? AND thread_id = ?", [
        a.itemId,
        s.thread.id,
      ]),
    );
    return item?.type === "notice" ? item : null;
  };
  const free = async (s: ThreadStep) => {
    const c = s.view.checkout;
    if (c) await releaseGitOp(s, core.store, c, ctx.cmd.id, (id) => core.wakeLeaseWaiters(id));
  };

  const { path, unfinished } = (
    await actor.step(async (s) => {
      const c = s.view.checkout;
      const unfinished = (await load(s))?.unfinishedKeep;
      if (!unfinished) throw invalidState("nothingToFinish", words.nothing);
      if (!c || c.removedAt) {
        throw invalidState("checkoutRemoved", "this attempt's worktree was removed");
      }
      if (s.view.activeTurn) {
        throw new EngineError("THREAD_BUSY", "a turn is running in this attempt");
      }
      await acquireGitOp(s, core.store, c, "keep", ctx.cmd.id);
      return { path: c.path, unfinished };
    })
  ).value;

  let left: number;
  try {
    const r = await git.finishKeep(path, unfinished);
    if (r.as === "moved") throw invalidState("headMoved", words.moved(unfinished.commit));
    left = r.left;
  } catch (err) {
    const lock = isGitError(err, "index-locked") ? err.lockFile : null;
    await actor.step(async (s) => {
      await free(s);
      const item = await load(s);
      // Locked again: Remove lock is the way on, as it was after the Keep.
      if (item && lock !== null) s.updateItem({ ...item, lock });
    });
    throw fromGitError(err, a.threadId);
  }
  const r = await actor.step(async (s) => {
    await free(s);
    const item = await load(s);
    if (item) {
      const { unfinishedKeep: _, lock: __, ...rest } = item;
      s.updateItem(rest);
    }
    const text = left === 0 ? words.done : words.left(left);
    s.addItem({ type: "notice", turnId: null, notice: "info", text });
    s.tx.result = { left };
  }, ctx.cmd);
  return { tx: r.tx, commit: r.commit };
}
