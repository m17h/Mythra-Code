// What the evidence says by itself (lifecycle.md §9.4, V4 and V8): the newest result of a
// criterion's check on an attempt is its verdict, and a criterion the agent's report names is
// claimed. This compares and writes what's missing, so it can run after any change and at engine
// start, and a crash between a run's end and its verdict loses nothing.
import type { CheckRun, Criterion, CriterionEvaluation, ItemId, ThreadId } from "@mythra/protocol";
import type { IdPort } from "../engine/ports.ts";
import type { Tx } from "../engine/tx.ts";
import { type LiveTrees, UNKNOWN_FILES } from "../evidence/live-trees.ts";
import { freshVerdict, knownFilesOf, RESULT, type Threads } from "../evidence/read.ts";
import { claimsCriterion, verdictOfRun } from "../lifecycle/criterion.ts";
import type { Row } from "../store/messages.ts";
import type { Store } from "../store/store.ts";
import { addVerdict } from "./records.ts";

export interface SettleHost {
  readonly store: Store;
  readonly trees: LiveTrees;
  readonly ports: { readonly ids: IdPort };
}

/** A verdict the evidence gives, with the row that says what its check and criterion are now. */
interface Found {
  row: Row;
  criterion: Criterion;
  verdict: Omit<CriterionEvaluation, "id" | "criterionId" | "criterionVersion" | "freshness">;
}

/** Writes the missing verdicts of these threads (null: of all). On the global lane only. */
export async function settleVerdicts(core: SettleHost, tx: Tx, of: Threads | null): Promise<void> {
  const params = of ? { of: of.of } : {};
  const { results } = await core.store.read([
    { sql: newestResults(of), params },
    { sql: newestReports(of), params },
  ]);
  const found = [...(results[0] ?? []).map(fromRun), ...(results[1] ?? []).map(fromReport)].filter(
    (x) => x !== null,
  );
  if (found.length === 0) return;
  const files = await knownFilesOf(core, [...new Set(found.map((x) => x.verdict.threadId))]);
  for (const { row, criterion, verdict } of found) {
    const v = {
      id: core.ports.ids.next("EvaluationId"),
      criterionId: criterion.id,
      criterionVersion: criterion.version,
      ...verdict,
    };
    const live = files.get(v.threadId) ?? UNKNOWN_FILES;
    addVerdict(tx, criterion.taskId, freshVerdict(row, v, live));
  }
}

const inScope = (t: Threads | null) => (t ? `t.id IN (${t.ids})` : "1");
const unwritten = (evidence: string) => `NOT EXISTS (SELECT 1 FROM criterion_evaluations e
  WHERE e.criterion_id = c.id AND e.criterion_version = c.version AND e.evidence_id = ${evidence})`;

/** V4: the newest result of a criterion's check on each attempt, at the check's version. */
const newestResults = (of: Threads | null) => `
  SELECT c.doc AS criterion, c.version AS criterion_version, r.doc AS run,
    r.check_version AS ran_version, d.version AS check_version, d.state AS check_state
  FROM criteria c JOIN threads t ON t.task_id = c.task_id
  JOIN check_definitions d ON d.id = json_extract(c.doc, '$.checkId')
  JOIN check_runs r ON r.id = (SELECT x.id FROM check_runs x
    WHERE x.thread_id = t.id AND x.check_id = d.id AND x.check_version = d.version
      AND x.status IN ${RESULT} AND json_extract(x.doc, '$.target') = 'attempt'
    ORDER BY x.ended_at DESC, x.id DESC LIMIT 1)
  WHERE c.removed = 0 AND ${inScope(of)} AND ${unwritten("r.id")}
  ORDER BY r.ended_at, c.rowid`;

function fromRun(row: Row): Found | null {
  const criterion = JSON.parse(String(row.criterion)) as Criterion;
  const run = JSON.parse(String(row.run)) as CheckRun;
  const status = verdictOfRun(
    { ...criterion, checkId: criterion.checkId ?? null },
    { version: Number(row.check_version) },
    run,
  );
  if (!status) return null;
  const { threadId, tree } = run;
  const evidence = { kind: "checkRun", checkRunId: run.id } as const;
  const at = run.endedAt ?? run.startedAt ?? "";
  return { row, criterion, verdict: { threadId, tree, status, evidence, at } };
}

/** V8: the report behind each attempt's newest Receipt. */
const newestReports = (of: Threads | null) => `
  SELECT c.doc AS criterion, c.version AS criterion_version, x.thread_id, x.created_at AS at,
    json_extract(x.doc, '$.tree') AS tree, i.id AS item_id,
    json_extract(x.doc, '$.agentReport.verified') AS verified
  FROM criteria c JOIN threads t ON t.task_id = c.task_id
  JOIN receipts x ON x.id = (SELECT id FROM receipts WHERE thread_id = t.id
    ORDER BY created_at DESC, id DESC LIMIT 1)
  JOIN items i ON i.id = (SELECT id FROM items WHERE turn_id = x.turn_id AND type = 'report'
    ORDER BY seq DESC LIMIT 1)
  WHERE c.removed = 0 AND ${inScope(of)} AND ${unwritten("i.id")}
  ORDER BY x.created_at, c.rowid`;

function fromReport(row: Row): Found | null {
  const criterion = JSON.parse(String(row.criterion)) as Criterion;
  const verified = JSON.parse(String(row.verified ?? "[]")) as string[];
  if (!claimsCriterion(criterion.text, verified)) return null;
  return {
    row,
    criterion,
    verdict: {
      threadId: String(row.thread_id) as ThreadId,
      tree: String(row.tree),
      status: "claimed",
      evidence: { kind: "agentReport", itemId: String(row.item_id) as ItemId },
      at: String(row.at),
    },
  };
}
