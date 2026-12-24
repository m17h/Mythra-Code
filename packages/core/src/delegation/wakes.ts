// Wakes (subagents.md §4): settled children's results go back to the parent as one engine-authored
// message, steered into a running turn when that's safe, or as a new run (`origin: childWake`)
// once the parent is idle. One open wake per parent (the partial unique index); a wake is an
// ordinary send, so it's never replayed: after a restart it is held for Morgan (I-C5). A wake also
// carries children's open requests (decisions/0006), which are never held: a wake that can't go
// out has its requests denied (child-requests.ts).
import type { Thread, TurnId } from "@mythra/protocol";
import { bindingInput, resolveBinding } from "../engine/binding.ts";
import type { TurnChangedEvent } from "../engine/ports.ts";
import { loadThread } from "../engine/rows.ts";
import { Halted } from "../engine/support.ts";
import { createTurnInStep } from "../engine/turn-create.ts";
import { Tx } from "../engine/tx.ts";
import {
  claimFollowUps,
  followUpIdsOf,
  followUpsOfWake,
  followUpWakeBlock,
  pendingFollowUps,
  settleWakeFollowUps,
} from "../followups/wake-items.ts";
import { planWake as choose } from "../lifecycle/wake.ts";
import { insertRow, updateRows } from "../store/sql.ts";
import type { Store } from "../store/store.ts";
import {
  claimRoutes,
  denyWakeRequests,
  pendingRoutes,
  requestIdsOf,
  requestsBlock,
  wakeAccepted,
} from "./child-requests.ts";
import { activeTurn, commit, type DelegationCtx } from "./context.ts";
import { touchDesk } from "./desk-refresh.ts";
import { wakeText } from "./results.ts";
import { loadTasks, updateTask } from "./tasks.ts";

type WakeState = "planned" | "dispatched" | "accepted" | "delivery_unknown" | "superseded" | "held";

export interface WakeRow {
  id: string;
  parent_thread_id: string;
  generation: number;
  task_ids: string;
  /** Fired follow-ups this wake delivers (followups.md §4.2). */
  follow_up_ids: string;
  /** Children's open requests this wake delivers (decisions/0006). */
  request_ids: string;
  state: WakeState;
  run_id: string | null;
  via: "steer" | "new_run";
}

const ids = (w: WakeRow): string[] => JSON.parse(w.task_ids) as string[];
const hasResults = (w: WakeRow) => ids(w).length + followUpIdsOf(w).length > 0;

export async function openWake(
  ctx: DelegationCtx,
  parentThreadId: string,
): Promise<WakeRow | null> {
  return (
    (await ctx.core.store.get<WakeRow>(
      "SELECT * FROM parent_wakes WHERE parent_thread_id = ? AND state IN ('planned', 'dispatched')",
      [parentThreadId],
    )) ?? null
  );
}

/** The newest wake held for Morgan to deliver or dismiss. */
export function heldWakeOf(store: Store, parentThreadId: string): Promise<WakeRow | undefined> {
  return store.get<WakeRow>(
    "SELECT * FROM parent_wakes WHERE parent_thread_id = ? AND state = 'held' ORDER BY generation DESC LIMIT 1",
    [parentThreadId],
  );
}

function setWake(tx: Tx, w: WakeRow, patch: Partial<WakeRow>, at: string): void {
  if (w.state === "held" || patch.state === "held") touchDesk(tx, w.parent_thread_id);
  tx.write(
    updateRows("parent_wakes", { ...patch, updated_at: at }, { id: w.id, state: w.state }, 1),
  );
}

const now = (ctx: DelegationCtx) => new Date(ctx.core.ports.clock.now()).toISOString();

/**
 * §4.1 step 3: claim every pending task the policy allows into a new wake; after a restart
 * (`held`), into the one the parent already has held, so Deliver sends all of them. Lane only.
 */
