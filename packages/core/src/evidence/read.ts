// Results with their freshness (lifecycle.md §9.3): Receipts, check runs and verdicts, each held
// against the files, the check and the criterion as they are now. Every answer the engine gives
// about one is built here, because freshness is never stored.
import type {
  CheckDefinition,
  CheckRun,
  Criterion,
  CriterionEvaluation,
  Receipt,
} from "@mythra/protocol";
import { notFound } from "../engine/errors.ts";
import type { EnginePorts } from "../engine/ports.ts";
import { parseDocs, type Queries, readNamed } from "../engine/rows.ts";
import { freshness } from "../lifecycle/check-run.ts";
import type { Row } from "../store/messages.ts";
import type { Store } from "../store/store.ts";
import { type LiveFiles, type LiveTrees, UNKNOWN_FILES } from "./live-trees.ts";

/** Verdicts a topic keeps per attempt and criterion; `criteria.history` reads the rest. */
const VERDICTS_KEPT = 50;
const LIVE = "('queued', 'preparing', 'running', 'verifying')";
export const RESULT = "('passed', 'failed')";

/** A set of threads: SQL that selects their ids, given `:of`. */
export interface Threads {
  readonly ids: string;
  readonly of: string;
}
export const oneThread = (id: string): Threads => ({ ids: "SELECT :of", of: id });
export const theseThreads = (ids: readonly string[]): Threads => ({
  ids: "SELECT value FROM json_each(:of)",
  of: JSON.stringify(ids),
});
/** A task's attempts. One that bulk cleanup removed is gone. */
export const threadsOfTask = (id: string): Threads => ({
  ids: "SELECT id FROM threads WHERE task_id = :of AND json_extract(doc, '$.removedAt') IS NULL",
  of: id,
});
/** By their own ids or their tasks'. */
export const threadsNamed = (ids: readonly string[]): Threads => ({
  ids: `SELECT id FROM threads WHERE id IN (SELECT value FROM json_each(:of))
    OR task_id IN (SELECT value FROM json_each(:of))`,
  of: JSON.stringify(ids),
});

/** Where a thread's files are. A removed worktree's are what its newest Receipt describes. */
const filesSql = (t: Threads) => `
  SELECT t.id AS thread_id, t.checkout_id, c.path, json_extract(c.doc, '$.removedAt') AS removed_at,
    CASE WHEN json_extract(c.doc, '$.removedAt') IS NOT NULL THEN
      (SELECT json_extract(doc, '$.tree') FROM receipts WHERE thread_id = t.id
        ORDER BY created_at DESC, id DESC LIMIT 1) END AS last_tree
  FROM threads t LEFT JOIN checkouts c ON c.id = t.checkout_id AND c.kind != 'conversationOnly'
  WHERE t.id IN (${t.ids})`;

const latestReceipts = (t: Threads) => `
  SELECT id FROM (SELECT id, row_number() OVER
      (PARTITION BY thread_id ORDER BY created_at DESC, id DESC) AS n
    FROM receipts WHERE thread_id IN (${t.ids})) WHERE n = 1`;

/** Check runs with what their check is now. */
export const RUNS = `SELECT r.doc, d.version AS check_version, d.state AS check_state
  FROM check_runs r JOIN check_definitions d ON d.id = r.check_id`;

/** Verdicts with what their criterion, and the check behind them, are now. */
export const VERDICTS = `SELECT e.doc, c.version AS criterion_version,
    r.check_version AS ran_version, d.version AS check_version, d.state AS check_state
  FROM criterion_evaluations e JOIN criteria c ON c.id = e.criterion_id
  LEFT JOIN check_runs r ON r.id = e.evidence_id
  LEFT JOIN check_definitions d ON d.id = r.check_id`;

/**
 * The newest run of each check on each thread, its runs on the base (M4.4) apart; with `where`, the
 * newest that matches.
 */
const newestRuns = (t: Threads, where = "1") => `
  SELECT id FROM (SELECT id, row_number() OVER
      (PARTITION BY thread_id, check_id, json_extract(doc, '$.target')
       ORDER BY coalesce(started_at, '') DESC, id DESC) AS n
    FROM check_runs WHERE thread_id IN (${t.ids}) AND ${where}) WHERE n = 1`;

