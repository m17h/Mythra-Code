// The engine side of the `/mcp` agent tools (subagents.md §2.3, PLAN M3.5 `mythra_report`). The
// HTTP endpoint (apps/engine/src/mcp) resolves a bearer token to an AgentCaller and calls these.
// Each call runs once: nothing here retries a write, and a retried `clientRequestId` returns the
// stored outcome instead of acting again (F7).
import type { AgentReport, ThreadId, TurnId } from "@mythra/protocol";
import {
  type AskArgs,
  type AskOutcome,
  accessToMcp,
  type DelegateArgs,
  type DelegateTargets,
  type DelegateTargetsArgs,
  type ReportArgs,
  type RequestAnswerArgs,
  type ShowArgs,
  type TaskCancelArgs,
  type TaskCancelOutcome,
  type TaskStatusArgs,
  type TaskView,
  type ThreadFindArgs,
  type ThreadFindOutcome,
  type ThreadReadArgs,
  type ThreadReadOutcome,
  type ThreadSendArgs,
  type ThreadSendOutcome,
} from "@mythra/protocol/mcp";
import { freshBinding } from "../engine/binding.ts";
import { loadProject, loadThread } from "../engine/rows.ts";
import { Tx } from "../engine/tx.ts";
import { createFollowUpApi, type FollowUpApi, sendToLaunched } from "../followups/agent.ts";
import { launchedBy } from "../followups/records.ts";
import { isChildTerminal } from "../lifecycle/child-task.ts";
import { canonicalJson, sha256Hex } from "../store/hash.ts";
import { type Shown, show } from "../visuals/show.ts";
import { type PreparedAnswer, prepareAnswer } from "./answer.ts";
import { ask } from "./ask.ts";
import { closeRoute } from "./child-requests.ts";
import { type AgentCaller, activeTurn, commit, requireRun, ToolError } from "./context.ts";
import { touchDesk } from "./desk-refresh.ts";
import { findThreads } from "./find.ts";
import { delegate, taskIdFor } from "./launch.ts";
import { limitsFor } from "./profile.ts";
import { inSubtree, readThread, showsFinalMessage, threadIdIn } from "./read.ts";
import { queuedText, taskView } from "./results.ts";
import { createRunGate, type RunGate, type RunGateAsk } from "./run-gate.ts";
import { checkCeiling, type SendStep, sendToRunning, startIfIdle } from "./send.ts";
import type { Delegation } from "./service.ts";
import { cancelByAgent, viewFacts } from "./settle.ts";
import { atOnceIn } from "./slots.ts";
import { listTargets, refuseOverBudget } from "./targets.ts";
import { insertTask, latestTaskOf, loadTasks, type TaskRecord } from "./tasks.ts";

const MAX_WAIT = 45_000;

export interface AgentApi extends FollowUpApi {
  targets(c: AgentCaller, a: DelegateTargetsArgs): Promise<DelegateTargets>;
  delegate(
    c: AgentCaller,
    a: DelegateArgs,
    o: { callId: string; signal?: AbortSignal },
  ): Promise<TaskView>;
  taskStatus(c: AgentCaller, a: TaskStatusArgs, signal?: AbortSignal): Promise<TaskView>;
  taskCancel(c: AgentCaller, a: TaskCancelArgs): Promise<TaskCancelOutcome>;
  threadSend(c: AgentCaller, a: ThreadSendArgs, o: { callId: string }): Promise<ThreadSendOutcome>;
  threadRead(c: AgentCaller, a: ThreadReadArgs): Promise<ThreadReadOutcome>;
  /** mythra_thread_find: the user's threads, for a top-level agent. */
  threadFind(c: AgentCaller, a: ThreadFindArgs): Promise<ThreadFindOutcome>;
  report(c: AgentCaller, a: ReportArgs): Promise<{ recorded: true; report: AgentReport }>;
  /** mythra_show: a visual or image on the caller's running turn (decisions/0007). */
  show(c: AgentCaller, a: ShowArgs): Promise<Shown>;
  /** mythra_ask: asks, or keeps waiting for an answer; waits at most 45 s. */
  ask(c: AgentCaller, a: AskArgs, signal?: AbortSignal): Promise<AskOutcome>;
  /** Whether the agent may use the Run button now; asks the user when it must, at most 45 s. */
  runGate(c: AgentCaller, a: RunGateAsk, signal?: AbortSignal): Promise<RunGate>;
  /** Tells the user, in the thread, that this agent changed the project's Run commands. */
  runCommandsChanged(c: AgentCaller, text: string): Promise<void>;
  /** The caller's running turn, or `parent_not_active` (for tools that dispatch commands). */
  activeRun(c: AgentCaller): Promise<{ turnId: TurnId }>;
  /** mythra_request_answer, checked before `/mcp` dispatches `request.answer` (decisions/0006). */
  prepareAnswer(c: AgentCaller, a: RequestAnswerArgs): Promise<PreparedAnswer>;
  /** The parent's answer was claimed: its route closes. */
  requestAnswered(requestId: string): Promise<void>;
}

