// A sub-agent's approvals and questions go to its parent agent, never to Morgan (decisions/0006,
// subagents.md §4.5). Each routed request gets a `child_requests` row that rides the parent's
// wakes like a child result: `pending` → `claimed` (in a wake) → `delivered` (the parent run that
// has it) → `closed` (answered, denied or expired). It is delivered at most once. When no parent
// run can answer it (the parent is archived, held, its run failed or ended without answering, or
// the answer window passed) the engine denies it and says why on the child (R11): fail closed,
// nothing waits for the user. Everything here runs on the global lane.
import type { Request, RequestId, Thread, ThreadId } from "@mythra/protocol";
import type { ChildRequestView } from "@mythra/protocol/mcp";
import { denyRoutedInStep } from "../engine/requests.ts";
import { loadRequest, loadThread, parseDocs } from "../engine/rows.ts";
import { turnEvent } from "../engine/turns.ts";
import { Tx } from "../engine/tx.ts";
import { insertRow, updateRows } from "../store/sql.ts";
import type { Store } from "../store/store.ts";
import { syncBlocked } from "./blocked.ts";
import { activeTurn, commit, type DelegationCtx } from "./context.ts";
import { touchDesk } from "./desk-refresh.ts";
import { requestsWakeText, requestView } from "./request-views.ts";
import { latestTaskOf, loadTask } from "./tasks.ts";

/** How long a parent has to answer before the engine denies the request. */
export const ANSWER_WINDOW_MS = 10 * 60_000;

export interface RouteRow {
  request_id: string;
  parent_thread_id: string;
  child_thread_id: string;
  task_id: string;
  state: "pending" | "claimed" | "delivered" | "closed";
  outcome: "answered" | "denied" | "expired" | null;
  reason: string | null;
  wake_id: string | null;
  delivered_run_id: string | null;
  deadline_at: string;
  created_at: string;
}

/** The `parent_wakes` columns this file reads (wakes.ts owns the table's other rules). */
export interface WakeLite {
  id: string;
  parent_thread_id: string;
  state: string;
  run_id: string | null;
  task_ids: string;
  follow_up_ids?: string;
  request_ids?: string;
}

const now = (ctx: DelegationCtx) => new Date(ctx.core.ports.clock.now()).toISOString();
const inList = (ids: readonly string[]) => `(${ids.map(() => "?").join(", ") || "''"})`;
const list = (json: string | undefined): string[] => JSON.parse(json || "[]") as string[];
export const requestIdsOf = (w: { request_ids?: string }): string[] => list(w.request_ids);

/**
 * Takes requests out of a wake that hasn't gone out (planned or held). A wake left with nothing
 * at all is superseded and never sent. One call per wake per transaction.
 */
export async function dropRequestsFromWake(
  ctx: DelegationCtx,
  tx: Tx,
  wakeId: string,
  requestIds: readonly string[],
  at: string,
): Promise<void> {
  const w = await ctx.core.store.get<WakeLite>("SELECT * FROM parent_wakes WHERE id = ?", [wakeId]);
  if (!w || (w.state !== "planned" && w.state !== "held")) return;
  const rest = requestIdsOf(w).filter((id) => !requestIds.includes(id));
  if (rest.length === requestIdsOf(w).length) return;
  const empty = rest.length === 0 && list(w.task_ids).length + list(w.follow_up_ids).length === 0;
  if (w.state === "held") touchDesk(tx, w.parent_thread_id);
  tx.write(
    updateRows(
      "parent_wakes",
      empty
        ? { state: "superseded", request_ids: "[]", updated_at: at }
        : { request_ids: JSON.stringify(rest), updated_at: at },
      { id: w.id, state: w.state },
      1,
    ),
  );
}

export const loadRoute = (store: Store, requestId: string) =>
  store.get<RouteRow>("SELECT * FROM child_requests WHERE request_id = ?", [requestId]);

export const openRoutes = (store: Store, where: string, params: readonly unknown[]) =>
  store.all<RouteRow>(
    `SELECT * FROM child_requests WHERE state != 'closed' AND ${where} ORDER BY created_at`,
    params as never,
  );

