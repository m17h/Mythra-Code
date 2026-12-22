// What a thread's step knows about its review: the latest Receipt (a summary, not the file list)
// and the state of its check runs. The Desk's failed-checks, ready-to-review and checking entries
// and the thread's `checking` activity are derived from it, in every step, like the rest.
import type { CheckRun, Receipt, ReceiptId, TurnId } from "@mythra/protocol";
import type { Row } from "../store/messages.ts";

export interface ReceiptSummary {
  id: ReceiptId;
  /** The run it's of. */
  turnId: TurnId;
  createdAt: string;
  files: number;
  insertions: number;
  deletions: number;
  risks: number;
}

export interface ReviewView {
  receipt: ReceiptSummary | null;
  /**
   * One run per check on this attempt, never one on the base: the latest Receipt's own, in its
   * order, or the newest that ended since. A check run again counts by its new result, and one
   * pinned after the Receipt counts too.
   */
  checks: { id: string; checkId: string; status: CheckRun["status"] }[];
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
const FAILED_CHECK: ReadonlySet<CheckRun["status"]> = new Set(["failed", "errored", "timedOut"]);

export function isLiveCheck(status: CheckRun["status"]): boolean {
  return LIVE.includes(status);
}

export function failedChecks(checks: ReviewView["checks"]): number {
  return checks.filter((c) => FAILED_CHECK.has(c.status)).length;
}

/** A review in a few words: its failed checks, else what the Receipt says changed. */
export function reviewDetail(r: ReceiptSummary, checks: ReviewView["checks"]): string {
  const { files, insertions, deletions, risks } = r;
  const failed = failedChecks(checks);
  const of = checks.length;
  if (failed > 0) return of === 1 ? "The check failed" : `${failed} of ${of} checks failed`;
  const changes =
    files === 0
      ? "No file changes"
      : `${files} ${files === 1 ? "file" : "files"} changed, +${insertions} -${deletions}`;
  return changes + (risks === 0 ? "" : ` · ${risks} ${risks === 1 ? "risk flag" : "risk flags"}`);
}

/** The latest receipt's summary columns, from the thread's `latestReceiptId`. */
const RECEIPT_COLUMNS = `id, thread_id, turn_id, created_at,
  json_extract(doc, '$.stats.files') AS files,
  json_extract(doc, '$.stats.insertions') AS insertions,
  json_extract(doc, '$.stats.deletions') AS deletions,
  json_array_length(doc, '$.risks') AS risks,
  json_extract(doc, '$.checkRunIds') AS check_ids,
  json_extract(doc, '$.reproRunIds') AS repro_ids`;

const RUN_COLUMNS = `id, thread_id, check_id, status, json_extract(doc, '$.kind') AS kind,
  json_extract(doc, '$.target') AS target`;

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
      sql: `SELECT ${RUN_COLUMNS} FROM check_runs WHERE id IN (
                SELECT id FROM check_runs WHERE thread_id IN (${threadIdsSql}) AND status IN ${LIVE_SQL}
                UNION SELECT j.value FROM (${latest}) r, json_each(r.doc, '$.checkRunIds') j
                UNION SELECT j.value FROM (${latest}) r, json_each(r.doc, '$.reproRunIds') j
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
  const idsIn = (v: unknown) => (v ? (JSON.parse(String(v)) as string[]) : []);
  const ids = [...idsIn(r?.check_ids), ...idsIn(r?.repro_ids)];
  const mine = runs
    .filter((x) => x.thread_id === threadId)
    .map((x) => ({
      id: String(x.id),
      checkId: String(x.check_id),
      status: String(x.status) as CheckRun["status"],
      copy: x.kind === "reproduction",
      base: x.target === "base",
    }));
  const live = mine.filter((x) => LIVE.includes(x.status));
  const judging = mine.filter((x) => !x.base);
  const own = ids.flatMap((id) => judging.find((x) => x.id === id) ?? []);
  // In the order they ended, the Receipt's own included: the last one counts.
  const ended = judging.filter((x) => !live.includes(x));
  return {
    receipt: r
      ? {
          id: String(r.id) as ReceiptId,
          turnId: String(r.turn_id) as TurnId,
          createdAt: String(r.created_at),
          files: Number(r.files ?? 0),
          insertions: Number(r.insertions ?? 0),
          deletions: Number(r.deletions ?? 0),
          risks: Number(r.risks ?? 0),
        }
      : null,
    checks: ended.reduce(newest, own).map(({ id, checkId, status }) => ({ id, checkId, status })),
    live: live.filter((x) => !x.copy).map((x) => x.id),
    copies: live.filter((x) => x.copy).map((x) => x.id),
  };
}

/** `run` in the place of its check's older one. One still going stays: its result is to come. */
function newest<T extends ReviewView["checks"][number]>(checks: readonly T[], run: T): T[] {
  const at = checks.findIndex((c) => c.checkId === run.checkId);
  const old = checks[at];
  if (!old) return [...checks, run];
  return old.id !== run.id && LIVE.includes(old.status) ? [...checks] : checks.with(at, run);
}

/**
 * The review after a Receipt was written. `runs` are the ones it names, new or used again; a base
 * run among them may be another attempt's.
 */
export function withReceipt(r: Receipt, runs: readonly CheckRun[], prev: ReviewView): ReviewView {
  const mine = runs.filter((x) => x.threadId === r.threadId);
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
      turnId: r.turnId,
      createdAt: r.createdAt,
      files: r.stats.files,
      insertions: r.stats.insertions,
      deletions: r.stats.deletions,
      risks: r.risks.length,
    },
    checks: [...r.checkRunIds, ...(r.reproRunIds ?? [])].flatMap((id) => {
      const run = mine.find((x) => x.id === id && x.target !== "base");
      return run ? [{ id: run.id, checkId: run.checkId, status: run.status }] : [];
    }),
    live: add(prev.live, false),
    copies: add(prev.copies, true),
  };
}

/** The review after one of the thread's check runs changed. */
export function withCheckRun(run: CheckRun, prev: ReviewView): ReviewView {
  const { id, checkId, status } = run;
  const key = run.kind === "reproduction" ? "copies" : "live";
  const going = prev[key].filter((x) => x !== id);
  if (LIVE.includes(status)) going.push(id);
  const own = prev.checks.some((c) => c.id === id);
  const since = !LIVE.includes(status) && status !== "cancelled" && run.target === "attempt";
  const counts = prev.receipt !== null && (own || since);
  return {
    ...prev,
    checks: counts ? newest(prev.checks, { id, checkId, status }) : prev.checks,
    [key]: going,
  };
}
