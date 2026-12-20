// `follow_ups` and `thread_launches` rows (followups.md §3) ↔ the wire `FollowUp` and
// `ThreadLaunch`. Enum values are snake_case in the table and camelCase on the wire. Every
// follow-up write is a compare-and-set on `rev` and publishes an upsert on both threads' topics.
import type {
  FollowUp,
  FollowUpId,
  FollowUpOutcome,
  LaunchId,
  ProjectId,
  ThreadId,
  ThreadLaunch,
  TurnId,
} from "@mythra/protocol";
import { touchDesk } from "../delegation/desk-refresh.ts";
import type { Tx } from "../engine/tx.ts";
import type { Row } from "../store/messages.ts";
import { insertRow, updateRows } from "../store/sql.ts";
import type { Store } from "../store/store.ts";

/** A follow-up as the engine keeps it: the wire entity plus the columns clients never see. */
export interface FollowUpRecord extends FollowUp {
  commandId: string;
  digest: string;
  wakeId: string | null;
}

export interface LaunchRecord extends ThreadLaunch {
  commandId: string;
  digest: string;
}

export const OPEN_SQL = "('waiting', 'fired')";

const WHEN_TO_ROW = {
  finished: "finished",
  afterDelay: "after_delay",
  checksPassed: "checks_passed",
};
const WHEN_FROM_ROW: Record<string, FollowUp["when"]> = {
  finished: "finished",
  after_delay: "afterDelay",
  checks_passed: "checksPassed",
};

const opt = <T>(v: unknown): T | undefined =>
  v === null || v === undefined ? undefined : (v as T);

function clean<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

export function followUpFromRow(r: Row): FollowUpRecord {
  const s = (k: string) => String(r[k]);
  const outcome = opt<string>(r.outcome_json);
  return clean({
    id: s("id") as FollowUpId,
    rev: Number(r.rev),
    projectId: s("project_id") as ProjectId,
    ownerThreadId: s("owner_thread_id") as ThreadId,
    ownerTurnId: s("owner_turn_id") as TurnId,
    threadId: s("thread_id") as ThreadId,
    launchId: opt<LaunchId>(r.launch_id),
    when: WHEN_FROM_ROW[s("condition")] ?? "finished",
    afterTurnSeq: r.after_turn_seq == null ? undefined : Number(r.after_turn_seq),
    dueAt: opt<string>(r.due_at),
    note: opt<string>(r.note),
    status: s("status") as FollowUp["status"],
    cancelledBy: opt<"agent" | "user">(r.cancelled_by),
    firedAt: opt<string>(r.fired_at),
    firedLate: Number(r.fired_late) === 1 ? true : undefined,
    outcome: outcome ? (JSON.parse(outcome) as FollowUpOutcome) : undefined,
    delivery: s("delivery") as FollowUp["delivery"],
    createdAt: s("created_at"),
    endedAt: opt<string>(r.ended_at),
    commandId: s("command_id"),
    digest: s("digest"),
    wakeId: opt<string>(r.wake_id) ?? null,
  }) as FollowUpRecord;
}

/** The wire entity: the record without its engine-only fields. */
export function toFollowUp(f: FollowUpRecord): FollowUp {
  const { commandId: _c, digest: _d, wakeId: _w, ...wire } = f;
  return wire;
}

function columns(f: FollowUpRecord) {
  return {
    status: f.status,
    cancelled_by: f.cancelledBy ?? null,
    fired_at: f.firedAt ?? null,
    fired_late: f.firedLate ? 1 : 0,
    outcome_json: f.outcome ? JSON.stringify(f.outcome) : null,
    delivery: f.delivery,
    wake_id: f.wakeId,
    ended_at: f.endedAt ?? null,
  };
}

function publishFollowUp(tx: Tx, f: FollowUpRecord): void {
  tx.change({ op: "upsert", ref: { type: "followUp", id: f.id }, value: toFollowUp(f) }, [
    ...new Set([`thread:${f.ownerThreadId}`, `thread:${f.threadId}`]),
  ]);
  tx.revs[`followUp:${f.id}`] = f.rev;
  touchDesk(tx, f.ownerThreadId);
}