/** Why no parent agent can take a request now, or null when one can (now or in a new run). */
async function unavailable(ctx: DelegationCtx, parentThreadId: string): Promise<string | null> {
  const { store } = ctx.core;
  const parent = await loadThread(store, parentThreadId);
  if (parent?.state !== "open") return "the parent thread is archived.";
  if (parent.hold) return "the parent thread is held and can't start work.";
  const live = await activeTurn(ctx, parentThreadId);
  if (live)
    return live.status === "unresolved" ? "the parent thread's last send is unresolved." : null;
  const last = await store.get<{ status: string }>(
    "SELECT status FROM turns WHERE thread_id = ? ORDER BY seq DESC LIMIT 1",
    [parentThreadId],
  );
  return last && last.status !== "completed" ? `the parent's run ${last.status}.` : null;
}

/** R9: a routed request opened. Records it, or denies it at once when no parent can answer. */
export async function routeOpened(
  ctx: DelegationCtx,
  e: { requestId: RequestId; childThreadId: ThreadId },
): Promise<{ parentThreadId: string; deadlineMs: number } | null> {
  const { store } = ctx.core;
  const req = await loadRequest(store, e.requestId);
  if (req?.state !== "open" || !req.routedTo) return null;
  const parentThreadId = req.routedTo.parentThreadId;
  const task = await latestTaskOf(store, e.childThreadId);
  if (task?.parentThreadId !== parentThreadId) {
    await denyInChild(ctx, req, "its delegation record is gone.");
    return null;
  }
  const at = ctx.core.ports.clock.now();
  const tx = new Tx();
  tx.write(
    insertRow("child_requests", {
      request_id: req.id,
      parent_thread_id: parentThreadId,
      child_thread_id: e.childThreadId,
      task_id: task.id,
      state: "pending",
      deadline_at: new Date(at + ANSWER_WINDOW_MS).toISOString(),
      created_at: new Date(at).toISOString(),
    }),
  );
  await commit(ctx, tx);
  const why = await unavailable(ctx, parentThreadId);
  if (why) {
    await denyRoute(ctx, req.id, why);
    return null;
  }
  await syncBlocked(ctx, e.childThreadId, req.prompt.kind === "question" ? "question" : "approval");
  ctx.changed([task.id]); // a blocking wait on this task returns with the request (§4.4)
  return { parentThreadId, deadlineMs: ANSWER_WINDOW_MS };
}

/** The engine's deny on the child's actor (R11); a request with no deny option stops the turn. */
async function denyInChild(ctx: DelegationCtx, req: Request, reason: string): Promise<boolean> {
  const actor = ctx.core.actor(req.threadId);
  const r = await actor.step((s) => {
    const cur = s.view.requests.find((x) => x.id === req.id);
    return cur ? denyRoutedInStep(s, actor, cur, reason) : false;
  });
  if (r.value) return true;
  // No deny the provider understands (no adapter does this today): stop the child's turn instead.
  await actor.step(async (s) => {
    const t = s.view.activeTurn;
    const open = s.view.requests.some((x) => x.id === req.id && x.state === "open");
    if (open && t && t.status !== "unresolved") {
      await turnEvent(s, actor, t, { type: "stop", by: "parent" });
    }
  });
  return false;
}

/** R11: no parent agent can answer this request, so it's denied with `reason` on the child. */
export async function denyRoute(ctx: DelegationCtx, requestId: string, reason: string) {
  const req = await loadRequest(ctx.core.store, requestId);
  const denied = req?.state === "open" ? await denyInChild(ctx, req, reason) : false;
  await closeRoute(ctx, requestId, denied ? "denied" : settledAs(req), reason);
}

/** How a request that left `open` without the engine's deny ended. */
function settledAs(r: Request | null): "answered" | "expired" {
  return r && ["claimed", "answered", "undelivered"].includes(r.state) ? "answered" : "expired";
}

