// What just ended on a thread, for notifications (protocol.md §5.10). A run ends in several steps: its
// turn, its Receipt, then each of its checks. Only the engine knows which of them is the last, so it
// says so once instead of letting clients guess it from Desk entries that come and go. The ids are the
// run's own, so whoever shows one can tell it has shown it before. The thread keeps the last one until
// the user has seen it (attention.ts), for the Inbox.
import { attemptTitle, type CheckRun, type FinishedWork, type Turn } from "@mythra/protocol";
import { TERMINAL_SQL } from "../delegation/tasks.ts";
import type { Store } from "../store/store.ts";
import { EMPTY_REVIEW, failedChecks, isChecking, type ReviewView, reviewDetail } from "./review.ts";
import type { Tx } from "./tx.ts";
import type { ThreadStep, ThreadView } from "./view.ts";

/** Why the engine looks: something of the thread's ended that may have been the last of its work. */
export type WorkEnded =
  /** A run's turn ended, and its Receipt and the checks it starts are written. */
  | { turn: Turn }
  /** Check runs ended, all in one step. */
  | { checks: readonly CheckRun[] };

const INTERRUPTED: Partial<Record<NonNullable<Turn["endReason"]>, string>> = {
  engineLost: "The engine stopped while it worked.",
  processExited: "The provider's process exited.",
  providerError: "The provider reported an error.",
};

type News = Pick<FinishedWork, "id" | "outcome" | "detail" | "receiptId">;

/**
 * What the user should hear of it, or null: the work isn't over, or its end isn't news.
 * `subAgents`: some are still at work for this thread. Their results wake it, so it hasn't finished
 * before that run has.
 */
export function finishedWork(
  v: ThreadView,
  ended: WorkEnded,
  o: { subAgents: boolean; at: string },
): FinishedWork | null {
  const t = v.thread;
  if (t.state !== "open" || v.project.state === "removed") return null;
  // A sub-agent's end is its parent agent's news, and a turn that followed at once has its own.
  if (t.lineage.kind === "child" || v.activeTurn) return null;
  const byHand = "checks" in ended && ended.checks.every((c) => !c.turnId);
  const news = byHand
    ? checksEnded(v.review ?? EMPTY_REVIEW, ended.checks)
    : runEnded(v, ended, o.subAgents);
  if (!news) return null;
  return { projectId: t.projectId, threadId: t.id, title: attemptTitle(t), at: o.at, ...news };
}

/** A run is told at once if it broke off, at its first failed check, or once nothing goes on. */
function runEnded(v: ThreadView, ended: WorkEnded, subAgents: boolean): News | null {
  const review = v.review ?? EMPTY_REVIEW;
  const last = v.latestTurn;
  if (!last) return null;
  if ("turn" in ended) {
    const { turn } = ended;
    if (turn.id !== last.id) return null; // a later run is over too
    if (turn.status === "failed" || turn.status === "interrupted") {
      // Stopped by the user, or ended by their answer: they know.
      if (turn.stopRequested || turn.endReason === "resolvedByUser") return null;
      const why = turn.endReason && INTERRUPTED[turn.endReason];
      return { id: turn.id, outcome: turn.status, detail: turn.error?.message ?? why ?? "" };
    }
  }
  // One that broke off was told then, whatever its checks say after it.
  if (last.status !== "completed") return null;
  const receipt = review.receipt?.turnId === last.id ? review.receipt : null;
  // An older run's check ended, and this run's own Receipt and checks aren't written yet.
  if ("checks" in ended && !receipt && !ended.checks.some((c) => c.turnId === last.id)) return null;
  const failed = receipt !== null && failedChecks(review.checks) > 0;
  if (!failed && (isChecking(review) || subAgents)) return null;
  return {
    id: last.id,
    outcome: failed ? "checksFailed" : "completed",
    detail: receipt ? reviewDetail(receipt, review.checks) : "",
    ...(receipt ? { receiptId: receipt.id } : {}),
  };
}

/** Checks started by hand say how they went once the last of them ended, unless it was cancelled. */
function checksEnded(review: ReviewView, ended: readonly CheckRun[]): News | null {
  const run = ended.filter((c) => c.status !== "cancelled").at(-1);
  if (!run || !review.receipt || isChecking(review)) return null;
  const failed = failedChecks(review.checks) > 0;
  const passed = review.checks.filter((c) => c.status === "passed").length;
  const of = review.checks.length;
  const all = of === 1 ? "The check passed" : `${passed} of ${of} checks passed`;
  return {
    id: run.id,
    outcome: failed ? "checksFailed" : "checksPassed",
    detail: failed ? reviewDetail(review.receipt, review.checks) : all,
    receiptId: review.receipt.id,
  };
}

/** A sub-agent whose result will come back to this thread is still at work. */
export async function subAgentsAtWork(store: Store, threadId: string): Promise<boolean> {
  const at = await store.get(
    `SELECT 1 AS x FROM delegated_tasks WHERE parent_thread_id = ? AND delivery != 'disposed'
       AND status NOT IN ${TERMINAL_SQL} LIMIT 1`,
    [threadId],
  );
  return at !== undefined;
}

/** In a step of the thread: announces what ended, if that is news. */
export async function announceFinished(
  store: Store,
  s: ThreadStep,
  ended: WorkEnded,
): Promise<void> {
  const subAgents = await subAgentsAtWork(store, s.thread.id);
  const work = finishedWork(s.view, ended, { subAgents, at: s.at });
  if (!work) return;
  s.finished(work);
  s.tx.change({ op: "upsert", ref: { type: "finishedWork", id: work.id }, value: work }, ["desk"]);
}

/** Enough for whatever ends while a client reconnects. */
const KEPT = 50;

/** The last few, for the `desk` snapshot. In memory: after a restart there's only what recovery ended. */
export class RecentlyFinished {
  #kept: readonly FinishedWork[] = [];

  /** Oldest first. */
  get list(): readonly FinishedWork[] {
    return this.#kept;
  }

  /** Hears every committed transaction. */
  committed(tx: Tx): void {
    for (const c of tx.changes) {
      if (c.op !== "upsert" || c.ref.type !== "finishedWork") continue;
      const work = c.value as FinishedWork;
      this.#kept = [...this.#kept.filter((x) => x.id !== work.id), work].slice(-KEPT);
    }
  }
}
