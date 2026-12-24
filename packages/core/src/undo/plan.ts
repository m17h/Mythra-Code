// Undo this turn (decisions/0010): what undoing a turn changes. The files go back to the snapshot
// taken when the turn started, but only those this thread's turns changed from then on; a file
// changed only outside them (by hand, or by another thread sharing the folder) stays as it is.
//
// The turns' own snapshots split the time since that turn started into turns (start → end) and
// gaps (end → next start, and the last end → now). A path any turn changed goes back; one that also
// changed in a gap is `edited`, since undo replaces that edit too (the backup keeps it for Redo).
// A turn missing a snapshot merges into the turn around it, so its files go back as well.
import { headOnceCalledOff, operationKind } from "@mythra/git";
import type { Checkout, ThreadId, Turn, TurnId, UndoFile, UndoPreview } from "@mythra/protocol";
import { UNDO_LIMITS } from "@mythra/protocol";
import { isResolved } from "../engine/binding.ts";
import type { EngineCore } from "../engine/core.ts";
import { EngineError, invalidState, notFound } from "../engine/errors.ts";
import { heldByOwnGroup, leaseState, loadLeaseRow } from "../engine/leases.ts";
import { loadTurn, parseDocs } from "../engine/rows.ts";
import { loadView, type ThreadView } from "../engine/view.ts";
import { isTerminalTurn } from "../lifecycle/turn-types.ts";
import { canonicalJson, sha256Hex } from "../store/hash.ts";

export interface SnapRow {
  id: string;
  checkoutId: string;
  head: string;
  tree: string;
  /** The merge, rebase, cherry-pick or revert under way then, "" for none; null when nobody looked. */
  operation: string | null;
}

/** The files as they are now. */
export interface Live {
  tree: string;
  head: string | null;
  /** What's under way in Git (`GitPort.operation`), or "". */
  operation: string;
}

export interface UndoPlan {
  /** The turn's start snapshot: what the files go back to. */
  target: SnapRow;
  /** Every file undo changes, edited ones first. */
  files: UndoFile[];
  /** Files changed since the turn started, but not by the thread's turns: left as they are. */
  kept: string[];
  laterTurns: number;
  /** What to call off in Git, which one of these turns began, or null (`operationToCallOff`). */
  callOff: string | null;
}

/** Snapshot rows by id. */
export async function loadSnaps(core: EngineCore, ids: string[]): Promise<Map<string, SnapRow>> {
  if (ids.length === 0) return new Map();
  const rows = await core.store.all<{
    id: string;
    checkout_id: string;
    head: string;
    tree: string;
    operation: string | null;
  }>(
    "SELECT id, checkout_id, head, tree, merging AS operation FROM snapshots WHERE id IN (SELECT value FROM json_each(?))",
    [JSON.stringify(ids)],
  );
  return new Map(rows.map((r) => [r.id, { ...r, checkoutId: r.checkout_id }]));
}

/** The thread's Git checkout, ready for undo (not removed, set up, not a chat's folder). */
export function undoCheckout(v: ThreadView): Checkout {
  const c = v.checkout;
  if (v.thread.state !== "open") {
    throw invalidState(v.thread.state, "Only an open thread's turns can be undone.");
  }
  if (v.thread.lineage.kind === "child") {
    throw invalidState("child", "A sub-agent's turns are undone from its parent's thread.");
  }
  if (v.project.kind !== "git" || !c || c.kind === "conversationOnly") {
    throw new EngineError("NOT_GIT", "Undo needs a Git checkout.");
  }
  if (c.removedAt) throw invalidState("checkoutRemoved", "This thread's worktree was removed.");
  if (!isResolved(c)) throw invalidState(c.setup, "This thread's worktree isn't ready.");
  return c;
}

