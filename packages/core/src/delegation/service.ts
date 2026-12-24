// The engine's managed sub-agents (subagents.md, PLAN M3.11): the DelegationPort the turn machine
// calls, the `child.*` commands the UI sends, and the lane that serializes every task and wake
// write. Hooks arrive after commit and post work to the lane; provider I/O (a steer) happens off
// the lane, and its outcome comes back as another lane task.
import type {
  FollowUpStatus,
  QueryName,
  Request,
  RequestAnswer,
  RequestId,
  ThreadId,
  TurnId,
} from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { EngineError, notFound } from "../engine/errors.ts";
import type {
  CommandCall,
  DelegationPort,
  SlotAsk,
  TurnChangedEvent,
  TurnEndedEvent,
} from "../engine/ports.ts";
import { answerInStep } from "../engine/requests.ts";
import { parseDocs } from "../engine/rows.ts";
import type { SteerOutcome } from "../engine/steer.ts";
import { Tx } from "../engine/tx.ts";
import { toFollowUp } from "../followups/records.ts";
import { FollowUpService } from "../followups/service.ts";
import { isChildTerminal } from "../lifecycle/child-task.ts";
import {
  childRunEnded,
  deadlinePassed,
  markSeen,
  parentRunEnded,
  routeOpened,
} from "./child-requests.ts";
import { commit, type DelegationCtx, ToolError } from "./context.ts";
import { heldWake } from "./held.ts";
import { owedParents, recoverTasks } from "./recover.ts";
import { routedRequests } from "./routed-list.ts";
import {
  acknowledge,
  applyTaskEvents,
  cancelTask,
  type FollowUps,
  onChildTurn,
  onStop,
  setSlotWait,
} from "./settle.ts";
import { AgentSlots } from "./slots.ts";
import { loadTask, loadTasks, type TaskRecord, updateTask } from "./tasks.ts";
import {
  dropFromWake,
  onParentTurn,
  openWake,
  plan,
  type Route,
  route,
  settleWake,
  startWakeRun,
  type WakeRow,
} from "./wakes.ts";

const TERMINAL: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "abandoned",
]);

export class Delegation implements DelegationPort, DelegationCtx, FollowUps {
  readonly core: EngineCore;
  /** Follow-ups on launched threads (followups.md); they share this lane and its wakes. */
  readonly followUps: FollowUpService;
  /** How many sub-agents work at once (I6). */
  readonly slots: AgentSlots;
  readonly #waiters = new Map<string, Set<() => void>>();
  /** Answer-window timers of routed child requests (decisions/0006); in memory, like the requests. */
  readonly #deadlines = new Map<string, () => void>();
  /** While the engine recovers, every wake is planned held (I-C5). */
  #recovering = true;

  constructor(core: EngineCore) {
    this.core = core;
    this.followUps = new FollowUpService(this);
    this.slots = new AgentSlots(core, (threadId, limit) =>
      this.post("slot wait", () => setSlotWait(this, threadId, limit)),
    );
  }

  // ── lane ────────────────────────────────────────────────────────────────────────────────────

  /** Runs `fn` on the global lane; failures are logged, never retried. */
  post(what: string, fn: () => Promise<unknown>): void {
    this.core.global.run(fn).catch((err) => {
      if ((err as Error)?.name !== "Halted") this.core.log(`delegation: ${what} failed`, err);
    });
  }

  lane<T>(fn: () => Promise<T>): Promise<T> {
    return this.core.global.run(fn);
  }

  changed(taskIds: readonly string[]): void {
    for (const id of taskIds) for (const w of this.#waiters.get(id) ?? []) w();
  }

  /** Resolves when the task's row changes, after `ms`, or on abort; never throws. */
  waitChange(taskId: string, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((done) => {
      const set = this.#waiters.get(taskId) ?? new Set();
      this.#waiters.set(taskId, set);
      const finish = () => {
        set.delete(finish);
        if (set.size === 0) this.#waiters.delete(taskId);
        cancel();
        signal?.removeEventListener("abort", finish);
        done();
      };
      const cancel = this.core.ports.clock.setTimer(ms, finish);
      set.add(finish);
      signal?.addEventListener("abort", finish, { once: true });
      if (signal?.aborted) finish();
    });
  }

  get recovering(): boolean {
    return this.#recovering;
  }

  // ── follow-ups (called on the lane; they queue behind the current lane task) ───────────────

  planWake(parentThreadId: string, held: boolean): void {
    const asHeld = held || this.#recovering;
    this.post("plan wake", async () => {
      const id = await plan(this, parentThreadId, asHeld);
      if (id) this.deliver(id);
    });
  }

  deliver(wakeId: string): void {
    this.post("deliver wake", async () => this.#dispatch(await route(this, wakeId)));
  }

  async ackWake(wakeId: string, taskId: string): Promise<void> {
    await dropFromWake(this, wakeId, taskId);
    const w = await this.core.store.get<WakeRow>("SELECT * FROM parent_wakes WHERE id = ?", [
      wakeId,
    ]);
    if (w?.state === "superseded") this.planWake(w.parent_thread_id, false);
  }

  async #dispatch(r: Route): Promise<void> {
    if (r.kind === "newRun") await startWakeRun(this, r.wake, r.text);
    if (r.kind === "steer") void this.#steer(r);
  }

  /** The steer is provider I/O: off the lane. Its outcome is recorded on the lane. */
  async #steer(r: Extract<Route, { kind: "steer" }>): Promise<void> {
    const actor = this.core.actor(r.wake.parent_thread_id as ThreadId);
    let outcome: SteerOutcome = "refused";
    try {
      const placed = await actor.step((s) => {
        const t = s.view.activeTurn;
        if (t?.id !== r.turnId || t.status !== "running") return false;
        s.addItem({
          type: "user",
          turnId: t.id,
          text: r.text,
          attachments: [],
          origin: "childWake",
        });
        return true;
      });
      if (placed.value) outcome = await actor.runner.steerOutcome({ text: r.text });
    } catch (err) {
      this.core.log("delegation: wake steer failed", err);
    }
    this.post("steer outcome", async () => {
      if (outcome !== "refused") {
        // Never confirmed: the agent may have it, so only the user sends it again (I-D2).
        await settleWake(this, r.wake.id, outcome === "accepted" ? "accepted" : "held");
        this.planWake(r.wake.parent_thread_id, false);
      } else if (await settleWake(this, r.wake.id, "back")) {
        // Back to planned: delivered as a new run once the parent's turn ends (or now, if it has).
        this.deliver(r.wake.id);
      }
    });
  }