/** The runs their latest Receipts name. One on the base may be another attempt's (M4.4). */
const namedRuns = (t: Threads) =>
  ["checkRunIds", "reproRunIds"]
    .map(
      (list) => `SELECT j.value FROM receipts x, json_each(x.doc, '$.${list}') j
            WHERE x.id IN (${latestReceipts(t)})`,
    )
    .join(" UNION ALL ");

/** What the `thread` and `task` topics show of these threads' evidence, newest last. */
export const evidenceQueries = (t: Threads) =>
  ({
    files: { sql: filesSql(t), params: { of: t.of } },
    receipts: {
      sql: `SELECT doc FROM receipts WHERE id IN (${latestReceipts(t)}) ORDER BY created_at, id`,
      params: { of: t.of },
    },
    // Running ones, the newest of each check, its newest result, and those the Receipts name.
    checkRuns: {
      sql: `${RUNS} WHERE r.id IN (${namedRuns(t)}) OR (r.thread_id IN (${t.ids}) AND
          (r.status IN ${LIVE} OR r.id IN (${newestRuns(t)})
            OR r.id IN (${newestRuns(t, `status IN ${RESULT}`)})))
        ORDER BY coalesce(r.started_at, ''), r.id`,
      params: { of: t.of },
    },
    // The tasks' own, in the order they were pinned.
    criteria: {
      sql: `SELECT doc FROM criteria WHERE removed = 0
          AND task_id IN (SELECT task_id FROM threads WHERE id IN (${t.ids})) ORDER BY rowid`,
      params: { of: t.of },
    },
    evaluations: {
      sql: `${VERDICTS} WHERE e.id IN (SELECT id FROM (SELECT v.id, row_number() OVER
            (PARTITION BY v.thread_id, v.criterion_id ORDER BY v.at DESC, v.id DESC) AS n
          FROM criterion_evaluations v JOIN criteria k ON k.id = v.criterion_id AND k.removed = 0
          WHERE v.thread_id IN (${t.ids})) WHERE n <= ${VERDICTS_KEPT})
        ORDER BY e.at, e.id`,
      params: { of: t.of },
    },
  }) satisfies Queries<string>;

export interface Evidence {
  criteria: Criterion[];
  receipts: Receipt[];
  checkRuns: CheckRun[];
  evaluations: CriterionEvaluation[];
}

/** The rows of `evidenceQueries` as the client gets them, by what `trees` knows of the files. */
export function toEvidence(
  rows: {
    files: Row[];
    receipts: Row[];
    checkRuns: Row[];
    criteria?: Row[];
    evaluations?: Row[];
  },
  trees: Pick<LiveTrees, "known">,
): Evidence {
  const files = new Map(rows.files.map((r) => [String(r.thread_id), knownFiles(r, trees)]));
  const on = (threadId: string) => files.get(threadId) ?? UNKNOWN_FILES;
  const docs = <T extends { threadId: string }>(
    list: Row[],
    read: (row: Row, doc: T, f: LiveFiles) => T,
  ) =>
    list.map((row) => {
      const doc = JSON.parse(String(row.doc)) as T;
      return read(row, doc, on(doc.threadId));
    });
  return {
    criteria: parseDocs<Criterion>(rows.criteria ?? []),
    receipts: docs<Receipt>(rows.receipts, (_, doc, f) => freshReceipt(doc, f)),
    checkRuns: docs<CheckRun>(rows.checkRuns, freshRun),
    evaluations: docs<CriterionEvaluation>(rows.evaluations ?? [], freshVerdict),
  };
}

export async function readEvidence(store: Store, trees: LiveTrees, t: Threads): Promise<Evidence> {
  return toEvidence((await readNamed(store, evidenceQueries(t))).rows, trees);
}

/** What's known of several threads' files without reading them. */
export async function knownFilesOf(core: Pick<FilesHost, "store" | "trees">, ids: string[]) {
  const t = theseThreads(ids);
  const rows = await core.store.all(filesSql(t), { of: t.of });
  return new Map(rows.map((r) => [String(r.thread_id), knownFiles(r, core.trees)]));
}

/** A thread's files, from its `filesSql` row and what's known without reading them. */
function knownFiles(row: Row, trees: Pick<LiveTrees, "known">): LiveFiles {
  if (row.removed_at !== null) return heldLast(row);
  return row.path ? trees.known(String(row.path)) : UNKNOWN_FILES;
}