/** Closes the route and takes it out of a wake that hasn't gone out yet. */
export async function closeRoute(
  ctx: DelegationCtx,
  requestId: string,
  outcome: "answered" | "denied" | "expired",
  reason: string | null,
): Promise<void> {
  const row = await loadRoute(ctx.core.store, requestId);
  if (!row || row.state === "closed") return;
  const at = now(ctx);
  const tx = new Tx();
  tx.write(
    updateRows(
      "child_requests",
      { state: "closed", outcome, reason: reason?.slice(0, 2000) ?? null, closed_at: at },
      { request_id: requestId, state: row.state },
      1,
    ),
  );
  if (row.wake_id) await dropRequestsFromWake(ctx, tx, row.wake_id, [requestId], at);
  await commit(ctx, tx);
  await syncBlocked(ctx, row.child_thread_id);
}

/** The deadline passed: deny whatever is still open, and close whatever was answered meanwhile. */
export async function deadlinePassed(ctx: DelegationCtx, requestId: string): Promise<void> {
  const minutes = Math.round(ANSWER_WINDOW_MS / 60_000);
  await denyRoute(ctx, requestId, `the parent agent didn't answer within ${minutes} minutes.`);
}

/** Pending routes of a parent, oldest first: the next wake claims them. */
export function pendingRoutes(store: Store, parentThreadId: string): Promise<RouteRow[]> {
  return openRoutes(store, "parent_thread_id = ? AND state = 'pending'", [parentThreadId]);
}

export function claimRoutes(tx: Tx, rows: readonly RouteRow[], wakeId: string): void {
  for (const r of rows) {
    tx.write(
      updateRows(
        "child_requests",
        { state: "claimed", wake_id: wakeId },
        { request_id: r.request_id, state: "pending" },
        1,
      ),
    );
  }
}

/** The wake's request block, for the requests still open; `live` are the ones it carries. */
export async function requestsBlock(
  ctx: DelegationCtx,
  ids: readonly string[],
): Promise<{ text: string; live: string[] }> {
  if (ids.length === 0) return { text: "", live: [] };
  const { store } = ctx.core;
  const rows = await openRoutes(store, `request_id IN ${inList(ids)}`, ids);
  const reqs = parseDocs<Request>(
    await store.all(`SELECT doc FROM requests WHERE state = 'open' AND id IN ${inList(ids)}`, ids),
  );
  const items = [];
  for (const row of rows) {
    const req = reqs.find((r) => r.id === row.request_id);
    if (!req) continue;
    const task = await loadTask(store, row.task_id);
    const child = await loadThread(store, row.child_thread_id);
    const where = task ? `${task.isolation} ${task.checkoutPath}` : "";
    const label = task
      ? `"${task.title}" (${task.provider} · ${task.model}, access ${task.access}, ${where})`
      : `in thread ${row.child_thread_id}`;
    items.push({
      view: viewOf(req, row),
      child: label,
      brief: child ? await briefOf(store, child) : "",
    });
  }
  return {
    text: items.length ? requestsWakeText(items) : "",
    live: items.map((i) => i.view.requestId),
  };
}

async function briefOf(store: Store, child: Thread): Promise<string> {
  const t = await store.get<{ doc: string }>("SELECT doc FROM tasks WHERE id = ?", [child.taskId]);
  return t ? ((JSON.parse(t.doc) as { request?: { text?: string } }).request?.text ?? "") : "";
}

const viewOf = (req: Request, row: RouteRow): ChildRequestView =>
  requestView(req, {
    taskId: row.task_id,
    childThreadId: row.child_thread_id,
    deadlineAt: row.deadline_at,
  });

/** The open requests of a child task, as its parent sees them (TaskView `pending.requests`). */
export async function taskRequests(store: Store, taskId: string): Promise<ChildRequestView[]> {
  const rows = await openRoutes(store, "task_id = ?", [taskId]);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.request_id);
  const reqs = parseDocs<Request>(
    await store.all(`SELECT doc FROM requests WHERE state = 'open' AND id IN ${inList(ids)}`, ids),
  );
  return rows.flatMap((row) => {
    const req = reqs.find((r) => r.id === row.request_id);
    return req ? [viewOf(req, row)] : [];
  });
}