export async function plan(
  ctx: DelegationCtx,
  parentThreadId: string,
  held: boolean,
): Promise<string | null> {
  const open = await openWake(ctx, parentThreadId);
  // Results wait for the next generation; requests join a wake that hasn't gone out yet.
  if (open) return held || open.state !== "planned" ? null : addRequests(ctx, open);
  const pending = await loadTasks(
    ctx.core.store,
    "parent_thread_id = ? AND delivery = 'pending' ORDER BY ended_at",
    [parentThreadId],
  );
  const running = (await activeTurn(ctx, parentThreadId)) !== null;
  const claimed =
    choose(
      pending.map((t) => ({ id: t.id, wakePolicy: t.wakePolicy })),
      false,
      running,
    ) ?? [];
  const followUps = await pendingFollowUps(ctx.core.store, parentThreadId);
  // Requests are never held (after a restart there are none: recovery closed them).
  const requests = held ? [] : await pendingRoutes(ctx.core.store, parentThreadId);
  if (claimed.length === 0 && followUps.length === 0 && requests.length === 0) return null;
  const at = now(ctx);
  const tx = new Tx();
  const kept = held ? await heldWakeOf(ctx.core.store, parentThreadId) : undefined;
  const id = kept?.id ?? ctx.core.ports.ids.next("ItemId"); // the wake's id is its message's id (§3.3)
  const carries = {
    task_ids: JSON.stringify([...(kept ? ids(kept) : []), ...claimed]),
    follow_up_ids: JSON.stringify([
      ...(kept ? followUpIdsOf(kept) : []),
      ...followUps.map((f) => f.id),
    ]),
  };
  if (kept) setWake(tx, kept, carries, at);
  else {
    const gen = await ctx.core.store.get<{ g: number }>(
      "SELECT coalesce(max(generation), 0) AS g FROM parent_wakes WHERE parent_thread_id = ?",
      [parentThreadId],
    );
    tx.write(
      insertRow("parent_wakes", {
        id,
        parent_thread_id: parentThreadId,
        generation: Number(gen?.g ?? 0) + 1,
        ...carries,
        request_ids: JSON.stringify(requests.map((r) => r.request_id)),
        state: held ? "held" : "planned",
        via: "new_run",
        created_at: at,
        updated_at: at,
      }),
    );
    if (held) touchDesk(tx, parentThreadId);
  }
  for (const t of pending.filter((p) => claimed.includes(p.id))) {
    updateTask(tx, t, { ...t, delivery: "claimed", wakeId: id });
  }
  claimFollowUps(tx, followUps, id);
  claimRoutes(tx, requests, id);
  await commit(ctx, tx);
  return held ? null : id;
}

/** Pending requests join the planned wake; returns its id so it's routed again (maybe steered). */
async function addRequests(ctx: DelegationCtx, w: WakeRow): Promise<string | null> {
  const requests = await pendingRoutes(ctx.core.store, w.parent_thread_id);
  if (requests.length === 0) return null;
  const tx = new Tx();
  const all = [...requestIdsOf(w), ...requests.map((r) => r.request_id)];
  setWake(tx, w, { request_ids: JSON.stringify(all) }, now(ctx));
  claimRoutes(tx, requests, w.id);
  await commit(ctx, tx);
  return w.id;
}

export type Route =
  | { kind: "none" }
  | { kind: "steer"; wake: WakeRow; text: string; turnId: TurnId }
  | { kind: "newRun"; wake: WakeRow; text: string };