export function createAgentApi(d: Delegation): AgentApi {
  /** The task as its parent sees it; open requests shown to the parent count as delivered. */
  const view = async (t: TaskRecord, waitTimedOut = false) => {
    const facts = await viewFacts(d, t);
    const run = facts.requests.length ? await activeTurn(d, t.parentThreadId) : null;
    if (run?.status === "running") {
      await d.requestsSeen(
        facts.requests.map((r) => r.requestId),
        run.id,
      );
    }
    const waitsFor = t.status === "queued" ? await d.slots.waitOf(t.childThreadId) : null;
    return taskView(t, { ...facts, waitTimedOut, waitsFor });
  };

  /** Waits for a terminal status, a pending question/approval, or the timeout (§4.4). */
  async function wait(t: TaskRecord, ms: number, signal?: AbortSignal): Promise<TaskView> {
    const end = d.core.ports.clock.now() + Math.min(ms, MAX_WAIT);
    return d.withWait(t, async () => {
      for (;;) {
        const cur = (await d.ownTask(t.parentThreadId, t.id)) ?? t;
        const v = await view(cur);
        const settled =
          isChildTerminal(cur.status) ||
          v.status === "blocked" ||
          v.status === "awaiting_launch_approval";
        if (settled) {
          if (isChildTerminal(cur.status)) await d.acknowledge(cur);
          return v;
        }
        const left = end - d.core.ports.clock.now();
        if (left <= 0 || signal?.aborted) return { ...v, waitTimedOut: true };
        await d.waitChange(t.id, left, signal);
      }
    });
  }

  return {
    ...createFollowUpApi(d),

    async targets(c, a) {
      const thread = await loadThread(d.core.store, c.threadId);
      const project = thread && (await loadProject(d.core.store, thread.projectId));
      const limits = await limitsFor(d.core.ports.agentConfig, project?.id ?? "");
      const turn = await activeTurn(d, c.threadId);
      const atOnce = await atOnceIn(d.core, project?.id ?? "");
      const launched = turn ? await loadTasks(d.core.store, "parent_run_id = ?", [turn.id]) : [];
      return {
        providers: await listTargets(d.core, a.search, limits),
        limits: {
          depth: c.depth,
          maxDepth: Math.min(c.maxDepth, limits.maxDepth),
          activeChildren: d.slots.working(c.threadId),
          maxActiveChildren: atOnce.perThread,
          queuedChildren: d.slots.waiting(c.threadId),
          activeOnMachine: d.slots.working(),
          maxOnMachine: atOnce.machine,
          launchesThisRun: launched.length,
          maxLaunchesPerRun: limits.maxLaunchesPerRun,
        },
        yourCeiling: accessToMcp(c.ceiling),
      };
    },

    async delegate(c, a, o) {
      const task = await d.lane(() => delegate(d, c, a, o.callId));
      if (a.mode === "wait") return wait(task, a.waitMs, o.signal);
      return view(task);
    },

    async taskStatus(c, a, signal) {
      const task = await d.ownTask(c.threadId, a.taskId);
      if (a.waitMs > 0) return wait(task, a.waitMs, signal);
      const v = await view(task);
      if (isChildTerminal(task.status)) await d.acknowledge(task);
      return v;
    },

    async taskCancel(c, a) {
      await requireRun(d, c);
      const task = await d.ownTask(c.threadId, a.taskId);
      const after = await d.lane(() => cancelByAgent(d, d, task, c.ceiling));
      if (isChildTerminal(after.status)) {
        const s = after.status === "launchDenied" ? "launch_denied" : after.status;
        return { taskId: after.id, status: s as TaskCancelOutcome["status"] };
      }
      return { taskId: after.id, status: "cancel_requested" };
    },

    async threadSend(c, a, o) {
      const r = await d.lane(() => send(d, c, a, o.callId));
      if (!("steer" in r)) {
        const wait = r.taskId ? await d.slots.waitOf(r.threadId as ThreadId) : null;
        return wait ? { ...r, delivery: "queued", next: queuedText(wait) } : r;
      }
      // Provider I/O, off the lane: one bounded write RPC, sent once and never retried.
      const outcome = await d.core.actor(r.steer.threadId).runner.steerOutcome({ text: a.message });
      const steerRead = outcome === "accepted";
      return { threadId: r.steer.threadId, runId: r.steer.turnId, delivery: "steered", steerRead };
    },

    threadFind(c, a) {
      return findThreads(d, c, a);
    },

    async threadRead(c, a) {
      // As it was before the read: one that ends meanwhile may have said more than was read.
      const task = await latestTaskOf(d.core.store, threadIdIn(a));
      const r = await readThread(d, c, a);
      const ended = task?.parentThreadId === c.threadId && isChildTerminal(task.status);
      // Reading a child's final message acknowledges its task (§2.3); any other part of it doesn't.
      if (ended && (await showsFinalMessage(d, r.out))) await d.acknowledge(task);
      return r.out;
    },

    async report(c, a) {
      const turn = await requireRun(d, c);
      const report: AgentReport = {
        summary: a.summary,
        verified: a.verified,
        notVerified: a.notVerified,
        risks: a.risks,
        followUps: a.followUps,
      };
      const actor = d.core.actor(c.threadId);
      await actor.step((s) => {
        if (s.view.activeTurn?.id !== turn.id) {
          throw new ToolError("parent_not_active", "Your turn ended before the report arrived.");
        }
        s.addItem({ type: "report", turnId: turn.id, report });
      });
      return { recorded: true, report };
    },

    show(c, a) {
      return show(d, c, a);
    },

    ask(c, a, signal) {
      return ask(d, c, a, signal);
    },

    runGate: createRunGate(d),

    async runCommandsChanged(c, text) {
      const turn = await requireRun(d, c);
      await d.core.actor(c.threadId).step((s) => {
        s.addItem({ type: "notice", turnId: turn.id, notice: "runCommands", text });
      });
    },

    async activeRun(c) {
      return { turnId: (await requireRun(d, c)).id };
    },

    prepareAnswer(c, a) {
      return prepareAnswer(d, c, a);
    },

    requestAnswered(requestId) {
      return d.lane(() => closeRoute(d, requestId, "answered", null));
    },
  };
}

