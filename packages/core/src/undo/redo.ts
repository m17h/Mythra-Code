// `turn.redo` (decisions/0010): puts back what the thread's last undo changed, from the backup the
// undo pinned before touching anything. After a finished undo, the files it changed must still be
// as it left them; otherwise Redo would overwrite edits made since, and it refuses. After an undo
// that stopped partway or was cut short, every file it could have touched that differs from the
// backup goes back. A merge or rebase (and so on) the undo called off comes back too, or nothing
// does: without it, the files would hold its conflicts as if they were work. Same lease and refusals as
// undo; a turn that ran since the undo ends Redo.
import { isGitError } from "@mythra/git";
import type { Item, ItemId, ThreadId, UndoRecord } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { checkRev, invalidState } from "../engine/errors.ts";
import { acquireGitOp, fromGitError } from "../engine/git-ops.ts";
import type { Handled, HandlerCtx } from "../engine/handlers/context.ts";
import { loadTurn, parseDoc, parseDocs } from "../engine/rows.ts";
import { loadSnaps, type SnapRow, undoCheckout } from "./plan.ts";
import { type Standing, standingOf, standOn } from "./standing.ts";
import { putFilesBack, refuseBusy, release } from "./undo.ts";
import { quoteOf, undoWords } from "./words.ts";

type UndoItem = Extract<Item, { type: "notice" }> & { undo: UndoRecord };

interface Redo {
  path: string;
  item: UndoItem;
  backup: SnapRow;
}

export async function redoUndo(
  ctx: HandlerCtx,
  a: { threadId: ThreadId; itemId: ItemId },
): Promise<Handled> {
  const { core } = ctx;
  const actor = core.actor(a.threadId);
  const x = (
    await actor.step(async (s): Promise<Redo> => {
      checkRev(s.thread.rev, ctx.expectRev);
      const c = undoCheckout(s.view);
      const item = await lastUndo(core, s.thread.id);
      if (!item || item.id !== a.itemId) {
        throw invalidState("notLatest", "Only the thread's last undo can be redone.");
      }
      const state = item.undo.state;
      if (state === "redone") throw invalidState(state, "This undo was already redone.");
      if (state === "running") throw invalidState(state, "This undo is still running.");
      if (state === "failed") throw invalidState(state, "This undo didn't change anything.");
      const later = await core.store.get(
        "SELECT 1 AS x FROM turns WHERE thread_id = ? AND created_at > ? LIMIT 1",
        [s.thread.id, item.at],
      );
      if (later)
        throw invalidState("laterTurn", "A turn ran after this undo, so it can't be redone.");
      const backup = (await loadSnaps(core, [item.undo.backupSnapshotId])).get(
        item.undo.backupSnapshotId,
      );
      if (backup?.checkoutId !== c.id) {
        throw invalidState("noSnapshot", "The files from before the undo aren't saved here.");
      }
      await refuseBusy(core, s, c);
      await acquireGitOp(s, core.store, c, "undo", ctx.cmd.id);
      return { path: c.path, item, backup };
    })
  ).value;

  let changed: number;
  try {
    changed = (await putBack(core, x)).changed;
  } catch (err) {
    await actor.step((s) => release(core, s, ctx.cmd.id));
    if (isGitError(err, "dirty")) {
      throw invalidState(
        "filesChanged",
        "Files the undo changed were edited since, and Redo would overwrite those edits.",
      );
    }
    if (isGitError(err, "invalid")) {
      throw invalidState("cantRedo", `${err.message}, so nothing changed.`);
    }
    throw fromGitError(err);
  }

  const before = await receiptBefore(core, x);
  const turn = await loadTurn(core.store, x.item.undo.turnId);
  const q = turn ? quoteOf(turn) : "this turn";
  const r = await actor.step(async (s) => {
    await release(core, s, ctx.cmd.id);
    s.updateItem({ ...x.item, undo: { ...x.item.undo, state: "redone" } });
    if (before) standOn(s, before);
    const item = s.addItem({
      type: "notice",
      turnId: null,
      notice: "redo",
      text: undoWords.redone(q, changed),
      refs: [{ type: "turn", id: x.item.undo.turnId }],
    });
    s.tx.result = { itemId: item.id, files: changed };
  }, ctx.cmd);
  return { tx: r.tx, commit: r.commit };
}

/** The Receipt the undo went back from, unless something was committed since. */
async function receiptBefore(core: EngineCore, x: Redo): Promise<Standing | null> {
  const before = x.item.undo.receiptBefore;
  if (!before) return null;
  const head = await core.ports.git.commitInfo(x.path, "HEAD").catch(() => null);
  return head?.id === x.backup.head
    ? standingOf(core, x.item.threadId, before.id, before.review)
    : null;
}

/** Restores the backup where the undo changed things (see the header). */
async function putBack(core: EngineCore, x: Redo): Promise<{ changed: number }> {
  const git = core.ports.git;
  const { merge: saved } = x.item.undo;
  const putOperationBack = saved ? await git.returnOperation(x.path, saved) : null;
  const o = await toRestore(core, x);
  const restored = await git.restorePaths(x.path, o);
  try {
    await putOperationBack?.();
  } catch (err) {
    await putFilesBack(git, x.path, { from: restored.tree, to: o.from, paths: o.paths }, err);
    throw err;
  }
  return restored;
}

async function toRestore(core: EngineCore, x: Redo) {
  const git = core.ports.git;
  const { afterTree, state, turnId } = x.item.undo;
  const to = x.backup.tree;
  if (state === "done" && afterTree) {
    const paths = (await git.treeChanges(x.path, afterTree, to)).map((c) => c.path);
    return { from: afterTree, to, paths };
  }
  const turn = await loadTurn(core.store, turnId);
  const start = turn?.startSnapshotId;
  const target = start ? (await loadSnaps(core, [start])).get(start) : undefined;
  if (!target) throw invalidState("noSnapshot", "The turn's snapshot isn't saved any more.");
  const [live, touched] = await Promise.all([
    git.liveTree(x.path),
    git.treeChanges(x.path, to, target.tree),
  ]);
  return { from: live, to, paths: touched.map((c) => c.path) };
}

/** The thread's most recent undo notice. */
async function lastUndo(core: EngineCore, threadId: string): Promise<UndoItem | null> {
  const item = parseDoc<Item>(
    await core.store.get(
      `SELECT doc FROM items WHERE thread_id = ? AND type = 'notice'
          AND json_extract(doc, '$.notice') = 'undo' ORDER BY seq DESC LIMIT 1`,
      [threadId],
    ),
  );
  return item?.type === "notice" && item.undo ? (item as UndoItem) : null;
}

/** Startup recovery: an undo the engine stopped during is `interrupted`; Redo can put it back. */
export async function recoverUndos(core: EngineCore): Promise<void> {
  const items = parseDocs<Item>(
    await core.store.all(
      `SELECT doc FROM items WHERE type = 'notice'
          AND json_extract(doc, '$.undo.state') = 'running'`,
    ),
  );
  for (const item of items) {
    if (item.type !== "notice" || !item.undo) continue;
    const undo: UndoRecord = { ...item.undo, state: "interrupted" };
    const turn = await loadTurn(core.store, undo.turnId);
    const text = undoWords.interrupted(turn ? quoteOf(turn) : "this turn");
    await core
      .actor(item.threadId)
      .step((s) => s.updateItem({ ...item, text, undo }))
      .catch((err) => core.log(`recovering undo ${item.id} failed`, err));
  }
}