const heldLast = (row: Row): LiveFiles => ({
  tree: row.last_tree === null ? null : String(row.last_tree),
  behind: false,
});

/** What reading a thread's files needs of the engine. */
export interface FilesHost {
  readonly store: Store;
  readonly trees: LiveTrees;
  readonly ports: Pick<EnginePorts, "git">;
  log(message: string, err?: unknown): void;
}

/**
 * The thread's files as they are now, read again for this answer (a command that names a tree, a
 * query). Never in the global lane: it waits for Git.
 */
export async function readFiles(core: FilesHost, threadId: string): Promise<LiveFiles> {
  const t = oneThread(threadId);
  const row = await core.store.get(filesSql(t), { of: t.of });
  if (!row) throw notFound("thread", threadId);
  if (row.removed_at !== null) return heldLast(row);
  if (!row.path) return UNKNOWN_FILES;
  try {
    return { tree: await core.trees.read(String(row.path)), behind: false };
  } catch (err) {
    core.log(`the files of ${threadId} couldn't be read`, err);
    return UNKNOWN_FILES;
  }
}

/** An out-of-date tree still says that another tree's result is stale; it can't confirm its own. */
const liveFor = (f: LiveFiles, tree: string) => (f.behind && f.tree === tree ? null : f.tree);

/** A Receipt depends on its tree alone. */
export function freshReceipt(r: Receipt, f: LiveFiles): Receipt {
  return { ...r, freshness: freshness({ liveTree: liveFor(f, r.tree), resultTree: r.tree }) };
}

/** Only a result has freshness: a run that errored or was cancelled says nothing about a tree. */
const isResult = (run: CheckRun) => run.status === "passed" || run.status === "failed";

export function freshRun(row: Row, run: CheckRun, f: LiveFiles): CheckRun {
  if (!isResult(run)) return run;
  const check = { ranVersion: run.checkVersion, ...checkNow(row) };
  // A run on the base (M4.4) is about those files, whatever the attempt did since.
  const liveTree = run.target === "base" ? run.tree : liveFor(f, run.tree);
  return { ...run, freshness: freshness({ liveTree, resultTree: run.tree, check }) };
}

export function freshVerdict(
  row: Row,
  e: Omit<CriterionEvaluation, "freshness">,
  f: LiveFiles,
): CriterionEvaluation {
  // A run that `checks.remove` deleted left no version: its verdict is stale, as its check is gone.
  const check = { ranVersion: Number(row.ran_version ?? 0), ...checkNow(row) };
  return {
    ...e,
    freshness: freshness({
      liveTree: liveFor(f, e.tree),
      resultTree: e.tree,
      criterion: { judgedVersion: e.criterionVersion, version: Number(row.criterion_version) },
      ...(e.evidence.kind === "checkRun" ? { check } : {}),
    }),
  };
}

function checkNow(row: Row): Pick<CheckDefinition, "version" | "state"> {
  if (row.check_version === null) return { version: 0, state: "disabled" };
  return {
    version: Number(row.check_version),
    state: String(row.check_state) as CheckDefinition["state"],
  };
}

/** One thread's results as a query answers with them: from one read of its files now. */
export async function withFreshness(
  core: FilesHost,
  threadId: string,
  r: { receipts?: readonly Receipt[]; checkRuns?: readonly CheckRun[] },
): Promise<{ receipts: Receipt[]; checkRuns: CheckRun[] }> {
  const { receipts = [], checkRuns = [] } = r;
  if (receipts.length === 0 && !checkRuns.some(isResult)) {
    return { receipts: [], checkRuns: [...checkRuns] };
  }
  const files = await readFiles(core, threadId);
  const checks = await core.store.all(
    `SELECT id, version AS check_version, state AS check_state FROM check_definitions
       WHERE id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(checkRuns.map((x) => x.checkId))],
  );
  const byId = new Map(checks.map((row) => [String(row.id), row]));
  const gone: Row = { check_version: null };
  return {
    receipts: receipts.map((x) => freshReceipt(x, files)),
    checkRuns: checkRuns.map((x) => freshRun(byId.get(x.checkId) ?? gone, x, files)),
  };
}
