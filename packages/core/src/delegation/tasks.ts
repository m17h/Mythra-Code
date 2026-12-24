// `delegated_tasks` rows (subagents.md §3.2) ↔ the wire `ChildTask` (protocol.md §5.7). Enum values
// are snake_case in the table and camelCase on the wire. Every write is a compare-and-set on `rev`
// and publishes a `childTask` upsert on the parent's, the child's and the root's thread topics, and
// on the `agents` topic.
import type {
  AgentReport,
  ChildTask,
  ChildTaskId,
  RequestId,
  ThreadId,
  TurnId,
} from "@mythra/protocol";
import type { Tx } from "../engine/tx.ts";
import type { Row } from "../store/messages.ts";
import { insertRow, updateRows } from "../store/sql.ts";
import type { Store } from "../store/store.ts";

/** A task as the engine keeps it: the wire entity plus the columns agents never see. */
export interface TaskRecord extends ChildTask {
  commandId: string;
  /** sha256 of the normalized tool input; a retry with another payload is a conflict (F8). */
  digest: string;
  wakePolicy: "always" | "whenIdle";
  wakeId: string | null;
}

export const TERMINAL_SQL = "('completed', 'failed', 'cancelled', 'interrupted', 'launch_denied')";

const snake = (v: string) => v.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (v: string) => v.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const opt = <T>(v: unknown): T | undefined =>
  v === null || v === undefined ? undefined : (v as T);

export function fromRow(r: Row): TaskRecord {
  const s = (k: string) => String(r[k]);
  const report = opt<string>(r.report_json);
  const summary = opt<string>(r.result_summary);
  const source = opt<string>(r.result_source);
  const base = opt<string>(r.base_kind);
  return clean({
    id: s("id") as ChildTaskId,
    rev: Number(r.rev),
    parentThreadId: s("parent_thread_id") as ThreadId,
    parentTurnId: s("parent_run_id") as TurnId,
    rootThreadId: s("root_thread_id") as ThreadId,
    depth: Number(r.depth),
    childThreadId: s("child_thread_id") as ThreadId,
    followUpOf: opt<ChildTaskId>(r.follow_up_of),
    title: s("title"),
    role: s("role") as ChildTask["role"],
    provider: s("provider_id") as ChildTask["provider"],
    model: s("model"),
    effort: opt<string>(r.effort),
    executedModel: opt<string>(r.executed_model),
    isolation: s("isolation") as ChildTask["isolation"],
    base: base ? { kind: base as "snapshot" | "head", ref: String(r.base_ref ?? "") } : undefined,
    checkoutPath: s("checkout_path"),
    access: s("access") as ChildTask["access"],
    ceilingAtLaunch: s("ceiling_at_launch") as ChildTask["ceilingAtLaunch"],
    billing: {
      source: s("billing_source") as ChildTask["billing"]["source"],
      label: s("billing_label"),
    },
    launchApproval: camel(s("launch_approval")) as ChildTask["launchApproval"],
    launchRequestId: opt<RequestId>(r.launch_request_id),
    status: camel(s("status")) as ChildTask["status"],
    waitsForSlot: opt<ChildTask["waitsForSlot"]>(r.waits_for_slot),
    stopCause: r.stop_cause ? (camel(s("stop_cause")) as ChildTask["stopCause"]) : undefined,
    result:
      summary !== undefined && source
        ? clean({
            summary,
            source: camel(source) as NonNullable<ChildTask["result"]>["source"],
            report: report ? (JSON.parse(report) as AgentReport) : undefined,
            truncated: Number(r.result_truncated) === 1,
          })
        : undefined,
    delivery: s("delivery") as ChildTask["delivery"],
    createdAt: s("created_at"),
    startedAt: opt<string>(r.started_at),
    endedAt: opt<string>(r.ended_at),
    commandId: s("command_id"),
    digest: s("prompt_digest"),
    wakePolicy: s("wake_policy") === "when_idle" ? "whenIdle" : "always",
    wakeId: opt<string>(r.wake_id) ?? null,
  }) as TaskRecord;
}

function clean<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/** The wire entity: the record without its engine-only fields. */
export function toChildTask(t: TaskRecord): ChildTask {
  const { commandId: _c, digest: _d, wakePolicy: _w, wakeId: _i, ...wire } = t;
  return wire;
}

