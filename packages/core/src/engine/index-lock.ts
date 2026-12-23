// `git.removeLock`: takes away the `index.lock` a stopped Git command left in the thread's repository,
// because the user asked. @mythra/git decides whether it may go. What named the lock in this thread (its
// Land, notices) stops offering that in the same step as the command's receipt, so a lost reply
// is answered from there and nothing is removed twice.
import type { LockRemoval } from "@mythra/git";
import type { Item, ThreadId } from "@mythra/protocol";
import { EngineError, invalidState, notFound, unsupported } from "./errors.ts";
import { fromGitError } from "./git-ops.ts";
import { type Handled, type HandlerCtx, onThread } from "./handlers/context.ts";
import { parseDocs } from "./rows.ts";
import { loadView } from "./view.ts";

const lockWords = {
  removed: (lock: string) => `Removed the lock a stopped Git command left behind (${lock}).`,
  gone: "Git's lock was gone already.",
  finishKeep: "Keep isn't finished yet: use Finish Keep.",
  again: "Git's lock is gone. Try again.",
  sure: (pid: number) =>
    `A Git command is running in this project (process ${pid}), so the lock stays. Try again when it's done.`,
  maybe: (pid: number) =>
    `A Git command that may be using this project is running (process ${pid}), so the lock stays. Try again when it's done.`,
  fresh:
    "The lock was written just now, so a Git command is likely at work. Try again in a moment.",
  held: "The lock couldn't be deleted: a program has it open, or you don't have permission.",
  unknown: "Mythra couldn't check whether a Git command is running, so the lock stays.",
  notALock: "That isn't a Git lock of this project.",
};

function refusal(r: Exclude<LockRemoval, { as: "removed" | "gone" }>): EngineError {
  if (r.as !== "inUse") return invalidState(r.as, lockWords[r.as]);
  return invalidState(r.as, r.sure ? lockWords.sure(r.pid) : lockWords.maybe(r.pid));
}

export async function removeLock(
  ctx: HandlerCtx,
  a: { threadId: ThreadId; lock: string },
): Promise<Handled> {
  const { store, ports } = ctx.core;
  const view = (await loadView(store, a.threadId))?.view;
  if (!view) throw notFound("thread", a.threadId);
  if (view.project.kind !== "git") throw new EngineError("NOT_GIT", lockWords.notALock);
  if (!ports.git.removeLock) throw unsupported("git.removeLock");
  const r = await ports.git.removeLock(view.project.path, a.lock).catch((err: unknown) => {
    throw fromGitError(err);
  });
  if (r.as !== "removed" && r.as !== "gone") throw refusal(r);

  return onThread(ctx, a.threadId, async (s) => {
    const land = s.thread.land;
    if (land?.lock === a.lock) {
      const { lock: _, ...rest } = land;
      s.view.thread = { ...s.thread, land: { ...rest, error: lockWords.again, updatedAt: s.at } };
    }
    const named = parseDocs<Item>(
      await store.all(
        `SELECT doc FROM items WHERE thread_id = ? AND type = 'notice'
           AND json_extract(doc, '$.lock') = ?`,
        [a.threadId, a.lock],
      ),
    );
    let unfinished = false;
    for (const item of named) {
      if (item.type !== "notice") continue;
      unfinished ||= item.unfinishedKeep !== undefined;
      const { lock: _, ...rest } = item;
      s.updateItem(rest);
    }
    const text = r.as === "removed" ? lockWords.removed(a.lock) : lockWords.gone;
    const next = unfinished ? ` ${lockWords.finishKeep}` : "";
    s.addItem({ type: "notice", turnId: null, notice: "info", text: text + next });
    s.tx.result = { removed: r.as === "removed" };
  });
}