/** The parent read these in a tool result: delivered to `runId`, and out of any planned wake. */
export async function markSeen(
  ctx: DelegationCtx,
  requestIds: readonly string[],
  runId: string,
): Promise<void> {
  const rows = (
    await openRoutes(ctx.core.store, `request_id IN ${inList(requestIds)}`, requestIds)
  ).filter((r) => r.state === "pending" || r.state === "claimed");
  if (rows.length === 0) return;
  const at = now(ctx);
  const tx = new Tx();
  const fromWakes = new Map<string, string[]>();
  for (const r of rows) {
    const planned = r.wake_id && (await wakeState(ctx.core.store, r.wake_id)) === "planned";
    if (r.state === "claimed" && !planned) continue; // already on its way in a wake
    tx.write(
      updateRows(
        "child_requests",
        { state: "delivered", delivered_run_id: runId },
        { request_id: r.request_id, state: r.state },
        1,
      ),
    );
    if (r.wake_id) fromWakes.set(r.wake_id, [...(fromWakes.get(r.wake_id) ?? []), r.request_id]);
  }
  for (const [wakeId, ids] of fromWakes) await dropRequestsFromWake(ctx, tx, wakeId, ids, at);
  await commit(ctx, tx);
}

async function wakeState(store: Store, wakeId: string): Promise<string | undefined> {
  const w = await store.get<{ state: string }>("SELECT state FROM parent_wakes WHERE id = ?", [
    wakeId,
  ]);
  return w?.state;
}

/** The wake was accepted: its requests are now with `run_id`, or denied if that run already ended. */
export async function wakeAccepted(ctx: DelegationCtx, w: WakeLite): Promise<void> {
  const rows = await openRoutes(ctx.core.store, "wake_id = ? AND state = 'claimed'", [w.id]);
  if (rows.length === 0 || !w.run_id) return;
  const tx = new Tx();
  for (const r of rows) {
    tx.write(
      updateRows(
        "child_requests",
        { state: "delivered", delivered_run_id: w.run_id },
        { request_id: r.request_id, state: "claimed" },
        1,
      ),
    );
  }
  await commit(ctx, tx);
  const live = await activeTurn(ctx, w.parent_thread_id);
  if (live?.id === w.run_id) return;
  for (const r of rows) {
    await denyRoute(ctx, r.request_id, "the parent's turn ended before it could answer.");
  }
}

/** A wake that can't go out (held, or its parent is gone): its requests are denied, never held. */
export async function denyWakeRequests(ctx: DelegationCtx, w: WakeLite, reason: string) {
  for (const id of requestIdsOf(w)) await denyRoute(ctx, id, reason);
}

/**
 * A parent turn ended. Requests delivered to that run and left unanswered are denied; after a
 * failed, stopped or cancelled run, so is every request still waiting for this parent. After a
 * completed run, the ones not yet delivered go out in the next wake (a new run).
 */
export async function parentRunEnded(
  ctx: DelegationCtx,
  parentThreadId: string,
  turnId: string,
  status: string,
): Promise<void> {
  const rows = await openRoutes(ctx.core.store, "parent_thread_id = ?", [parentThreadId]);
  for (const r of rows) {
    if (status !== "completed") {
      await denyRoute(ctx, r.request_id, `the parent's run ${status} before it answered.`);
    } else if (r.state === "delivered" && r.delivered_run_id === turnId) {
      await denyRoute(ctx, r.request_id, "the parent agent ended its turn without answering.");
    }
  }
}

/** A child turn ended: its requests expired with it (R5); their routes close. */
export async function childRunEnded(ctx: DelegationCtx, childThreadId: string): Promise<void> {
  const rows = await openRoutes(ctx.core.store, "child_thread_id = ?", [childThreadId]);
  for (const r of rows) {
    const req = await loadRequest(ctx.core.store, r.request_id);
    await closeRoute(ctx, r.request_id, settledAs(req), "the child's turn ended.");
  }
}

/**
 * Engine restart (§4.6, lifecycle.md §10.4): the child's provider session died with the engine, so
 * every routed request already expired (I-R3). Routes close and leave their wakes; none is ever
 * re-delivered. Runs before the wakes are held, so a wake left empty is superseded, not held.
 */
export async function recoverRoutes(ctx: DelegationCtx): Promise<void> {
  const rows = await openRoutes(ctx.core.store, "1 = 1", []);
  for (const r of rows) await closeRoute(ctx, r.request_id, "expired", "the engine restarted.");
}