/** §4.3: decides how a planned wake reaches the parent and marks it. Lane only, no provider I/O. */
export async function route(ctx: DelegationCtx, wakeId: string): Promise<Route> {
  const { store } = ctx.core;
  const w = await store.get<WakeRow>("SELECT * FROM parent_wakes WHERE id = ?", [wakeId]);
  if (w?.state !== "planned") return { kind: "none" };
  const parent = await loadThread(store, w.parent_thread_id);
  const tasks = await loadTasks(
    store,
    `id IN (${
      ids(w)
        .map(() => "?")
        .join(", ") || "''"
    })`,
    ids(w),
  );
  const followUps = await followUpsOfWake(store, w);
  const requests = await requestsBlock(ctx, requestIdsOf(w));
  const at = now(ctx);
  const tx = new Tx();
  const items = tasks.length + followUps.length + requests.live.length;
  if (!parent || parent.state === "archived" || items === 0) {
    setWake(tx, w, { state: "superseded" }, at);
    for (const t of tasks) updateTask(tx, t, { ...t, delivery: "disposed" });
    await settleWakeFollowUps(tx, store, w.id, "disposed", at);
    await commit(ctx, tx);
    await denyWakeRequests(ctx, w, "the parent thread is archived.");
    return { kind: "none" };
  }
  const text = [
    tasks.length ? wakeText(tasks, (t) => `${t.provider} · ${t.model}, ${t.access}`) : "",
    followUps.length ? await followUpWakeBlock(store, followUps) : "",
    requests.text,
  ]
    .filter(Boolean)
    .join("\n\n");
  const turn = await activeTurn(ctx, parent.id);
  if (turn) {
    const steerable =
      turn.status === "running" &&
      tasks.every((t) => t.wakePolicy === "always") &&
      midTurnSafe(ctx, parent);
    if (!steerable) return { kind: "none" }; // stays planned; delivered when the turn ends
    setWake(tx, w, { state: "dispatched", via: "steer", run_id: turn.id }, at);
    await commit(ctx, tx);
    return { kind: "steer", wake: { ...w, state: "dispatched" }, text, turnId: turn.id };
  }
  if (parent.hold) {
    // F14: results wait for Deliver or Dismiss on the Desk; requests are denied, never held.
    const onlyRequests = tasks.length + followUps.length === 0;
    setWake(
      tx,
      w,
      onlyRequests ? { state: "superseded" } : { state: "held", request_ids: "[]" },
      at,
    );
    await commit(ctx, tx);
    await denyWakeRequests(ctx, w, "the parent thread is held and can't take work.");
    return { kind: "none" };
  }
  return { kind: "newRun", wake: w, text };
}

/** The parent's live session steers inside the turn (`capabilities.steer.midTurnSafe`). */
function midTurnSafe(ctx: DelegationCtx, parent: Thread): boolean {
  return ctx.core.actor(parent.id).runner.midTurnSafe;
}

/**
 * A new parent run carrying the wake, which is `dispatched` in the commit that creates the run: a
 * crash can't leave it held as well. Returns its turn id, or null when the parent got busy. When the
 * run can't be made (its provider or account is gone), the wake is held for the user (F14).
 */
export async function startWakeRun(
  ctx: DelegationCtx,
  w: WakeRow,
  text: string,
): Promise<TurnId | null> {
  const actor = ctx.core.actor(w.parent_thread_id as Thread["id"]);
  const made = actor.step((s) => {
    const v = s.view;
    if (v.activeTurn || v.thread.hold || v.queue.length > 0 || v.thread.state !== "open")
      return null;
    const binding = resolveBinding(
      ctx.core.ports.providers,
      bindingInput(v.thread.binding),
      v.checkout,
    );
    const run = createTurnInStep(s, actor, { input: { text }, origin: "childWake", binding });
    setWake(s.tx, w, { state: "dispatched", via: "new_run", run_id: run.id }, s.at);
    return run.id;
  });
  try {
    return (await made).value;
  } catch (err) {
    if (!(err instanceof Halted)) await settleWake(ctx, w.id, "held");
    throw err;
  }
}

/**
 * After a restart (§4.6): results that waited, or were being steered into the parent's turn, wait
 * for Morgan. A run that carries its wake says itself what became of it, and requests expired.
 */
export async function holdWakes(ctx: DelegationCtx): Promise<void> {
  const open = await ctx.core.store.all<WakeRow>(
    "SELECT * FROM parent_wakes WHERE state IN ('planned', 'dispatched')",
  );
  const tx = new Tx();
  for (const w of open) {
    const carried = w.state === "dispatched" && w.via === "new_run";
    const state = carried ? "delivery_unknown" : hasResults(w) ? "held" : "superseded";
    setWake(tx, w, { state }, now(ctx));
  }
  await commit(ctx, tx);
}

