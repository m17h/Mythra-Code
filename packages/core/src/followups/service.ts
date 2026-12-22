// The engine's follow-up machine (followups.md §4): conditions are evaluated in the engine, never
// in a UI. `finished` is checked when a watched thread's turn ends; `checksPassed` when its checks
// settle (and at a turn's end, for a project without checks); `afterDelay` arms a clock-port
// timer. A follow-up fires once (I-F1: the `waiting` → `fired` compare-and-set), and its wake is an
// ordinary send to the owner thread, so one found due during recovery is held for Morgan.
import type { FollowUpStatus } from "@mythra/protocol";
import { commit, ToolError } from "../delegation/context.ts";
import { TERMINAL_SQL } from "../delegation/tasks.ts";
import { EngineError, notFound } from "../engine/errors.ts";
import { LIVE_TURN_STATUSES, loadProject, loadThread } from "../engine/rows.ts";
import { Tx } from "../engine/tx.ts";
import {
  type ChecksVerdict,
  type ClaimingWake,
  checksPassedMet,
  dueMet,
  finishedMet,
  reduceFollowUp,
  type WatchedFacts,
} from "../lifecycle/follow-up.ts";
import type { FollowUpHost } from "./host.ts";
import { outcomeOf } from "./outcome.ts";
import { projectRunsChecks } from "./plan.ts";
import { type FollowUpRecord, loadFollowUp, loadFollowUps, updateFollowUp } from "./records.ts";
import { dropFollowUpFromWake } from "./wake-items.ts";

const TERMINAL_TURNS = ["completed", "failed", "interrupted", "cancelled", "abandoned"];

interface FactsRow {
  state: WatchedFacts["threadState"];
  live: number;
  queued: number;
  children: number;
  last: number | null;
  last_at: string | null;
}

/** The watched thread, and when its last run ended (`checksPassed` counts runs by time). */
type Facts = WatchedFacts & { lastEndedAt: string | null };

/** The watched thread in one read; a thread that's gone counts as archived. */
async function watchedFacts(h: FollowUpHost, threadId: string): Promise<Facts> {
  const r = await h.core.store.get<FactsRow>(
    `SELECT t.state AS state,
        EXISTS (SELECT 1 FROM turns WHERE thread_id = t.id AND status IN ${LIVE_TURN_STATUSES}) AS live,
        EXISTS (SELECT 1 FROM queue_entries WHERE thread_id = t.id
                  AND state IN ('pending', 'dispatching')) AS queued,
        (EXISTS (SELECT 1 FROM delegated_tasks WHERE parent_thread_id = t.id
                  AND status NOT IN ${TERMINAL_SQL})
         OR EXISTS (SELECT 1 FROM parent_wakes WHERE parent_thread_id = t.id
                  AND state IN ('planned', 'dispatched'))) AS children,
        (SELECT max(seq) FROM turns WHERE thread_id = t.id
                  AND status NOT IN ${LIVE_TURN_STATUSES}) AS last,
        (SELECT max(coalesce(ended_at, created_at)) FROM turns WHERE thread_id = t.id
                  AND status NOT IN ${LIVE_TURN_STATUSES}) AS last_at
       FROM threads t WHERE t.id = ?`,
    [threadId],
  );
  if (!r) {
    return {
      threadState: "archived",
      liveTurn: false,
      queuedWork: false,
      activeChildren: false,
      lastEndedSeq: null,
      lastEndedAt: null,
    };
  }
  return {
    threadState: r.state,
    liveTurn: Number(r.live) === 1,
    queuedWork: Number(r.queued) === 1,
    activeChildren: Number(r.children) === 1,
    lastEndedSeq: r.last === null ? null : Number(r.last),
    lastEndedAt: r.last_at,
  };
}

export class FollowUpService {
  readonly #h: FollowUpHost;
  readonly #timers = new Map<string, () => void>();
  #closed = false;

  constructor(host: FollowUpHost) {
    this.#h = host;
  }