function columns(t: TaskRecord) {
  return {
    status: snake(t.status),
    waits_for_slot: t.waitsForSlot ?? null,
    launch_approval: snake(t.launchApproval),
    launch_request_id: t.launchRequestId ?? null,
    stop_cause: t.stopCause ? snake(t.stopCause) : null,
    result_source: t.result ? snake(t.result.source) : null,
    result_summary: t.result?.summary ?? null,
    result_truncated: t.result?.truncated ? 1 : 0,
    report_json: t.result?.report ? JSON.stringify(t.result.report) : null,
    executed_model: t.executedModel ?? null,
    wake_policy: t.wakePolicy === "whenIdle" ? "when_idle" : "always",
    delivery: t.delivery,
    wake_id: t.wakeId,
    started_at: t.startedAt ?? null,
    ended_at: t.endedAt ?? null,
  };
}

// "agents": the Agents panel's topic, which hears every task across threads (M3.12).
const routes = (t: TaskRecord) => [
  "agents",
  ...new Set([
    `thread:${t.parentThreadId}`,
    `thread:${t.childThreadId}`,
    `thread:${t.rootThreadId}`,
  ]),
];

export function insertTask(tx: Tx, t: TaskRecord): TaskRecord {
  const next = { ...t, rev: 0 };
  tx.write(
    insertRow("delegated_tasks", {
      id: t.id,
      rev: 0,
      command_id: t.commandId,
      parent_thread_id: t.parentThreadId,
      parent_run_id: t.parentTurnId,
      root_thread_id: t.rootThreadId,
      depth: t.depth,
      child_thread_id: t.childThreadId,
      follow_up_of: t.followUpOf ?? null,
      title: t.title,
      role: t.role,
      prompt_digest: t.digest,
      provider_id: t.provider,
      model: t.model,
      effort: t.effort ?? null,
      isolation: t.isolation,
      base_kind: t.base?.kind ?? null,
      base_ref: t.base?.ref ?? null,
      checkout_path: t.checkoutPath,
      access: t.access,
      ceiling_at_launch: t.ceilingAtLaunch,
      billing_source: t.billing.source,
      billing_label: t.billing.label,
      created_at: t.createdAt,
      ...columns(t),
    }),
  );
  publish(tx, next);
  return next;
}

/** Compare-and-set on `prev.rev`; the whole transaction rolls back if another write got there. */
export function updateTask(tx: Tx, prev: TaskRecord, next: TaskRecord): TaskRecord {
  const out = { ...next, rev: prev.rev + 1 };
  tx.write(
    updateRows(
      "delegated_tasks",
      { ...columns(out), rev: out.rev },
      { id: prev.id, rev: prev.rev },
      1,
    ),
  );
  publish(tx, out);
  return out;
}

function publish(tx: Tx, t: TaskRecord): void {
  tx.change(
    { op: "upsert", ref: { type: "childTask", id: t.id }, value: toChildTask(t) },
    routes(t),
  );
  tx.revs[`childTask:${t.id}`] = t.rev;
}

export async function loadTask(store: Store, id: string): Promise<TaskRecord | null> {
  const r = await store.get("SELECT * FROM delegated_tasks WHERE id = ?", [id]);
  return r ? fromRow(r) : null;
}

export async function loadTasks(
  store: Store,
  where: string,
  params: readonly (string | number)[],
): Promise<TaskRecord[]> {
  const rows = await store.all(`SELECT * FROM delegated_tasks WHERE ${where}`, params);
  return rows.map(fromRow);
}

/** The child thread's current task: the latest, terminal or not. */
export async function latestTaskOf(
  store: Store,
  childThreadId: string,
): Promise<TaskRecord | null> {
  const r = await store.get(
    "SELECT * FROM delegated_tasks WHERE child_thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
    [childThreadId],
  );
  return r ? fromRow(r) : null;
}

export async function activeChildCount(store: Store, parentThreadId: string): Promise<number> {
  const r = await store.get<{ n: number }>(
    `SELECT count(*) AS n FROM delegated_tasks WHERE parent_thread_id = ? AND status NOT IN ${TERMINAL_SQL}`,
    [parentThreadId],
  );
  return Number(r?.n ?? 0);
}
