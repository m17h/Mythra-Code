// The basic Receipt (lifecycle.md §2.1 step 6, product.md §2.6): when an accepted turn ends in a
// Git checkout, what the task changed so far (its base snapshot to the turn's end snapshot), the
// check runs queued after it (step 7), the agent's report or else its last message, risk flags
// (risks.ts) and a commit message for Keep to start from. Stored without its freshness, which core
// computes (§9.3).
import { engine, insertRow } from "@mythra/core";
import type {
  AgentReport,
  CheckRun,
  Receipt,
  Task,
  Thread,
  Turn,
  TurnStatus,
} from "@mythra/protocol";
import { type Attached, notFound, parseAll, type Tx } from "./base.ts";
import type { CheckDefinitions } from "./check-defs.ts";
import { loadRuns } from "./check-rows.ts";
import { riskFlags } from "./risks.ts";

type Outcome = Receipt["outcome"];
const OUTCOMES: readonly TurnStatus[] = ["completed", "interrupted", "failed"];
const SUBJECT_MAX = 72;
/** As much of an agent's last message as a sub-agent's result carries to its parent. */
const MESSAGE_MAX = 16 * 1024;

export class Receipts {
  readonly #a: Attached;
  readonly #defs: CheckDefinitions;

  constructor(a: Attached, defs: CheckDefinitions) {
    this.#a = a;
    this.#defs = defs;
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
    const [task] = parseAll<Task>(
      await store.all("SELECT doc FROM tasks WHERE id = ?", [thread.taskId]),
    );
    const host = this.#a.host;
    const git = host.ports.git;
    const baseSnapshotId = (await this.#base(thread, task)) ?? e.startSnapshotId;
    const diff = await engine.diffSummary(store, git, e.threadId, {
      kind: "snapshots",
      from: baseSnapshotId,
      to: e.endSnapshotId,
    });
    const defs = await this.#defs.forTask(thread.projectId, thread.taskId);
    const checkoutPath = await this.#checkoutPath(thread);
    const [from, to] = [diff.from.tree, diff.to.tree];
    const risks = await riskFlags({
      files: diff.files,
      stats: diff.stats,
      defs,
      wholePatch: async (file) =>
        checkoutPath ? (await git.filePatch(checkoutPath, from, to, file, 100_000)).patch : "",
      patches: async (files) =>
        checkoutPath ? git.filePatches(checkoutPath, from, to, files) : new Map(),
    });
    const report = await this.#report(turn);
    const lastMessage = report ? null : await this.#lastMessage(turn);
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
      baseSnapshotId,
      stats: diff.stats,
      files: diff.files,
      checkRunIds: [],
      risks,
      ...(e.nestedRepos ? { nestedRepos: e.nestedRepos } : {}),
      agentReport: report,
      ...(lastMessage ? { lastMessage } : {}),
      ...(turn.usage ? { usage: turn.usage } : {}),
      durationMs: Math.max(0, ended - started),
      provider: turn.binding.provider,
      model: turn.binding.model,
      keepMessage: keepMessage(keepSubject(thread, task), report),
      createdAt: new Date(host.ports.clock.now()).toISOString(),
    };
  }

  /** Writes the receipt in the thread's step, so the thread's review state and Desk follow it. */
  insert(tx: Tx, r: Receipt, step?: engine.FeatureStep, runs: readonly CheckRun[] = []): void {
    tx.write(
      insertRow("receipts", {
        id: r.id,
        thread_id: r.threadId,
        task_id: r.taskId,
        turn_id: r.turnId,
        outcome: r.outcome,
        created_at: r.createdAt,
        doc: r,
      }),
    );
    tx.change({ op: "upsert", ref: { type: "receipt", id: r.id }, value: r }, [
      `thread:${r.threadId}`,
      `task:${r.taskId}`,
    ]);
    step?.receiptAdded(r, runs);
  }

  async get(receiptId: string): Promise<{ receipt: Receipt; checkRuns: CheckRun[] }> {
    const store = this.#a.store;
    const [receipt] = parseAll<Receipt>(
      await store.all("SELECT doc FROM receipts WHERE id = ?", [receiptId]),
    );
    if (!receipt) throw notFound("receipt", receiptId);
    const ids = [...receipt.checkRunIds, ...(receipt.reproRunIds ?? [])];
    return { receipt, checkRuns: await loadRuns(store, ids) };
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
  async #base(thread: Thread, task: Task | undefined): Promise<Receipt["baseSnapshotId"] | null> {
    if (task?.baseSnapshotId) return task.baseSnapshotId;
    const [first] = parseAll<Turn>(
      await this.#a.store.all(
        `SELECT doc FROM turns WHERE thread_id = ?
           AND json_extract(doc, '$.startSnapshotId') IS NOT NULL ORDER BY seq LIMIT 1`,
        [thread.id],
      ),
    );
    return first?.startSnapshotId ?? null;
  }

  async #checkoutPath(thread: Thread): Promise<string | null> {
    if (!thread.checkoutId) return null;
    const row = await this.#a.store.get<{ doc: string }>("SELECT doc FROM checkouts WHERE id = ?", [
      thread.checkoutId,
    ]);
    const path = row ? (JSON.parse(row.doc) as { path?: string }).path : undefined;
    return path || null;
  }

  /** The turn's last report item, if the agent filed one. */
  async #report(turn: Turn): Promise<AgentReport | null> {
    const row = await this.#a.store.get<{ doc: string }>(
      "SELECT doc FROM items WHERE turn_id = ? AND type = 'report' ORDER BY seq DESC LIMIT 1",
      [turn.id],
    );
    return row ? (JSON.parse(row.doc) as { report: AgentReport }).report : null;
  }

  /** The last thing the agent said in the turn, for a run without a report. */
  async #lastMessage(turn: Turn): Promise<Receipt["lastMessage"] | null> {
    const row = await this.#a.store.get<{ text: string }>(
      `SELECT trim(json_extract(doc, '$.text'), char(9, 10, 13, 32)) AS text FROM items
        WHERE turn_id = ? AND type = 'assistant' AND text <> '' ORDER BY seq DESC LIMIT 1`,
      [turn.id],
    );
    return row ? engine.cutBytes(row.text, MESSAGE_MAX) : null;
  }
}

/**
 * Keep's subject: the thread's own title (generated, or the user's), which names the request in a
 * few words; the request's first line only while the thread has no title of its own.
 */
export function keepSubject(
  thread: Pick<Thread, "title" | "titleSource">,
  task: Pick<Task, "title" | "request"> | undefined,
): string {
  const own = thread.titleSource === "generated" || thread.titleSource === "user";
  if (own && thread.title.trim()) return thread.title;
  const first = task?.request.text.split(/\r?\n/)[0]?.trim();
  return first || task?.title || thread.title;
}

/** Keep's draft: the subject above, the agent's summary as the body. */
export function keepMessage(title: string, report: AgentReport | null): string {
  const line = title.replace(/\s+/g, " ").trim() || "Changes made with Mythra Code";
  const subject = line.length > SUBJECT_MAX ? `${line.slice(0, SUBJECT_MAX - 1).trimEnd()}…` : line;
  const body = report?.summary.trim();
  return body ? `${subject}\n\n${body}\n` : `${subject}\n`;
}