  #now(): number {
    return this.#h.core.ports.clock.now();
  }

  // ── conditions (lane) ─────────────────────────────────────────────────────────────────────

  /** A turn changed somewhere: follow-ups watching that thread may fire now. */
  async onTurnChanged(threadId: string, status: string): Promise<void> {
    if (!TERMINAL_TURNS.includes(status)) return;
    await this.evaluate(threadId, false);
  }

  /**
   * The checks feature reports that a thread's checks settled after a run or a `checks.run`
   * (followups.md §4.3): `passed` when every approved check has a passing result for the tree it
   * checked. Waiting `checksPassed` follow-ups on it fire if the thread has finished; a failure
   * leaves them waiting for a later pass. Lane.
   */
  async checksSettled(threadId: string, passed: boolean): Promise<void> {
    await this.evaluate(threadId, false, passed ? "passed" : "failed");
  }

  /**
   * Fires every waiting `finished` or `checksPassed` follow-up on `threadId` whose condition holds.
   * `checks` is the verdict of a check set that just settled; without one, `checksPassed` fires
   * only when the project can't run checks (it falls back to `finished`) or the thread won't run again.
   */
  async evaluate(
    threadId: string,
    late: boolean,
    checks: ChecksVerdict | null = null,
  ): Promise<void> {
    const waiting = await loadFollowUps(
      this.#h.core.store,
      "thread_id = ? AND status = 'waiting' AND condition IN ('finished', 'checks_passed')",
      [threadId],
    );
    if (waiting.length === 0) return;
    const facts = await watchedFacts(this.#h, threadId);
    // Without a settled set: none to wait for when the project can't run checks (read once).
    let verdict: ChecksVerdict | null | undefined = checks ?? undefined;
    for (const f of waiting) {
      if (f.when === "finished") {
        if (finishedMet(f.afterTurnSeq ?? 0, facts)) await this.#fire(f, late);
        continue;
      }
      if (verdict === undefined) {
        verdict = (await this.#runsChecks(threadId)) ? null : "noChecks";
      }
      const endedSince = facts.lastEndedAt !== null && facts.lastEndedAt >= f.createdAt;
      if (checksPassedMet(endedSince, facts, verdict)) await this.#fire(f, late);
    }
  }

  async #runsChecks(threadId: string): Promise<boolean> {
    const { store } = this.#h.core;
    const thread = await loadThread(store, threadId);
    const project = thread && (await loadProject(store, thread.projectId));
    if (!thread || !project) return false;
    return projectRunsChecks(store, project, thread.taskId);
  }

  /** FU2: once, compare-and-set on `rev`; the outcome is the watched thread right now. */
  async #fire(f: FollowUpRecord, found: boolean): Promise<void> {
    const late = found || this.#h.recovering;
    const r = reduceFollowUp(f, { type: "conditionMet", late });
    if (!r.ok) return;
    const outcome = await outcomeOf(this.#h.core.store, f.threadId);
    const tx = new Tx();
    updateFollowUp(tx, f, {
      ...f,
      ...r.state,
      firedAt: new Date(this.#now()).toISOString(),
      ...(late ? { firedLate: true } : {}),
      outcome,
    });
    await commit(this.#h, tx);
    this.#disarm(f.id);
    for (const e of r.effects) if (e.type === "planWake") this.#h.planWake(f.ownerThreadId, e.held);
  }

  // ── timers ────────────────────────────────────────────────────────────────────────────────

  /** Arms the `afterDelay` timer of a waiting follow-up. Not during recovery (see `recover`). */
  arm(f: FollowUpRecord): void {
    if (this.#closed || f.when !== "afterDelay" || f.status !== "waiting" || !f.dueAt) return;
    this.#disarm(f.id);
    const ms = Math.max(0, Date.parse(f.dueAt) - this.#now());
    const cancel = this.#h.core.ports.clock.setTimer(ms, () => {
      this.#timers.delete(f.id);
      this.#h.post("follow-up due", () => this.#due(f.id));
    });
    this.#timers.set(f.id, cancel);
  }

  #disarm(id: string): void {
    this.#timers.get(id)?.();
    this.#timers.delete(id);
  }

  async #due(id: string): Promise<void> {
    if (this.#closed) return;
    const f = await loadFollowUp(this.#h.core.store, id);
    if (f?.status !== "waiting" || !f.dueAt) return;
    if (dueMet(Date.parse(f.dueAt), this.#now())) await this.#fire(f, false);
    else this.arm(f); // a timer that ran early (clock adjusted): wait the rest
  }

  /** Armed timers: work that keeps the engine from idling out. */
  activeWork(): number {
    return this.#timers.size;
  }

  // ── engine restart (followups.md §4.4) ────────────────────────────────────────────────────

  /**
   * Recovery, on the lane: whatever came due while the engine was down fires now, late, and its
   * wake is held for Morgan (nothing is sent on its own after a restart).
   */
  async recoverFired(): Promise<void> {
    const waiting = await loadFollowUps(this.#h.core.store, "status = 'waiting'", []);
    const now = this.#now();
    const watched = new Set<string>();
    for (const f of waiting) {
      if (f.when === "afterDelay" && f.dueAt && dueMet(Date.parse(f.dueAt), now)) {
        await this.#fire(f, true);
      } else if (f.when !== "afterDelay") watched.add(f.threadId);
    }
    for (const threadId of watched) await this.evaluate(threadId, true);
  }

  /** After recovery: timers for the follow-ups still waiting. */
  async armAll(): Promise<void> {
    const waiting = await loadFollowUps(
      this.#h.core.store,
      "status = 'waiting' AND condition = 'after_delay'",
      [],
    );
    for (const f of waiting) this.arm(f);
  }

  close(): void {
    this.#closed = true;
    for (const cancel of this.#timers.values()) cancel();
    this.#timers.clear();
  }

  // ── cancel (FU6) ──────────────────────────────────────────────────────────────────────────

  /** Lane. An agent may cancel only its own; Morgan any. Returns the cancelled record. */
  async cancel(
    id: string,
    by: "agent" | "user",
    o: { ownerThreadId?: string; expectRev?: number | undefined } = {},
  ): Promise<FollowUpRecord> {
    const { store } = this.#h.core;
    const f = await loadFollowUp(store, id);
    if (!f || (o.ownerThreadId !== undefined && f.ownerThreadId !== o.ownerThreadId)) {
      if (by === "agent") throw new ToolError("not_found", `This thread has no follow-up ${id}.`);
      throw notFound("followUp", id);
    }
    if (o.expectRev !== undefined && o.expectRev !== f.rev) {
      throw new EngineError(
        "REVISION_CONFLICT",
        `expected revision ${o.expectRev}, it is ${f.rev}`,
      );
    }
    if (f.status === "cancelled") return f;
    const w = f.wakeId
      ? await store.get<{
          id: string;
          state: string;
          task_ids: string;
          follow_up_ids: string;
          request_ids: string;
        }>(
          "SELECT id, state, task_ids, follow_up_ids, request_ids FROM parent_wakes WHERE id = ?",
          [f.wakeId],
        )
      : undefined;
    const wake: ClaimingWake = w
      ? w.state === "planned" || w.state === "dispatched" || w.state === "held"
        ? w.state
        : "other"
      : null;
    const r = reduceFollowUp(f, { type: "cancel", by, wake });
    if (!r.ok) {
      const msg = `Follow-up ${id} is ${f.status} and its result is already on its way.`;
      if (by === "agent") throw new ToolError("invalid_state", msg);
      throw new EngineError("INVALID_STATE", msg);
    }
    const at = new Date(this.#now()).toISOString();
    const tx = new Tx();
    const next = updateFollowUp(tx, f, {
      ...f,
      ...r.state,
      cancelledBy: by,
      endedAt: at,
      wakeId: f.wakeId,
    });
    let superseded = false;
    for (const e of r.effects) {
      if (e.type === "dropFromWake" && w) superseded = dropFollowUpFromWake(tx, w, f.id, at);
    }
    await commit(this.#h, tx);
    this.#disarm(f.id);
    // A planned wake left empty is gone; anything else pending gets a fresh one.
    if (superseded && w?.state === "planned") this.#h.planWake(f.ownerThreadId, false);
    return next;
  }

  // ── listing ───────────────────────────────────────────────────────────────────────────────

  list(o: {
    ownerThreadId?: string;
    projectId?: string;
    statuses?: readonly FollowUpStatus[];
    limit: number;
  }): Promise<FollowUpRecord[]> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (o.ownerThreadId) {
      where.push("owner_thread_id = ?");
      params.push(o.ownerThreadId);
    }
    if (o.projectId) {
      where.push("project_id = ?");
      params.push(o.projectId);
    }
    if (o.statuses?.length) {
      where.push(`status IN (${o.statuses.map(() => "?").join(", ")})`);
      params.push(...o.statuses);
    }
    params.push(o.limit);
    return loadFollowUps(
      this.#h.core.store,
      `${where.length ? where.join(" AND ") : "1"} ORDER BY created_at DESC, id LIMIT ?`,
      params,
    );
  }
}