/** Records how a dispatch went; `accepted` also for a steer the provider confirmed. */
export async function settleWake(
  ctx: DelegationCtx,
  wakeId: string,
  outcome: "accepted" | "back" | "held" | "deliveryUnknown",
): Promise<boolean> {
  const { store } = ctx.core;
  const w = await store.get<WakeRow>("SELECT * FROM parent_wakes WHERE id = ?", [wakeId]);
  if (!w) return false;
  const at = now(ctx);
  const tx = new Tx();
  switch (outcome) {
    case "back":
      if (w.state !== "dispatched") return false;
      setWake(tx, w, { state: "planned", run_id: null }, at);
      break;
    case "held":
      if (w.state !== "dispatched" && w.state !== "planned") return false;
      // Requests are never held, so a wake with nothing else is over.
      setWake(tx, w, { state: hasResults(w) ? "held" : "superseded" }, at);
      break;
    case "deliveryUnknown":
      if (w.state !== "dispatched") return false;
      setWake(tx, w, { state: "delivery_unknown" }, at);
      break;
    case "accepted": {
      if (w.state !== "dispatched") return false;
      setWake(tx, w, { state: "accepted" }, at);
      const tasks = await loadTasks(store, "wake_id = ? AND delivery = 'claimed'", [w.id]);
      for (const t of tasks) updateTask(tx, t, { ...t, delivery: "delivered" });
      await settleWakeFollowUps(tx, store, w.id, "delivered", at);
      break;
    }
  }
  await commit(ctx, tx);
  if (outcome === "accepted") await wakeAccepted(ctx, w);
  if (outcome === "held") await releaseHeldRequests(ctx, w);
  return true;
}

/** A held wake keeps its results for Morgan, but its requests are denied (never held). */
async function releaseHeldRequests(ctx: DelegationCtx, w: WakeRow): Promise<void> {
  if (requestIdsOf(w).length === 0) return;
  await denyWakeRequests(ctx, w, "the parent's wake couldn't start a run.");
}

/** §4.2: a task read by the parent leaves its planned wake; an empty wake is superseded. */
export async function dropFromWake(
  ctx: DelegationCtx,
  wakeId: string,
  taskId: string,
): Promise<void> {
  const w = await ctx.core.store.get<WakeRow>("SELECT * FROM parent_wakes WHERE id = ?", [wakeId]);
  if (w?.state !== "planned") return;
  const rest = ids(w).filter((t) => t !== taskId);
  const keep = rest.length > 0 || followUpIdsOf(w).length > 0 || requestIdsOf(w).length > 0;
  const tx = new Tx();
  setWake(tx, w, keep ? { task_ids: JSON.stringify(rest) } : { state: "superseded" }, now(ctx));
  await commit(ctx, tx);
}

/** Which wake a parent turn change concerns, and what it means for it. */
export async function onParentTurn(
  ctx: DelegationCtx,
  e: TurnChangedEvent,
): Promise<{ accept?: string; back?: string; held?: string; unknown?: string; deliver?: string }> {
  const { store } = ctx.core;
  const terminal = ["completed", "failed", "interrupted", "cancelled", "abandoned"].includes(
    e.status,
  );
  const w = await store.get<WakeRow>(
    "SELECT * FROM parent_wakes WHERE parent_thread_id = ? AND state IN ('planned', 'dispatched')",
    [e.threadId],
  );
  if (!w) return {};
  if (w.state === "dispatched" && w.run_id === e.turnId && w.via === "new_run") {
    if (e.delivery === "accepted") return { accept: w.id };
    if (e.delivery === "unknown") return { unknown: w.id };
    if (terminal && e.delivery === "notSent") return { held: w.id };
    return {};
  }
  if (w.state === "planned" && terminal) return { deliver: w.id };
  return {};
}
