// The basic Receipt (lifecycle.md §2.1 step 6): when an accepted turn ends in a Git checkout, what
// it changed (the turn's start and end snapshots, diffed), the check runs queued after it (step 7),
// and the checks whose pinned inputs it edited. Diff-based risk flags beyond that, the agent's
// report and freshness belong to M2.11 and M4.
import { engine } from "@mythra/core";
import type {
  CheckDefinition,
  CheckRun,
  Receipt,
  RiskFlag,
  Task,
  Thread,
  Turn,
  TurnStatus,
} from "@mythra/protocol";
import { type Attached, notFound, parseAll, type Tx } from "./base.ts";

type Outcome = Receipt["outcome"];
const OUTCOMES: readonly TurnStatus[] = ["completed", "interrupted", "failed"];

export class Receipts {
  readonly #a: Attached;

  constructor(a: Attached) {
    this.#a = a;
  }

  /** The receipt for a turn that just ended, or null when there's nothing to diff. */
  async build(e: engine.TurnEndedEvent): Promise<Receipt | null> {
    if (!e.accepted || !e.gitCheckout || !OUTCOMES.includes(e.status)) return null;
    if (!e.startSnapshotId || !e.endSnapshotId) return null;
    const store = this.#a.store;
    const [turn] = parseAll<Turn>(
      await store.all("SELECT doc FROM turns WHERE id = ?", [e.turnId]),
    );
    const [thread] = parseAll<Thread>(
      await store.all("SELECT doc FROM threads WHERE id = ?", [e.threadId]),
    );
    if (!turn || !thread) return null;
    const host = this.#a.host;
    const diff = await engine.diffSummary(store, host.ports.git, e.threadId, {
      kind: "turn",
      turnId: e.turnId,
    });
    const defs = parseAll<CheckDefinition>(
      await store.all("SELECT doc FROM check_definitions WHERE project_id = ?", [thread.projectId]),
    );
    const started = Date.parse(turn.startedAt ?? turn.createdAt);
    const ended = Date.parse(turn.endedAt ?? new Date(host.ports.clock.now()).toISOString());
    return {
      id: host.ports.ids.next("ReceiptId"),
      threadId: thread.id,
      taskId: thread.taskId,
      turnId: turn.id,
      outcome: e.status as Outcome,
      snapshotId: e.endSnapshotId,
      tree: diff.to.tree,
      baseSnapshotId: (await this.#base(thread)) ?? e.startSnapshotId,
      stats: diff.stats,
      files: diff.files,
      checkRunIds: [],
      risks: checkInputRisks(
        defs,
        diff.files.map((f) => f.path),
      ),
      agentReport: null,
      ...(turn.usage ? { usage: turn.usage } : {}),
      durationMs: Math.max(0, ended - started),
      provider: turn.binding.provider,
      model: turn.binding.model,
      createdAt: new Date(host.ports.clock.now()).toISOString(),
    };
  }

  insert(tx: Tx, r: Receipt): void {
    tx.write({
      sql: `INSERT INTO receipts (id, thread_id, task_id, turn_id, outcome, created_at, doc)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [r.id, r.threadId, r.taskId, r.turnId, r.outcome, r.createdAt, JSON.stringify(r)],
      expectChanges: 1,
    });
    tx.change({ op: "upsert", ref: { type: "receipt", id: r.id }, value: r }, [
      `thread:${r.threadId}`,
      `task:${r.taskId}`,
    ]);
  }

  async get(receiptId: string): Promise<{ receipt: Receipt; checkRuns: CheckRun[] }> {
    const store = this.#a.store;
    const [receipt] = parseAll<Receipt>(
      await store.all("SELECT doc FROM receipts WHERE id = ?", [receiptId]),
    );
    if (!receipt) throw notFound("receipt", receiptId);
    const ids = receipt.checkRunIds;
    const checkRuns = ids.length
      ? parseAll<CheckRun>(
          await store.all(
            `SELECT doc FROM check_runs WHERE id IN (${ids.map(() => "?").join(", ")})`,
            ids,
          ),
        )
      : [];
    const order = new Map(ids.map((id, i) => [id, i]));
    checkRuns.sort((x, y) => (order.get(x.id) ?? 0) - (order.get(y.id) ?? 0));
    return { receipt, checkRuns };
  }

  async list(threadId: string, limit = 20): Promise<{ receipts: Receipt[] }> {
    return {
      receipts: parseAll<Receipt>(
        await this.#a.store.all(
          "SELECT doc FROM receipts WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
          [threadId, limit],
        ),
      ),
    };
  }

  /** Where the task's work started: its base snapshot, else the thread's first turn start. */
  async #base(thread: Thread): Promise<Receipt["baseSnapshotId"] | null> {
    const store = this.#a.store;
    const [task] = parseAll<Task>(
      await store.all("SELECT doc FROM tasks WHERE id = ?", [thread.taskId]),
    );
    if (task?.baseSnapshotId) return task.baseSnapshotId;
    const [first] = parseAll<Turn>(
      await store.all(
        `SELECT doc FROM turns WHERE thread_id = ?
           AND json_extract(doc, '$.startSnapshotId') IS NOT NULL ORDER BY seq LIMIT 1`,
        [thread.id],
      ),
    );
    return first?.startSnapshotId ?? null;
  }
}

/** An approved check's pinned input (package.json, a Makefile) that the turn edited. */
export function checkInputRisks(defs: readonly CheckDefinition[], paths: string[]): RiskFlag[] {
  const changed = new Set(paths.map((p) => p.replaceAll("\\", "/")));
  const hit = new Set<string>();
  for (const d of defs) {
    if (d.state === "disabled") continue;
    for (const input of d.inputs ?? []) {
      const rel = input.replaceAll("\\", "/").replace(/^\.\//, "");
      if (changed.has(rel)) hit.add(rel);
    }
  }
  if (hit.size === 0) return [];
  return [{ kind: "checkInputChanged", paths: [...hit].sort() }];
}