/** A finished turn of the thread whose start snapshot is in its checkout. */
export async function undoableTurn(core: EngineCore, v: ThreadView, turnId: TurnId) {
  const c = undoCheckout(v);
  const turn = await loadTurn(core.store, turnId);
  if (!turn || turn.threadId !== v.thread.id) throw notFound("turn", turnId);
  if (!isTerminalTurn(turn.status))
    throw new EngineError("THREAD_BUSY", "This turn hasn't finished.");
  const target = turn.startSnapshotId
    ? (await loadSnaps(core, [turn.startSnapshotId])).get(turn.startSnapshotId)
    : undefined;
  if (!target) throw invalidState("noSnapshot", "This turn has no snapshot to go back to.");
  if (target.checkoutId !== c.id) {
    throw invalidState("otherCheckout", "This turn ran in another checkout.");
  }
  return { checkout: c, turn, target };
}

/**
 * Why undo can't run in this checkout right now (a turn, checks, Run, a sub-agent or another
 * writer), or null. The lease answers for the rest: the thread's turn group holds it until its last
 * member ends, so with no turn of its own running, its own group holding it is a sub-agent at work.
 */
export async function busyReason(
  core: EngineCore,
  v: ThreadView,
  c: Checkout,
): Promise<UndoPreview["blocked"]> {
  if (v.activeTurn) return "turn";
  if ((v.review?.live.length ?? 0) > 0) return "checks";
  const lease = leaseState(await loadLeaseRow(core.store, c.identity));
  if (lease.shared.runSessions > 0) return "run";
  if (heldByOwnGroup(lease, v.thread.id)) return "subagent";
  return lease.state === "free" ? null : "busy";
}

export const BUSY_TEXT: Record<NonNullable<UndoPreview["blocked"]>, string> = {
  turn: "A turn is running in this thread.",
  checks: "Checks are running for this thread.",
  run: "The app is running from this checkout (Run). Stop it first.",
  subagent: "A sub-agent is working in this checkout.",
  busy: "Another task is using this checkout.",
};

/**
 * What a preview was built from: the thread's latest turn, then the files (HEAD and the tree).
 * `turn.undo` compares the two halves to say which changed (STALE_SOURCE `ran` or `files`).
 */
export function undoRevision(
  v: ThreadView,
  turnId: TurnId,
  live: Pick<Live, "tree" | "head">,
): string {
  const ran = canonicalJson({ v: 1, turn: turnId, latest: v.latestTurn });
  const files = canonicalJson({ v: 1, tree: live.tree, head: live.head });
  return `up1_${sha256Hex(ran).slice(0, 16)}${sha256Hex(files).slice(0, 16)}`;
}

export function staleReason(previewId: string, now: string): "ran" | "files" | null {
  if (previewId === now) return null;
  return previewId.slice(0, 20) === now.slice(0, 20) ? "files" : "ran";
}

/** Plans undoing `turn` against the files as they are now (`live`). */
export async function planUndo(
  core: EngineCore,
  c: Checkout,
  turn: Turn,
  target: SnapRow,
  live: Live,
): Promise<UndoPlan> {
  const git = core.ports.git;
  const turns = parseDocs<Turn>(
    await core.store.all("SELECT doc FROM turns WHERE thread_id = ? AND seq >= ? ORDER BY seq", [
      turn.threadId,
      turn.seq,
    ]),
  );
  const ids = turns.flatMap((t) => [t.startSnapshotId, t.endSnapshotId]).filter((x) => !!x);
  const snaps = await loadSnaps(core, ids as string[]);
  const own = (id: string | undefined) => {
    const s = id ? snaps.get(id) : undefined;
    return s?.checkoutId === c.id ? s : undefined;
  };
  const points: Point[] = [];
  for (const t of turns) {
    const start = own(t.startSnapshotId);
    const end = own(t.endSnapshotId);
    if (start) points.push({ ...start, end: false });
    if (end) points.push({ ...end, end: true });
  }
  points.push({ ...live, end: false });
  const callOff = operationToCallOff(points);
  // A segment from a turn's end to the next start (or to now) is a gap; every other is a turn's.
  const segments = points.slice(1).map((b, i) => {
    const a = points[i] as Point;
    return { from: a.tree, to: b.tree, gap: isGap(a, b) };
  });
  const [diffs, now, staged] = await Promise.all([
    inPool(segments, 4, (x) => git.treeChanges(c.path, x.from, x.to)),
    git.treeChanges(c.path, live.tree, target.tree),
    git.stagedPaths(c.path).catch(() => [] as string[]),
  ]);
  const byTurns = new Set<string>();
  const outside = new Set<string>();
  segments.forEach((x, i) => {
    for (const ch of diffs[i] ?? []) (x.gap ? outside : byTurns).add(ch.path);
  });
  // Calling it off unstages everything.
  const stagedSet = new Set(callOff ? [] : staged);
  const files: UndoFile[] = [];
  const kept: string[] = [];
  for (const ch of now) {
    // Submodules are never restored in place.
    const sub = ch.oldMode === "160000" || ch.newMode === "160000";
    if (sub || !byTurns.has(ch.path)) {
      kept.push(ch.path);
      continue;
    }
    files.push({
      path: ch.path,
      change: ch.status === "added" ? "restore" : ch.status === "deleted" ? "remove" : "revert",
      edited: outside.has(ch.path),
      staged: stagedSet.has(ch.path),
    });
  }
  files.sort(
    (a, b) => Number(b.edited) - Number(a.edited) || a.path.localeCompare(b.path, "en-US"),
  );
  const laterTurns = turns.slice(1).filter((t) => own(t.startSnapshotId)).length;
  return { target, files, kept: kept.sort(), laterTurns, callOff };
}

