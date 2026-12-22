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
  /** The latest Receipt's check runs on this attempt, in its order; never a run on the base. */
  checks: { id: string; status: CheckRun["status"] }[];
  /** This thread's check runs that haven't ended and work in its checkout. */
  live: string[];
  /** Its reproduction checks that haven't ended. They run on copies, so nothing waits for them. */
  copies: string[];
}

export const EMPTY_REVIEW: ReviewView = { receipt: null, checks: [], live: [], copies: [] };

/** Checks of either kind are still going on (activity `checking`). */
export function isChecking(r: ReviewView | null | undefined): boolean {
  return r ? r.live.length + r.copies.length > 0 : false;
}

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
  json_extract(doc, '$.checkRunIds') AS check_ids,
  json_extract(doc, '$.reproRunIds') AS repro_ids`;

const RUN_COLUMNS = `id, thread_id, status, json_extract(doc, '$.kind') AS kind,
  json_extract(doc, '$.target') AS target`;

/** Reads for one thread (a step's view). */
export function reviewReads(threadId: string): { sql: string; params: string[] }[] {
  const latest = "(SELECT json_extract(doc, '$.latestReceiptId') FROM threads WHERE id = ?)";
  return [
    { sql: `SELECT ${RECEIPT_COLUMNS} FROM receipts WHERE id = ${latest}`, params: [threadId] },
    {
      sql: `SELECT ${RUN_COLUMNS} FROM check_runs WHERE thread_id = ?
              AND (status IN ${LIVE_SQL} OR id IN (SELECT j.value FROM receipts r,
                json_each(r.doc, '$.checkRunIds') j WHERE r.id = ${latest}
                UNION ALL SELECT j.value FROM receipts r,
                json_each(r.doc, '$.reproRunIds') j WHERE r.id = ${latest}))`,
      params: [threadId, threadId, threadId],
    },
  ];
}

/** The same reads for every thread a subquery names (the Desk snapshot). */
export function reviewReadsFor(threadIdsSql: string): { sql: string }[] {
  const latest = `SELECT json_extract(doc, '$.latestReceiptId') FROM threads WHERE id IN (${threadIdsSql})`;
  return [
    { sql: `SELECT ${RECEIPT_COLUMNS} FROM receipts WHERE id IN (${latest})` },
    {
      sql: `SELECT ${RUN_COLUMNS} FROM check_runs WHERE thread_id IN (${threadIdsSql})
              AND (status IN ${LIVE_SQL} OR id IN (SELECT j.value FROM receipts r,
                json_each(r.doc, '$.checkRunIds') j WHERE r.id IN (${latest})
                UNION ALL SELECT j.value FROM receipts r,
                json_each(r.doc, '$.reproRunIds') j WHERE r.id IN (${latest})))`,
    },
  ];
}

/** Builds one thread's review from the rows `reviewReads`/`reviewReadsFor` returned. */
export function parseReview(threadId: string, receipts: Row[], runs: Row[]): ReviewView {
  const r = receipts.find((x) => x.thread_id === threadId);
  const mine = runs.filter((x) => x.thread_id === threadId);
  const status = new Map(
    mine
      .filter((x) => x.target !== "base")
      .map((x) => [String(x.id), String(x.status) as CheckRun["status"]]),
  );
  const idsIn = (v: unknown) => (v ? (JSON.parse(String(v)) as string[]) : []);
  const ids = [...idsIn(r?.check_ids), ...idsIn(r?.repro_ids)];
  const live = mine.filter((x) => LIVE.includes(String(x.status) as never));
  const isCopy = (x: Row) => x.kind === "reproduction";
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
    live: live.filter((x) => !isCopy(x)).map((x) => String(x.id)),
    copies: live.filter(isCopy).map((x) => String(x.id)),
  };
}

/**
 * The review after a Receipt was written. `runs` are the ones it names, new or used again; a base
 * run among them may be another attempt's.
 */
export function withReceipt(r: Receipt, runs: readonly CheckRun[], prev: ReviewView): ReviewView {
  const mine = runs.filter((x) => x.threadId === r.threadId);
  const status = new Map(
    mine.filter((x) => x.target !== "base").map((x) => [x.id as string, x.status]),
  );
  const started = mine.filter((x) => LIVE.includes(x.status));
  const add = (ids: string[], copies: boolean) => [
    ...new Set([
      ...ids,
      ...started.filter((x) => (x.kind === "reproduction") === copies).map((x) => x.id),
    ]),
  ];
  return {
    receipt: {
      id: r.id,
      createdAt: r.createdAt,
      files: r.stats.files,
      insertions: r.stats.insertions,
      deletions: r.stats.deletions,
      risks: r.risks.length,
    },
    checks: [
      ...r.checkRunIds.map((id) => ({ id, status: status.get(id) ?? "queued" })),
      ...(r.reproRunIds ?? []).flatMap((id) => {
        const s = status.get(id);
        return s ? [{ id, status: s }] : [];
      }),
    ],
    live: add(prev.live, false),
    copies: add(prev.copies, true),
  };
}

/** The review after one of the thread's check runs changed. */
export function withCheckRun(run: CheckRun, prev: ReviewView): ReviewView {
  const key = run.kind === "reproduction" ? "copies" : "live";
  const going = prev[key].filter((id) => id !== run.id);
  if (LIVE.includes(run.status)) going.push(run.id);
  return {
    ...prev,
    checks: prev.checks.map((c) => (c.id === run.id ? { id: c.id, status: run.status } : c)),
    [key]: going,
  };
}