/** mythra_thread_send (lane): steer, queue, or start a follow-up task on a finished child. */
async function send(
  d: Delegation,
  c: AgentCaller,
  a: ThreadSendArgs,
  callId: string,
): Promise<SendStep> {
  const run = await requireRun(d, c);
  if (!(await inSubtree(d, c.threadId, a.threadId))) {
    // A thread this one launched (followups.md §2.4) isn't a child: a plain message, no task.
    const launched = await launchedBy(d.core.store, c.threadId, a.threadId);
    const t = launched ? await loadThread(d.core.store, a.threadId) : null;
    if (t) return sendToLaunched(d, c, t, a);
    throw new ToolError(
      "outside_subtree",
      "You can message only your own children, their descendants and threads you launched.",
    );
  }
  const target = await loadThread(d.core.store, a.threadId);
  if (!target) throw new ToolError("not_found", `No thread ${a.threadId}.`);
  checkCeiling(target, c);
  // Before anything is sent: a retry finds the run it started busy, and would steer it.
  const commandId = sha256Hex(`send\0${c.threadId}\0${a.clientRequestId ?? callId}`);
  const digest = sha256Hex(canonicalJson({ threadId: a.threadId, message: a.message }));
  const [prior] = await loadTasks(d.core.store, "command_id = ?", [commandId]);
  if (prior) {
    if (prior.digest !== digest)
      throw new ToolError("idempotency_conflict", "clientRequestId reused.");
    return {
      threadId: target.id,
      runId: prior.parentTurnId,
      taskId: prior.id,
      delivery: "started",
    };
  }
  const live = await activeTurn(d, target.id);
  if (live) return sendToRunning(d, target, live, a);
  if (a.mode === "steer") throw new ToolError("invalid_state", "That thread isn't running.");
  const prev = await latestTaskOf(d.core.store, target.id);
  if (!prev || !isChildTerminal(prev.status)) {
    throw new ToolError(
      "invalid_state",
      "That child is still settling; wait for its result first.",
    );
  }
  // A follow-up to a finished child is a new task on the same thread (I-C7), with the same limits.
  refuseOverBudget(d.core, freshBinding(d.core.ports.providers, target, null), target.id);
  const project = await loadProject(d.core.store, target.projectId);
  const limits = await limitsFor(d.core.ports.agentConfig, project?.id ?? "");
  if (
    (await loadTasks(d.core.store, "parent_run_id = ?", [run.id])).length >=
    limits.maxLaunchesPerRun
  ) {
    throw new ToolError("run_launch_limit", "This run already launched the most children allowed.");
  }
  const turn = await startIfIdle(d, target.id, a.message);
  if (!turn) throw new ToolError("invalid_state", "That child just got busy; try again.");
  const at = new Date(d.core.ports.clock.now()).toISOString();
  const {
    result: _r,
    stopCause: _s,
    startedAt: _st,
    endedAt: _e,
    launchRequestId: _l,
    ...base
  } = prev;
  const tx = new Tx();
  const task = insertTask(tx, {
    ...base,
    id: taskIdFor(commandId),
    rev: 0,
    parentThreadId: c.threadId,
    parentTurnId: run.id,
    followUpOf: prev.id,
    ceilingAtLaunch: c.ceiling,
    launchApproval: "notRequired",
    status: "queued",
    delivery: "none",
    createdAt: at,
    commandId,
    digest,
    wakePolicy: "always",
    wakeId: null,
  });
  touchDesk(tx, c.threadId);
  await commit(d, tx);
  return { threadId: target.id, runId: turn.id, taskId: task.id, delivery: "started" };
}