/** A turn's start or end, or now. */
export interface Point {
  tree: string;
  operation: string | null;
  end: boolean;
}

const isGap = (a: Point, b: Point) => a.end && !b.end;

/**
 * The merge, rebase, cherry-pick or revert under way now, when one of the turns began it: the files go back
 * to before it, so it's called off with them. Otherwise Git would go on with it in files that have none of
 * it, and Keep would refuse for good. One from before the turns, or begun in a gap (by hand), is the user's
 * and stays, and so does one nobody can say it of. `points` go from the start of the turn undone to now.
 */
// quirk: GIT-056
export function operationToCallOff(points: readonly Point[]): string | null {
  const now = points.at(-1)?.operation;
  if (!now || points[0]?.operation !== "") return null;
  const before = points.findLastIndex((p) => p.operation !== now);
  const a = points[before] as Point;
  const b = points[before + 1] as Point;
  return a.operation === null || isGap(a, b) ? null : now;
}

/** `undo.preview`: what `turn.undo` would do right now. A read: nothing is pinned or written. */
export async function previewUndo(
  core: EngineCore,
  p: { threadId: ThreadId; turnId: TurnId },
): Promise<UndoPreview> {
  const loaded = await loadView(core.store, p.threadId);
  if (!loaded) throw notFound("thread", p.threadId);
  const v = loaded.view;
  const { checkout: c, turn, target } = await undoableTurn(core, v, p.turnId);
  const git = core.ports.git;
  const [tree, operation, head] = await Promise.all([
    git.liveTree(c.path),
    git.operation(c.path),
    git.commitInfo(c.path, "HEAD").then(
      (h) => h.id,
      () => null,
    ),
  ]);
  const live = { tree, head, operation };
  const plan = await planUndo(core, c, turn, target, live);
  const max = UNDO_LIMITS.previewFiles;
  return {
    previewId: undoRevision(v, turn.id, live),
    threadId: v.thread.id,
    turnId: turn.id,
    files: plan.files.slice(0, max),
    totalFiles: plan.files.length,
    edited: plan.files.filter((f) => f.edited).length,
    staged: plan.files.filter((f) => f.staged).length,
    kept: plan.kept.slice(0, max),
    totalKept: plan.kept.length,
    laterTurns: plan.laterTurns,
    ...(plan.callOff ? { callsOff: operationKind(plan.callOff) } : {}),
    headMoved: headOnceCalledOff(plan.callOff ?? "", head) !== target.head,
    blocked: await busyReason(core, v, c),
  };
}

/** `fn` over `items`, at most `n` at a time, results in order. */
async function inPool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}
