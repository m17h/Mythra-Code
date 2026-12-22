// The rows of check runs, candidate and reproduction alike. Every write publishes the run on its
// thread's topic and on whatever else shows it (`also`), and a run's output ends with it.
import { insertRow, type Store } from "@mythra/core";
import type { CheckRun } from "@mythra/protocol";
import { parseAll, type Tx } from "./base.ts";
import type { Outputs } from "./outputs.ts";

type Topics = readonly string[];

/** Queued runs and their outputs. */
export function insertRuns(
  tx: Tx,
  outputs: Outputs,
  runs: readonly CheckRun[],
  at: string,
  also: Topics = [],
): void {
  for (const r of runs) {
    outputs.create(tx, { id: r.outputId, kind: "checkRun", sourceId: r.id, at, spill: true });
    const row = {
      id: r.id,
      check_id: r.checkId,
      check_version: r.checkVersion,
      thread_id: r.threadId,
      turn_id: r.turnId ?? null,
      status: r.status,
      output_id: r.outputId,
      doc: r,
    };
    tx.write(insertRow("check_runs", row));
    publish(tx, r, also);
  }
}

export function putRun(tx: Tx, run: CheckRun, also: Topics = []): void {
  tx.write({
    sql: `UPDATE check_runs SET status = ?, started_at = ?, ended_at = ?, doc = ? WHERE id = ?`,
    params: [run.status, run.startedAt ?? null, run.endedAt ?? null, JSON.stringify(run), run.id],
    expectChanges: 1,
  });
  publish(tx, run, also);
}

/** The run's final row; its output ends with it. */
export function endRun(tx: Tx, outputs: Outputs, run: CheckRun, also: Topics = []): void {
  outputs.end(tx, run.outputId);
  putRun(tx, run, [...also, ...outputs.routes(run.outputId)]);
  tx.afterCommit(() => outputs.forget(run.outputId));
}

function publish(tx: Tx, run: CheckRun, also: Topics): void {
  tx.change({ op: "upsert", ref: { type: "checkRun", id: run.id }, value: run }, [
    `thread:${run.threadId}`,
    ...also,
  ]);
}

/** The runs with these ids that still exist, in the ids' order. */
export async function loadRuns(store: Store, ids: readonly string[]): Promise<CheckRun[]> {
  if (ids.length === 0) return [];
  return parseAll<CheckRun>(
    await store.all(
      `SELECT r.doc FROM json_each(?) i JOIN check_runs r ON r.id = i.value ORDER BY i.key`,
      [JSON.stringify(ids)],
    ),
  );
}
