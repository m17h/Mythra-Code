// Checkout leases (lifecycle.md §6) on top of `reduceLease`. One row per checkout identity (the
// resolved real path from git), so every alias of a folder reaches the same lease. Writes are a
// compare-and-set on the row's revision: two actors racing for one folder can't both win (I-L1).
// A turn group's member turns are stored with it (`member_ids`, schema v8): the parent's turns and
// its `shared` sub-agents' alike, so the lease stays held until the last of them ends (I-L6).
import type { Checkout, CheckoutLease, ThreadId } from "@mythra/protocol";
import {
  FREE_LEASE,
  type LeaseEffect,
  type LeaseEvent,
  type LeaseState,
  reduceLease,
  type VerifiedProcess,
} from "../lifecycle/lease.ts";
import type { Row } from "../store/messages.ts";
import type { Store } from "../store/store.ts";
import { isResolved } from "./binding.ts";
import { fromRejection } from "./errors.ts";
import { parseDocs } from "./rows.ts";
import type { ThreadStep } from "./view.ts";

export interface LeaseRow extends Row {
  identity: string;
  rev: number;
  state: CheckoutLease["state"];
  writer_kind: string | null;
  writer_ref: string | null;
  members: number;
  /** A turn group's member turn ids, or a Git op's own id, as JSON; `[]` for a check run. */
  member_ids: string;
  shared_run_sessions: number;
  shared_terminals: number;
  process_pid: number | null;
  process_started_at: string | null;
  process_exe: string | null;
  quarantined_since: string | null;
}

export function loadLeaseRow(store: Store, identity: string): Promise<LeaseRow | undefined> {
  return store.get<LeaseRow>("SELECT * FROM checkout_leases WHERE identity = ?", [identity]);
}

/**
 * The reducer's state from a row. A turn group's members are its stored turn ids, and a Git op's
 * one member its stored id, so only the op that took the lease can free it. A check run is read
 * back by its `writer_ref`.
 */
export function leaseState(row: LeaseRow | undefined): LeaseState {
  if (!row) return FREE_LEASE;
  const shared = { runSessions: row.shared_run_sessions, terminals: row.shared_terminals };
  const base: LeaseState = { ...FREE_LEASE, state: row.state, shared };
  if (row.state === "quarantined" && row.process_pid !== null) {
    return {
      ...base,
      quarantine: {
        pid: row.process_pid,
        startTime: row.process_started_at ?? "",
        exePath: row.process_exe ?? "",
        threadIds: [],
      },
    };
  }
  if (row.state !== "held" || !row.writer_kind || !row.writer_ref) return base;
  const ref = row.writer_ref;
  const writer =
    row.writer_kind === "turnGroup"
      ? { kind: "turnGroup" as const, threadId: ref as ThreadId }
      : row.writer_kind === "checkRun"
        ? { kind: "checkRun" as const, checkRunId: ref as never }
        : { kind: "gitOp" as const, op: ref as "keep" };
  const members = writer.kind === "checkRun" ? [ref] : memberIds(row.member_ids);
  return { ...base, writer, members };
}