  // ── DelegationPort ──────────────────────────────────────────────────────────────────────────

  agentSlot(a: SlotAsk): boolean {
    return this.slots.ask(a);
  }

  agentSlotFree(turnId: TurnId): void {
    this.slots.free(turnId);
  }

  turnChanged(e: TurnChangedEvent): void {
    // An unresolved run's process is gone: it isn't at work any more.
    if (e.isChild && (TERMINAL.has(e.status) || e.status === "unresolved")) {
      this.slots.free(e.turnId);
    }
    this.post("turn changed", async () => {
      const over = TERMINAL.has(e.status);
      // The restart ended this turn: `recover` settles its task, requests and wakes.
      const lost = over && this.#recovering;
      if (e.isChild && !lost) await onChildTurn(this, this, e);
      const w = await onParentTurn(this, e);
      if (w.accept && (await settleWake(this, w.accept, "accepted"))) {
        this.planWake(e.threadId, false);
      }
      if (w.unknown) await settleWake(this, w.unknown, "deliveryUnknown");
      if (w.held) await settleWake(this, w.held, "held");
      if (over && !lost) {
        if (e.isChild) await childRunEnded(this, e.threadId);
        await parentRunEnded(this, e.threadId, e.turnId, e.status);
      }
      if (w.deliver && !lost) this.deliver(w.deliver);
      await this.followUps.onTurnChanged(e.threadId, e.status);
    });
  }

  queueCleared(threadId: ThreadId): void {
    this.post("queue cleared", async () => {
      const w = await openWake(this, threadId);
      if (w?.state === "planned") this.deliver(w.id);
    });
  }

  checksSettled(e: { threadId: ThreadId; passed: boolean }): void {
    this.post("checks settled", () => this.followUps.checksSettled(e.threadId, e.passed));
  }

  childTurnEnded(_e: TurnEndedEvent): void {
    // `turnChanged` carries the terminal status too; nothing more to do here.
  }

  cascadeStop(e: { threadId: ThreadId; turnId: TurnId }): void {
    this.post("cascade stop", () => onStop(this, this, e.threadId));
  }

  /** R9: a child's request goes to its parent agent, within a bounded answer window. */
  childRequestOpened(e: { requestId: RequestId; childThreadId: ThreadId }): void {
    this.post("child request", async () => {
      const r = await routeOpened(this, e);
      if (!r) return;
      const cancel = this.core.ports.clock.setTimer(r.deadlineMs, () => {
        this.#deadlines.delete(e.requestId);
        this.post("request deadline", () => deadlinePassed(this, e.requestId));
      });
      this.#deadlines.set(e.requestId, cancel);
      this.planWake(r.parentThreadId, false);
    });
  }

  /** The parent read these requests in a tool result during `runId` (no wake repeats them). */
  requestsSeen(requestIds: readonly string[], runId: string): Promise<void> {
    return this.lane(() => markSeen(this, requestIds, runId));
  }

  launchAnswered(e: { requestId: RequestId; answer: RequestAnswer }): void {
    if (e.answer.kind !== "childLaunch") return;
    const approved = e.answer.approve;
    this.post("launch answer", async () => {
      const [task] = await loadTasks(this.core.store, "launch_request_id = ?", [e.requestId]);
      if (task) await applyTaskEvents(this, this, task, [{ type: "launchDecision", approved }]);
    });
  }

