// What a thread's step knows about its review: the latest Receipt (a summary, not the file list)
// and the state of its check runs. The Desk's failed-checks, ready-to-review and checking entries
// and the thread's `checking` activity are derived from it, in every step, like the rest.
import type { CheckRun, Receipt, ReceiptId } from "@mythra/protocol";
import type { Row } from "../store/messages.ts";

export interface ReceiptSummary {
  id: ReceiptId;
  createdAt: string;
  files: number;
  insertions: number;
  deletions: number;
  risks: number;
}

export interface ReviewView {
  receipt: ReceiptSummary | null;
  /**
   * One run per check: the latest Receipt's own, in its order, or the newest that ended since. A
   * check run again counts by its new result, and one pinned after the Receipt counts too.
   */
  checks: { id: string; checkId: string; status: CheckRun["status"] }[];
  /** This thread's check runs that haven't ended. */
  live: string[];
}

export const EMPTY_REVIEW: ReviewView = { receipt: null, checks: [], live: [] };

const LIVE: readonly CheckRun["status"][] = ["queued", "preparing", "running", "verifying"];
const LIVE_SQL = `(${LIVE.map((s) => `'${s}'`).join(", ")})`;
export const FAILED_CHECK: ReadonlySet<CheckRun["status"]> = new Set([
  "failed",
  "errored",
  "timedOut",
]);

/** The latest receipt's summary columns, from the thread's `latestReceiptId`. */
const RECEIPT_COLUMNS = `id, thread_id, created_at,
  json_extract(doc, '$.stats.files') AS files,
  json_extract(doc, '$.stats.insertions') AS insertions,
  json_extract(doc, '$.stats.deletions') AS deletions,
  json_array_length(doc, '$.risks') AS risks,
  json_extract(doc, '$.checkRunIds') AS check_ids`;

/** Reads for one thread (a step's view). */
export const reviewReads = (threadId: string) =>
  reviewReadsFor(":thread").map((read) => ({ ...read, params: { thread: threadId } }));

/** Reads for every thread a subquery names (the Desk snapshot). */
export function reviewReadsFor(threadIdsSql: string): { sql: string }[] {
  const latest = `SELECT r.* FROM threads t JOIN receipts r
      ON r.id = json_extract(t.doc, '$.latestReceiptId') WHERE t.id IN (${threadIdsSql})`;
  return [
    { sql: `SELECT ${RECEIPT_COLUMNS} FROM (${latest})` },
    {
      sql: `SELECT id, thread_id, check_id, status FROM check_runs WHERE id IN (
                SELECT id FROM check_runs WHERE thread_id IN (${threadIdsSql}) AND status IN ${LIVE_SQL}
                UNION SELECT j.value FROM (${latest}) r, json_each(r.doc, '$.checkRunIds') j
                UNION SELECT c.id FROM (${latest}) r JOIN check_runs c ON c.thread_id = r.thread_id
                  WHERE c.ended_at > r.created_at AND c.status != 'cancelled'
                    AND json_extract(c.doc, '$.target') = 'attempt')
              ORDER BY ended_at, id`,
    },
  ];
}

/** Builds one thread's review from the rows `reviewReads`/`reviewReadsFor` returned. */
export function parseReview(threadId: string, receipts: Row[], runs: Row[]): ReviewView {
  const r = receipts.find((x) => x.thread_id === threadId);
  const ids: string[] = r?.check_ids ? (JSON.parse(String(r.check_ids)) as string[]) : [];
  const mine = runs
    .filter((x) => x.thread_id === threadId)
    .map((x) => ({
      id: String(x.id),
      checkId: String(x.check_id),
      status: String(x.status) as CheckRun["status"],
    }));
  const live = mine.filter((x) => LIVE.includes(x.status));
  const own = ids.flatMap((id) => mine.find((x) => x.id === id) ?? []);
  // Those that ended since, oldest first.
  const since = mine.filter((x) => !own.includes(x) && !live.includes(x));
  return {
    receipt: r
      ? {
          id: String(r.id) as ReceiptId,
          createdAt: String(r.created_at),
          files: Number(r.files ?? 0),
          insertions: Number(r.insertions ?? 0),
          deletions: Number(r.deletions ?? 0),
          risks: Number(r.risks ?? 0),
        }
      : null,
    checks: since.reduce(newest, own),
    live: live.map((x) => x.id),
  };
}

/** `run` in the place of its check's older one. */
function newest(checks: ReviewView["checks"], run: ReviewView["checks"][number]) {
  const at = checks.findIndex((c) => c.checkId === run.checkId);
  return at < 0 ? [...checks, run] : checks.with(at, run);
}

/** The review after a Receipt (and the check runs it queued) was written. */
export function withReceipt(r: Receipt, runs: readonly CheckRun[], prev: ReviewView): ReviewView {
  const live = new Set(prev.live);
  for (const run of runs) if (LIVE.includes(run.status)) live.add(run.id);
  return {
    receipt: {
      id: r.id,
      createdAt: r.createdAt,
      files: r.stats.files,
      insertions: r.stats.insertions,
      deletions: r.stats.deletions,
      risks: r.risks.length,
    },
    checks: runs
      .filter((x) => r.checkRunIds.includes(x.id))
      .map(({ id, checkId, status }) => ({ id, checkId, status })),
    live: [...live],
  };
}

/** The review after one of the thread's check runs changed. */
export function withCheckRun(run: CheckRun, prev: ReviewView): ReviewView {
  const { id, checkId, status } = run;
  const live = prev.live.filter((x) => x !== id);
  if (LIVE.includes(status)) live.push(id);
  const own = prev.checks.some((c) => c.id === id);
  const since = !LIVE.includes(status) && status !== "cancelled" && run.target === "attempt";
  const counts = prev.receipt !== null && (own || since);
  return {
    ...prev,
    checks: counts ? newest(prev.checks, { id, checkId, status }) : prev.checks,
    live,
  };
}