export function insertFollowUp(tx: Tx, f: FollowUpRecord): FollowUpRecord {
  const next = { ...f, rev: 0 };
  tx.write(
    insertRow("follow_ups", {
      id: f.id,
      rev: 0,
      command_id: f.commandId,
      digest: f.digest,
      project_id: f.projectId,
      owner_thread_id: f.ownerThreadId,
      owner_turn_id: f.ownerTurnId,
      thread_id: f.threadId,
      launch_id: f.launchId ?? null,
      condition: WHEN_TO_ROW[f.when],
      after_turn_seq: f.afterTurnSeq ?? null,
      due_at: f.dueAt ?? null,
      note: f.note ?? null,
      created_at: f.createdAt,
      ...columns(next),
    }),
  );
  publishFollowUp(tx, next);
  return next;
}

/** Compare-and-set on `prev.rev`; the whole transaction rolls back if another write got there. */
export function updateFollowUp(tx: Tx, prev: FollowUpRecord, next: FollowUpRecord): FollowUpRecord {
  const out = { ...next, rev: prev.rev + 1 };
  tx.write(
    updateRows("follow_ups", { ...columns(out), rev: out.rev }, { id: prev.id, rev: prev.rev }, 1),
  );
  publishFollowUp(tx, out);
  return out;
}

export async function loadFollowUp(store: Store, id: string): Promise<FollowUpRecord | null> {
  const r = await store.get("SELECT * FROM follow_ups WHERE id = ?", [id]);
  return r ? followUpFromRow(r) : null;
}

export async function loadFollowUps(
  store: Store,
  where: string,
  params: readonly (string | number)[],
): Promise<FollowUpRecord[]> {
  const rows = await store.all(`SELECT * FROM follow_ups WHERE ${where}`, params);
  return rows.map(followUpFromRow);
}

export async function openCount(store: Store, ownerThreadId: string): Promise<number> {
  const r = await store.get<{ n: number }>(
    `SELECT count(*) AS n FROM follow_ups WHERE owner_thread_id = ? AND status IN ${OPEN_SQL}`,
    [ownerThreadId],
  );
  return Number(r?.n ?? 0);
}

// ── launches ────────────────────────────────────────────────────────────────────────────────

export function launchFromRow(r: Row): LaunchRecord {
  return clean({
    id: String(r.id) as LaunchId,
    projectId: String(r.project_id) as ProjectId,
    launcherThreadId: String(r.launcher_thread_id) as ThreadId,
    launcherTurnId: String(r.launcher_turn_id) as TurnId,
    threadId: String(r.thread_id) as ThreadId,
    chain: Number(r.chain),
    followUpId: opt<FollowUpId>(r.follow_up_id),
    createdAt: String(r.created_at),
    commandId: String(r.command_id),
    digest: String(r.digest),
  }) as LaunchRecord;
}

export function toLaunch(l: LaunchRecord): ThreadLaunch {
  const { commandId: _c, digest: _d, ...wire } = l;
  return wire;
}

export function insertLaunch(tx: Tx, l: LaunchRecord): void {
  tx.write(
    insertRow("thread_launches", {
      id: l.id,
      command_id: l.commandId,
      digest: l.digest,
      project_id: l.projectId,
      launcher_thread_id: l.launcherThreadId,
      launcher_turn_id: l.launcherTurnId,
      thread_id: l.threadId,
      chain: l.chain,
      follow_up_id: l.followUpId ?? null,
      created_at: l.createdAt,
    }),
  );
  tx.change({ op: "upsert", ref: { type: "threadLaunch", id: l.id }, value: toLaunch(l) }, [
    `thread:${l.launcherThreadId}`,
    `thread:${l.threadId}`,
  ]);
}

/** The launch that made `threadId`, if an agent launched it. */
export async function launchOf(store: Store, threadId: string): Promise<LaunchRecord | null> {
  const r = await store.get("SELECT * FROM thread_launches WHERE thread_id = ?", [threadId]);
  return r ? launchFromRow(r) : null;
}

export async function launchByCommand(
  store: Store,
  commandId: string,
): Promise<LaunchRecord | null> {
  const r = await store.get("SELECT * FROM thread_launches WHERE command_id = ?", [commandId]);
  return r ? launchFromRow(r) : null;
}

/**
 * Whether `threadId` is in the tree of a thread `launcherThreadId` launched: the launched thread
 * itself, or one of its delegated children (their root is the launched thread).
 */
export async function launchedBy(
  store: Store,
  launcherThreadId: string,
  threadId: string,
): Promise<boolean> {
  const r = await store.get(
    `SELECT 1 AS x FROM thread_launches l JOIN threads t ON t.root_thread_id = l.thread_id
      WHERE t.id = ? AND l.launcher_thread_id = ? LIMIT 1`,
    [threadId, launcherThreadId],
  );
  return r !== undefined;
}
