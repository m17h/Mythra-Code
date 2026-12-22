// What a hand-off briefing is built from (product.md §2.12): Mythra's own records of the source
// thread, never provider-native history or a model summary. The store is read once; Git adds the
// checkout's live tree and the cumulative diff. `revisionOf` is the part `handoff.start` re-checks.
import type {
  AgentReport,
  CheckDefinition,
  CheckRun,
  DiffSummary,
  Item,
  ItemId,
  Receipt,
  Request,
  RunSession,
  Task,
  Turn,
} from "@mythra/protocol";
import { type Standing, standingOf } from "../criteria/read.ts";
import { TERMINAL_SQL } from "../delegation/tasks.ts";
import { isResolved } from "../engine/binding.ts";
import type { EngineCore } from "../engine/core.ts";
import { diffSummary } from "../engine/diffs.ts";
import { EngineError, notFound } from "../engine/errors.ts";
import { parseDoc, parseDocs } from "../engine/rows.ts";
import { loadView, type ThreadView } from "../engine/view.ts";
import { canonicalJson, sha256Hex } from "../store/hash.ts";

/** Runs listed one by one; older ones are counted. */
export const MAX_RUNS = 15;
const MAX_EXCERPTS = 10;
const LIVE_RUN = "('awaitingApproval', 'preparing', 'running', 'stopping')";

export interface RunFact {
  id: Turn["id"];
  seq: number;
  origin: Turn["origin"];
  status: Turn["status"];
  provider: string;
  model: string;
  input: string;
  stats: Receipt["stats"] | null;
}

export interface CheckFact {
  name: string;
  command: string;
  status: CheckRun["status"];
  exitCode: number | null;
  /** The run observed the tree that's on disk now. */
  current: boolean;
}

export interface SourceFacts {
  view: ThreadView;
  task: Task | null;
  /** The thread's first message, for a task created without one. */
  firstInput: string | null;
  /** Every done criterion of the task, and where the source stands on it now. */
  criteria: Standing[];
  /** Oldest first, the last MAX_RUNS. */
  runs: RunFact[];
  runCount: number;
  /** The working tree now; null without a resolved Git checkout. */
  tree: string | null;
  /** Cumulative: the task's base to the live tree. Null when nothing ran in a Git checkout. */
  changes: { baseTree: string; files: DiffSummary["files"]; stats: DiffSummary["stats"] } | null;
  checks: CheckFact[];
  report: { runSeq: number | null; report: AgentReport } | null;
  lastMessage: { runSeq: number | null; text: string } | null;
  runSession: { command: string; status: RunSession["status"]; exitCode: number | null } | null;
  /** Requests of the latest run that never got (or never delivered) an answer. */
  unanswered: Request[];
  excerpts: Item[];
  /** Non-terminal sub-agents of the source. */
  activeChildren: number;
  /** The checkout's lease, as the store has it. */
  leaseFree: boolean;
}

/**
 * The source's revision: its state, its latest run (and that run's status) and its queued
 * messages. A new run, a run that moved on, or a queue change makes a preview stale. The tree is
 * compared separately (`sourceTree`).
 */
export function revisionOf(v: Pick<ThreadView, "thread" | "latestTurn" | "queue">): string {
  const basis = {
    v: 1,
    thread: v.thread.id,
    state: v.thread.state,
    turn: v.latestTurn ? [v.latestTurn.id, v.latestTurn.status] : null,
    queue: v.queue.map((q) => [q.id, q.state, q.rev]),
  };
  return `hp1_${sha256Hex(canonicalJson(basis)).slice(0, 32)}`;
}

/** A resolved Git checkout the hand-off can snapshot, or null. */
export function gitCheckoutOf(v: ThreadView) {
  const c = v.checkout;
  if (v.project.kind !== "git" || !c || c.kind === "conversationOnly" || !isResolved(c)) {
    return null;
  }
  return c;
}