  /** `child.*` commands. They run on the global lane already (the bus's `onGlobal`). */
  async command(call: CommandCall, _tx: Tx): Promise<unknown> {
    const a = call.args as Record<string, string>;
    switch (call.method) {
      case "child.cancel": {
        const task = await loadTask(this.core.store, a.childTaskId ?? "");
        if (!task) throw notFound("childTask", a.childTaskId ?? "");
        // Morgan's Stop: no ceiling check, and the parent is woken with the outcome (§5.3).
        await cancelTask(this, this, task, "userStop");
        return {};
      }
      case "child.approveAllFromRun":
        return { approved: await this.#approveAll(call, a.parentTurnId as TurnId) };
      case "child.deliverHeld":
        return heldWake(this, a.parentThreadId ?? "", "deliver", (r) => this.#dispatch(r));
      case "child.dismissHeld":
        return heldWake(this, a.parentThreadId ?? "", "dismiss", (r) => this.#dispatch(r));
      case "followUp.cancel":
        // Morgan's cancel (FU6): any follow-up, at any state before its wake goes out.
        await this.followUps.cancel(a.followUpId ?? "", "user", { expectRev: call.expectRev });
        return {};
      default:
        throw new EngineError("CAPABILITY_UNSUPPORTED", `${call.method} isn't supported`);
    }
  }

  async #approveAll(call: CommandCall, parentTurnId: TurnId): Promise<number> {
    const reqs = parseDocs<Request>(
      await this.core.store.all(
        "SELECT doc FROM requests WHERE turn_id = ? AND kind = 'childLaunch' AND state = 'open'",
        [parentTurnId],
      ),
    );
    let n = 0;
    for (const r of reqs) {
      const actor = this.core.actor(r.threadId);
      await actor.step((s) =>
        answerInStep(s, actor, call.principal, r.id, r.rev, { kind: "childLaunch", approve: true }),
      );
      n++;
    }
    return n;
  }

  // ── engine restart (subagents.md §4.6, I-C5) ────────────────────────────────────────────────

  /** Tasks follow what became of their turns, and every result waits for the user (recover.ts). */
  async recover(): Promise<void> {
    await this.lane(async () => {
      await recoverTasks(this, this);
      // Follow-ups that came due while the engine was down fire now; their wakes are held.
      await this.followUps.recoverFired();
      for (const p of await owedParents(this)) this.planWake(p, true);
    });
    // The wakes planned above are already queued behind that pass.
    await this.core.global.idle();
    this.#recovering = false;
    await this.lane(() => this.followUps.armAll());
  }

  /** `followUp.list` and `child.requests` (protocol.md §4.4). */
  async query(method: QueryName, params: unknown): Promise<unknown> {
    if (method === "child.requests") {
      const p = params as { threadId: string; limit?: number };
      return { requests: await routedRequests(this.core.store, p.threadId, p.limit ?? 200) };
    }
    if (method !== "followUp.list") throw new EngineError("CAPABILITY_UNSUPPORTED", method);
    const p = params as { projectId?: string; statuses?: FollowUpStatus[]; limit?: number };
    const rows = await this.followUps.list({
      ...(p.projectId ? { projectId: p.projectId } : {}),
      ...(p.statuses ? { statuses: p.statuses } : {}),
      limit: p.limit ?? 100,
    });
    return { followUps: rows.map(toFollowUp) };
  }

  async close(): Promise<void> {
    this.followUps.close();
    this.slots.close();
    for (const cancel of this.#deadlines.values()) cancel();
    this.#deadlines.clear();
  }

  // ── helpers the agent tools use ─────────────────────────────────────────────────────────────

  /** Reads a task the caller started; anything else is outside its subtree (F20). */
  async ownTask(parentThreadId: string, taskId: string): Promise<TaskRecord> {
    const t = await loadTask(this.core.store, taskId);
    if (!t || t.parentThreadId !== parentThreadId) {
      throw new ToolError("not_found", `No task ${taskId} was started by this thread.`);
    }
    return t;
  }

  /** Sets the wake policy while a blocking wait is active (§4.4), then restores it and replans. */
  async withWait<T>(task: TaskRecord, fn: () => Promise<T>): Promise<T> {
    await this.lane(async () => {
      const cur = await loadTask(this.core.store, task.id);
      if (cur && cur.wakePolicy !== "whenIdle" && !isChildTerminal(cur.status)) {
        const tx = new Tx();
        updateTask(tx, cur, { ...cur, wakePolicy: "whenIdle" });
        await commit(this, tx);
      }
    });
    try {
      return await fn();
    } finally {
      // Runs even when the MCP request was aborted (HTTP disconnect or Stop).
      this.post("end wait", async () => {
        const cur = await loadTask(this.core.store, task.id);
        if (!cur || cur.wakePolicy === "always") return;
        const tx = new Tx();
        updateTask(tx, cur, { ...cur, wakePolicy: "always" });
        await commit(this, tx);
        if (cur.delivery === "pending") this.planWake(cur.parentThreadId, false);
      });
    }
  }

  acknowledge(task: TaskRecord): Promise<TaskRecord> {
    return this.lane(async () => {
      const cur = (await loadTask(this.core.store, task.id)) ?? task;
      return acknowledge(this, this, cur);
    });
  }
}
