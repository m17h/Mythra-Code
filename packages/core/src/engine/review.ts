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
  /** The latest Receipt's check runs, in its order. */
  checks: { id: string; status: CheckRun["status"] }[];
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
export function reviewReads(threadId: string): { sql: string; params: string[] }[] {
  const latest = "(SELECT json_extract(doc, '$.latestReceiptId') FROM threads WHERE id = ?)";
  return [
    { sql: `SELECT ${RECEIPT_COLUMNS} FROM receipts WHERE id = ${latest}`, params: [threadId] },
    {
      sql: `SELECT id, thread_id, status FROM check_runs WHERE thread_id = ?
              AND (status IN ${LIVE_SQL} OR id IN (SELECT value FROM json_each(
                (SELECT json_extract(doc, '$.checkRunIds') FROM receipts WHERE id = ${latest}))))`,
      params: [threadId, threadId],
    },
  ];
}

/** The same reads for every thread a subquery names (the Desk snapshot). */
export function reviewReadsFor(threadIdsSql: string): { sql: string }[] {
  const latest = `SELECT json_extract(doc, '$.latestReceiptId') FROM threads WHERE id IN (${threadIdsSql})`;
  return [
    { sql: `SELECT ${RECEIPT_COLUMNS} FROM receipts WHERE id IN (${latest})` },
    {
      sql: `SELECT id, thread_id, status FROM check_runs WHERE thread_id IN (${threadIdsSql})
              AND (status IN ${LIVE_SQL} OR id IN (SELECT j.value FROM receipts r,
                json_each(json_extract(r.doc, '$.checkRunIds')) j WHERE r.id IN (${latest})))`,
    },
  ];
}

/** Builds one thread's review from the rows `reviewReads`/`reviewReadsFor` returned. */
export function parseReview(threadId: string, receipts: Row[], runs: Row[]): ReviewView {
  const r = receipts.find((x) => x.thread_id === threadId);
  const mine = runs.filter((x) => x.thread_id === threadId);
  const status = new Map(mine.map((x) => [String(x.id), String(x.status) as CheckRun["status"]]));
  const ids: string[] = r?.check_ids ? (JSON.parse(String(r.check_ids)) as string[]) : [];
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
    checks: ids.flatMap((id) => {
      const s = status.get(id);
      return s ? [{ id, status: s }] : [];
    }),
    live: mine.filter((x) => LIVE.includes(String(x.status) as never)).map((x) => String(x.id)),
  };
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
    checks: r.checkRunIds.map((id) => ({
      id,
      status: runs.find((x) => x.id === id)?.status ?? "queued",
    })),
    live: [...live],
  };
}

/** The review after one of the thread's check runs changed. */
export function withCheckRun(run: CheckRun, prev: ReviewView): ReviewView {
  const live = prev.live.filter((id) => id !== run.id);
  if (LIVE.includes(run.status)) live.push(run.id);
  return {
    ...prev,
    checks: prev.checks.map((c) => (c.id === run.id ? { id: c.id, status: run.status } : c)),
    live,
  };
}