function memberIds(json: string): string[] {
  const ids: unknown = JSON.parse(json);
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/**
 * Whether the thread's own turn group holds the checkout. With no turn of the thread's own going
 * (its callers refuse that first), a member is then a `shared` sub-agent still at work there:
 * Keep, checks and Undo say so (`THREAD_BUSY`) instead of naming another writer.
 */
export function heldByOwnGroup(
  lease: Pick<CheckoutLease, "state" | "writer">,
  threadId: string,
): boolean {
  const w = lease.writer;
  return lease.state === "held" && w?.kind === "turnGroup" && w.threadId === threadId;
}

export function leaseView(s: LeaseState, since?: string): CheckoutLease {
  const out: CheckoutLease = { state: s.state, shared: { ...s.shared } };
  if (s.writer) out.writer = s.writer;
  if (s.quarantine) {
    out.quarantine = { pid: s.quarantine.pid, exePath: s.quarantine.exePath, since: since ?? "" };
  }
  return out;
}

/** What a lease change writes to: a thread's step, or a folder's own (folder-lease.ts). */
export interface LeaseStep {
  readonly tx: ThreadStep["tx"];
  readonly at: string;
  readonly view: { checkout: Checkout | null };
  setCheckout(c: Checkout): void;
  track(kind: "checkout", c: Checkout): unknown;
  put(kind: "checkout", c: Checkout): unknown;
}

/**
 * Applies a lease event inside a thread step: writes the row (compare-and-set), mirrors the lease
 * onto every checkout with that identity, and returns the reducer's effects. Several events (L1
 * then L10 for a hand-off) are reduced in order and written once.
 */
export async function applyLease(
  step: LeaseStep,
  store: Store,
  checkout: Pick<Checkout, "identity">,
  event: LeaseEvent | readonly LeaseEvent[],
): Promise<{ ok: boolean; effects: readonly LeaseEffect[]; state: LeaseState }> {
  if (!isResolved(checkout)) return { ok: false, effects: [], state: FREE_LEASE };
  const row = await loadLeaseRow(store, checkout.identity);
  const prev = leaseState(row);
  let next = prev;
  const effects: LeaseEffect[] = [];
  for (const e of Array.isArray(event) ? event : [event as LeaseEvent]) {
    const result = reduceLease(next, e);
    if (!result.ok) {
      if (e.type === "release") return { ok: false, effects: [], state: prev };
      throw fromRejection(result.rejection);
    }
    next = result.state;
    effects.push(...result.effects);
  }
  if (JSON.stringify(next) === JSON.stringify(prev)) {
    return { ok: true, effects, state: next };
  }
  const at = step.at;
  const writerRef = !next.writer
    ? null
    : next.writer.kind === "turnGroup"
      ? next.writer.threadId
      : next.writer.kind === "checkRun"
        ? next.writer.checkRunId
        : next.writer.op;
  // A held lease keeps the process recorded at writeBegin; a quarantined one, the verified writer.
  const keep = next.state === "held" && row?.state === "held";
  const cols = {
    state: next.state,
    writer_kind: next.writer?.kind ?? null,
    writer_ref: writerRef,
    members: next.members.length,
    member_ids: JSON.stringify(next.writer?.kind === "checkRun" ? [] : next.members),
    shared_run_sessions: next.shared.runSessions,
    shared_terminals: next.shared.terminals,
    process_pid: next.quarantine?.pid ?? (keep ? (row?.process_pid ?? null) : null),
    process_started_at:
      next.quarantine?.startTime ?? (keep ? (row?.process_started_at ?? null) : null),
    process_exe: next.quarantine?.exePath ?? (keep ? (row?.process_exe ?? null) : null),
    quarantined_since: next.state === "quarantined" ? (row?.quarantined_since ?? at) : null,
    updated_at: at,
  };
  if (!row) {
    const keys = Object.keys(cols);
    step.tx.write({
      sql: `INSERT INTO checkout_leases (identity, rev, ${keys.join(", ")})
            VALUES (?, 0, ${keys.map(() => "?").join(", ")}) ON CONFLICT (identity) DO NOTHING`,
      params: [checkout.identity, ...Object.values(cols)],
      expectChanges: 1,
    });
  } else {
    const keys = Object.keys(cols);
    step.tx.write({
      sql: `UPDATE checkout_leases SET rev = rev + 1, ${keys.map((k) => `${k} = ?`).join(", ")}
            WHERE identity = ? AND rev = ?`,
      params: [...Object.values(cols), checkout.identity, row.rev],
      expectChanges: 1,
    });
  }
  const lease = leaseView(next, cols.quarantined_since ?? undefined);
  const aliases = parseDocs<Checkout>(
    await store.all("SELECT doc FROM checkouts WHERE identity = ?", [checkout.identity]),
  );
  for (const c of aliases) {
    if (c.id === step.view.checkout?.id) {
      step.setCheckout({ ...step.view.checkout, lease });
    } else {
      step.track("checkout", c);
      step.put("checkout", { ...c, lease });
    }
  }
  return { ok: true, effects, state: next };
}

/** Records the provider process on the lease the turn holds, for recovery's verification (L7). */
export function recordLeaseProcess(step: ThreadStep, identity: string, p: VerifiedProcess): void {
  step.tx.write({
    sql: `UPDATE checkout_leases SET process_pid = ?, process_started_at = ?, process_exe = ?
          WHERE identity = ? AND state = 'held'`,
    params: [p.pid, p.startTime, p.exePath, identity],
  });
}
