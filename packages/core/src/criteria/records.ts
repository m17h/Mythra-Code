// Done criteria in the store (lifecycle.md §9.4): the text of every version, and every verdict. A
// verdict's row is written once and never holds its freshness, which only its publication has.
import type {
  Criterion,
  CriterionEvaluation,
  CriterionEvidence,
  CriterionVersion,
} from "@mythra/protocol";
import { clean } from "../engine/support.ts";
import { putAggregate, type Tx } from "../engine/tx.ts";
import { insertRow, updateRows } from "../store/sql.ts";

/** Writes a criterion at its next revision; a new version joins its history. */
export function putCriterion(tx: Tx, c: Criterion, prev: Criterion | null, at: string): Criterion {
  const next = putAggregate(tx, "criterion", clean(c), prev?.rev ?? null);
  if (next.version !== prev?.version) {
    const { version, text, checkId } = next;
    const doc: CriterionVersion = { version, text, ...(checkId ? { checkId } : {}), at };
    tx.write(insertRow("criterion_versions", { criterion_id: next.id, version, doc }));
  }
  return next;
}

export function addVerdict(tx: Tx, taskId: string, v: CriterionEvaluation): void {
  tx.write(
    insertRow("criterion_evaluations", {
      id: v.id,
      criterion_id: v.criterionId,
      criterion_version: v.criterionVersion,
      thread_id: v.threadId,
      evidence_id: evidenceId(v.evidence),
      at: v.at,
      doc: stored(v),
    }),
  );
  publish(tx, taskId, v);
}

/** V7: only history from now on. Nothing else about a verdict ever changes (I-K7). */
export function markRevoked(tx: Tx, taskId: string, v: CriterionEvaluation, at: string): void {
  const revoked = { ...v, revokedAt: at };
  tx.write(updateRows("criterion_evaluations", { doc: stored(revoked) }, { id: v.id }, 1));
  publish(tx, taskId, revoked);
}

function publish(tx: Tx, taskId: string, v: CriterionEvaluation): void {
  tx.change({ op: "upsert", ref: { type: "criterionEvaluation", id: v.id }, value: v }, [
    `task:${taskId}`,
  ]);
}

function stored({ freshness: _, ...doc }: CriterionEvaluation) {
  return doc;
}

/** The run or report a verdict came from; a sign-off and an override are their own evidence. */
function evidenceId(e: CriterionEvidence): string | null {
  if (e.kind === "checkRun") return e.checkRunId;
  return e.kind === "agentReport" ? e.itemId : null;
}