export async function gatherFacts(
  core: EngineCore,
  threadId: string,
  excerptIds: readonly ItemId[] = [],
): Promise<SourceFacts> {
  const { store } = core;
  const loaded = await loadView(store, threadId);
  if (!loaded) throw notFound("thread", threadId);
  const view = loaded.view;
  const t = [threadId];
  const ids = excerptIds.slice(0, MAX_EXCERPTS);
  const { results } = await store.read([
    { sql: "SELECT doc FROM tasks WHERE id = ?", params: [view.thread.taskId] },
    {
      sql: "SELECT doc FROM turns WHERE thread_id = ? ORDER BY seq DESC LIMIT ?",
      params: [threadId, MAX_RUNS],
    },
    { sql: "SELECT count(*) AS n FROM turns WHERE thread_id = ?", params: t },
    { sql: "SELECT doc FROM receipts WHERE thread_id = ?", params: t },
    // The latest run of each check on this attempt (a reproduction's run on the base isn't one).
    {
      sql: `SELECT doc FROM check_runs WHERE id IN (SELECT id FROM (SELECT id, row_number() OVER
              (PARTITION BY check_id ORDER BY coalesce(started_at, '') DESC, id DESC) AS n
              FROM check_runs WHERE thread_id = ? AND json_extract(doc, '$.target') != 'base')
              WHERE n = 1)`,
      params: t,
    },
    {
      sql: "SELECT doc FROM check_definitions WHERE project_id = ?",
      params: [view.project.id],
    },
    {
      sql: `SELECT doc FROM items WHERE thread_id = ? AND type = 'report'
              ORDER BY seq DESC LIMIT 1`,
      params: t,
    },
    {
      sql: `SELECT doc FROM items WHERE thread_id = ? AND type = 'assistant'
              ORDER BY seq DESC LIMIT 1`,
      params: t,
    },
    // The live Run session on the checkout, else the last that ended.
    {
      sql: `SELECT doc FROM run_sessions WHERE checkout_id = ?
              ORDER BY (status IN ${LIVE_RUN}) DESC, coalesce(ended_at, started_at, '') DESC, id DESC
              LIMIT 1`,
      params: [view.checkout?.id ?? ""],
    },
    {
      sql: `SELECT doc FROM requests WHERE turn_id = ? AND state IN ('open', 'expired', 'undelivered')
              ORDER BY created_at, id`,
      params: [view.latestTurn?.id ?? ""],
    },
    {
      sql: `SELECT doc FROM items WHERE thread_id = ? AND id IN (${ids.map(() => "?").join(", ") || "''"})
              ORDER BY seq`,
      params: [threadId, ...ids],
    },
    {
      sql: `SELECT count(*) AS n FROM delegated_tasks WHERE parent_thread_id = ?
              AND status NOT IN ${TERMINAL_SQL}`,
      params: t,
    },
    {
      sql: "SELECT state FROM checkout_leases WHERE identity = ?",
      params: [view.checkout?.identity ?? ""],
    },
    { sql: "SELECT doc FROM turns WHERE thread_id = ? ORDER BY seq LIMIT 1", params: t },
  ]);
  const rows = (i: number) => results[i] ?? [];
  const turns = parseDocs<Turn>(rows(1)).reverse();
  const seqOf = new Map(turns.map((x) => [x.id, x.seq]));
  const receipts = new Map(parseDocs<Receipt>(rows(3)).map((r) => [r.turnId, r.stats]));
  const git = gitCheckoutOf(view);
  const { tree, changes } = git ? await treeAndChanges(core, threadId, git.path) : NO_TREE;
  const defs = new Map(parseDocs<CheckDefinition>(rows(5)).map((d) => [d.id, d]));
  const reportItem = parseDoc<Extract<Item, { type: "report" }>>(rows(6)[0]);
  const message = parseDoc<Extract<Item, { type: "assistant" }>>(rows(7)[0]);
  const run = parseDoc<RunSession>(rows(8)[0]);
  const runSeq = (turnId: string | null) => (turnId ? (seqOf.get(turnId as never) ?? null) : null);
  return {
    view,
    task: parseDoc<Task>(rows(0)[0]),
    firstInput: parseDoc<Turn>(rows(13)[0])?.input.text ?? null,
    criteria: await standingOf(core, threadId, { tree, behind: false }),
    runs: turns.map((x) => ({
      id: x.id,
      seq: x.seq,
      origin: x.origin,
      status: x.status,
      provider: x.binding.provider,
      model: x.binding.model,
      input: x.input.text,
      stats: receipts.get(x.id) ?? null,
    })),
    runCount: Number(rows(2)[0]?.n ?? 0),
    tree,
    changes,
    checks: parseDocs<CheckRun>(rows(4))
      .map((r) => ({
        name: defs.get(r.checkId)?.name ?? r.command,
        command: r.command,
        status: r.status,
        exitCode: r.exitCode ?? null,
        current: tree !== null && r.tree === tree,
      }))
      .sort((a, b) => cmp(a.name, b.name) || cmp(a.command, b.command)),
    report: reportItem ? { runSeq: runSeq(reportItem.turnId), report: reportItem.report } : null,
    lastMessage:
      message && (!reportItem || message.seq > reportItem.seq) && message.text.trim() !== ""
        ? { runSeq: runSeq(message.turnId), text: message.text }
        : null,
    runSession: run
      ? { command: run.command, status: run.status, exitCode: run.exitCode ?? null }
      : null,
    unanswered: parseDocs<Request>(rows(9)).filter((r) => r.expiredReason !== "unsupportedDenied"),
    excerpts: parseDocs<Item>(rows(10)),
    activeChildren: Number(rows(11)[0]?.n ?? 0),
    leaseFree: (rows(12)[0]?.state ?? "free") === "free",
  };
}

const NO_TREE = { tree: null, changes: null } as const;

async function treeAndChanges(
  core: EngineCore,
  threadId: string,
  path: string,
): Promise<Pick<SourceFacts, "tree" | "changes">> {
  try {
    const d = await diffSummary(core.store, core.ports.git, threadId, { kind: "cumulative" });
    const files = [...d.files].sort((a, b) => cmp(a.path, b.path));
    return { tree: d.to.tree, changes: { baseTree: d.from.tree, files, stats: d.stats } };
  } catch (err) {
    // Nothing has run in this checkout yet: no base to diff from, but the tree still counts.
    if (!(err instanceof EngineError) || err.code !== "INVALID_STATE") throw err;
    return { tree: await core.ports.git.liveTree(path), changes: null };
  }
}

/** Code-unit order: the same on every machine and locale (never `localeCompare`). */
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
