import type { PendingApproval } from "../../types";
import type { JsonObject } from "../codex";
import { friendlyError } from "../errors";
import { isLiveRemoteEngineOwner } from "../remote/host/engineOwners";
import { sameStop } from "../remote/host/targetHandles";
import type { RemoteStopSnapshot } from "../remote/host/workTypes";
import type { StopActionSources } from "../remote/host/stopActions";
import type { ChildAgentLink } from "../childAgents";
import type { NativeAgentLink } from "../nativeAgentLinks";
import { revokeThemeToolsForThread } from "../customThemes/store";
import { stoppingParentRun } from "../parentRun";
import { hasPendingTurnStart, pendingTurnStartRevision } from "../pendingTurnStarts";
import { beginParentStopCutoff, isUncertainParentRun, parentRecoveryProvider, stopByThreadEvidence } from "../parentRunRecovery";
import { captureRootCutoff, stopWithChildren, waitForRootCutoff } from "../stopWithChildren";
import { parentRunStopEpoch, useTaskStore, type QueuedTurn } from "../taskStore";
import { eligibleQueueHead } from "../timedPrompts";
import { answerApproval, type ApprovalPorts } from "./approval";
import { createLocalEngineTransport } from "./localTransport";
import type { EngineCommandContext, EngineCommandMap, EngineCommandResult, PromptPayload } from "./protocol";
import { getThreadRegistry } from "./threadRegistry";
import type { TurnRunnerCommands, TurnRunnerContext } from "./turnRunner";

interface DesktopPorts extends ApprovalPorts {
  getRunner(): TurnRunnerCommands;
  getContext(): TurnRunnerContext;
  selectedThread(): string | undefined;
  stop: Omit<StopActionSources, "stopWorkflow">;
  stopWorkflowRun(workflowId: string, runId: string): Promise<boolean>;
  childLink(childThreadId: string): ChildAgentLink | NativeAgentLink | undefined;
  stopChildAgent(rootThreadId: string, childThreadId: string): Promise<void>;
}

type QueueOp = "queue.remove" | "queue.retry" | "queue.steer";
type DesktopOp = QueueOp | "approval.answer" | "question.answer" | "thread.create" | "prompt.send" | "prompt.steer" | "turn.stop" | "agent.stop";
type PromptOptions = Omit<NonNullable<Parameters<TurnRunnerCommands["sendMessage"]>[1]>, "firstPromptAttemptId">;
interface StopSelection {
  threadId: string | null;
  draftAttemptId?: string;
  turnId?: string;
  agentRunId?: string;
  runStartedAt?: number;
  parentRunId?: string;
  workflowRunId?: string;
}
type Target =
  | { approval: PendingApproval }
  | { queued: QueuedTurn }
  | { options: PromptOptions }
  | { stop: RemoteStopSnapshot }
  | { draftAttemptId: string }
  | { child: ChildAgentLink | NativeAgentLink | undefined };

const stale = (opId: string): EngineCommandResult => ({
  opId, state: "rejected", error: { code: "stale_target", message: "This request changed. Check the conversation before trying again." },
});

/** Retire parent continuation and capture all cutoffs before the first await.
 * The paired host has separate, grant-bound rules for provider evidence. */
async function stopConversation(ports: DesktopPorts, context: TurnRunnerContext, expected: RemoteStopSnapshot) {
  const runner = ports.getRunner();
  const id = expected.threadId;
  const store = useTaskStore.getState();
  const parent = store.parentRuns[id];
  const task = store.tasks[id];
  const uncertain = isUncertainParentRun(parent);
  const stopping = parent ? stoppingParentRun(parent, "Stop is waiting for confirmation that this work stopped.") : undefined;
  const liveIdentity = expected.turnId || expected.startRequestId || (expected.ownerHandle && isLiveRemoteEngineOwner(expected.ownerHandle));
  const provider = parentRecoveryProvider(context.activeThread ?? undefined, parent);
  const cutoff = captureRootCutoff(id);
  store.stopParentRun(id, "stop", stopping);
  revokeThemeToolsForThread(id);
  const epoch = parentRunStopEpoch(id);
  const revision = pendingTurnStartRevision(id);
  const sameAttempt = () => {
    const state = useTaskStore.getState(), latest = state.tasks[id];
    return state.parentRuns[id] === stopping && parentRunStopEpoch(id) === epoch
      && latest?.agentRunId === expected.agentRunId && latest?.agentRunStartedAt === expected.runStartedAt;
  };
  const sameEvidence = () => sameAttempt() && pendingTurnStartRevision(id) === revision;
  const release = stopping ? beginParentStopCutoff(id) : undefined;
  try {
    ports.stop.bumpRootCutoffIntent(id);
    const frontier = ports.stop.captureChildStopFrontier(id);
    const failures = await stopWithChildren(
      async () => {
        if (expected.workflowId && expected.workflowRunId) return ports.stopWorkflowRun(expected.workflowId, expected.workflowRunId);
        if (!uncertain) {
          // A composer can claim a start before the next render reports it.
          // A parent waiting solely on children needs no provider interrupt.
          const running = task?.status === "starting" || task?.status === "running" || hasPendingTurnStart(id)
            || Boolean(expected.turnId || expected.startRequestId);
          await runner.stopThreadTurn({ ...context, running }, expected);
          return;
        }
        if (liveIdentity) {
          try { await runner.stopThreadTurn({ ...context, running: true }, expected); }
          catch (reason) {
            if (!provider) throw reason;
            await stopByThreadEvidence(id, provider, true, sameEvidence).catch(() => { throw reason; });
          }
          return;
        }
        if (!provider) throw new Error("Mythra Code couldn’t identify this conversation’s provider to confirm its work ended. Its status remains unknown and removal stays blocked.");
        await stopByThreadEvidence(id, provider, true, sameEvidence);
      },
      () => ports.stop.cancelChildAgentsFor(id, frontier),
      () => waitForRootCutoff(id, undefined, cutoff),
    );
    if (failures.length) throw new Error(`Stop could not confirm every cutoff:\n${failures.map(friendlyError).join("\n")}`);
    if (stopping && sameAttempt()) useTaskStore.getState().stopParentRun(id, "stop");
  } catch (reason) {
    if (stopping && sameAttempt()) useTaskStore.getState().updateParentRun(id, () =>
      stoppingParentRun(stopping, "Stop could not confirm this work stopped. Retry Stop: Mythra Code asks the provider again and cuts off anything still running."));
    throw reason;
  } finally {
    release?.();
  }
}

/** The transport is private. Object references attest which request or queued
 * row the caller saw. They are released even on failure. The command cache
 * retains only receipts, never prompts, question answers or provider payloads.
 * Paired computers have their own authenticated delivery journal. */
export function createDesktopCommands() {
  const pending = new Map<string, Target>();
  let ports: DesktopPorts | undefined;

  async function answer(threadId: string, id: string | number, result: JsonObject,
    { opId }: EngineCommandContext, question = false): Promise<EngineCommandResult> {
    const target = pending.get(opId);
    if (!ports || !target || !("approval" in target)) return stale(opId);
    const { approval } = target;
    if (approval.threadId !== threadId || approval.id !== id ||
        (question && approval.method !== "item/tool/requestUserInput") ||
        !useTaskStore.getState().tasks[threadId]?.approvals.includes(approval)) return stale(opId);
    await answerApproval(approval, result, ports);
    return { opId, state: "accepted", threadId };
  }

  async function queue(op: QueueOp, args: EngineCommandMap[QueueOp], { opId }: EngineCommandContext): Promise<EngineCommandResult> {
    const target = pending.get(opId);
    const { threadId, queueId } = args;
    const state = useTaskStore.getState();
    const task = state.tasks[threadId];
    if (!ports || !target || !("queued" in target) || !task || state.activeThreadId !== threadId ||
        ports.selectedThread() !== threadId || !task.queuedTurns.includes(target.queued) ||
        target.queued.id !== queueId || target.queued.status === "sending" || target.queued.editing) return stale(opId);
    const runner = ports.getRunner();
    if (op === "queue.steer") {
      if (!("target" in args) || args.target.threadId !== threadId || task.status !== "running" ||
          args.target.turnId !== task.activeTurnId || state.workflowOwners[threadId] ||
          (target.queued.deliverAt !== undefined && target.queued.releasedAt === undefined)) return stale(opId);
      await runner.steerQueuedMessage(queueId);
    } else if (op === "queue.retry") {
      if (eligibleQueueHead(task.queuedTurns) !== target.queued) return stale(opId);
      runner.retryQueuedMessage(queueId);
    } else {
      runner.removeQueuedMessage(queueId);
    }
    return { opId, threadId, queuedTurnId: queueId, state: "accepted" };
  }

  async function prompt(args: EngineCommandMap["thread.create" | "prompt.send" | "prompt.steer"],
    { opId }: EngineCommandContext): Promise<EngineCommandResult> {
    const target = pending.get(opId);
    if (!ports || !target || !("options" in target) || !args.prompt) return stale(opId);
    const context = ports.getContext();
    const runner = ports.getRunner();
    const state = useTaskStore.getState();
    const { text, skillInvocationText, resolveSkillMentions } = args.prompt;
    const options = { ...target.options, skillInvocationText, resolveSkillMentions };
    let accepted: boolean;
    if ("workspaceId" in args) {
      if (state.activeThreadId || context.activeThread || context.activeWorkspace?.id !== args.workspaceId
        || context.effectiveSettings.provider !== args.provider) return stale(opId);
      // The attempt owns its draft across navigation, including while images
      // are still being copied. Claim it before yielding to any other command.
      const id = runner.beginFirstPrompt(text);
      if (!id) return stale(opId);
      try { accepted = await runner.sendMessage(text, { ...options, firstPromptAttemptId: id }); }
      finally { runner.finishFirstPrompt(id); }
    } else {
      const threadId = "target" in args ? args.target.threadId : args.threadId;
      if (state.activeThreadId !== threadId || context.activeThread?.id !== threadId) return stale(opId);
      if ("target" in args) {
        const task = state.tasks[threadId];
        if (task?.status !== "running" || task.activeTurnId !== args.target.turnId) return stale(opId);
        accepted = await runner.steerMessage(text, options);
      } else accepted = await runner.sendMessage(text, options);
    }
    // A refusal already has a runner-specific explanation. Returning false
    // lets the composer restore its draft without masking that explanation.
    return { opId, state: accepted ? "accepted" : "rejected" };
  }

  async function stop({ target, withChildren }: EngineCommandMap["turn.stop"], { opId }: EngineCommandContext): Promise<EngineCommandResult> {
    const observed = pending.get(opId);
    if (!ports || !observed) return stale(opId);
    const context = ports.getContext();
    const runner = ports.getRunner();
    if ("draftAttemptId" in target) {
      if (!("draftAttemptId" in observed) || target.draftAttemptId !== observed.draftAttemptId || context.activeThread
        || useTaskStore.getState().activeThreadId || context.activeFirstPromptIdRef?.current !== target.draftAttemptId) return stale(opId);
      await runner.stopTurn(target.draftAttemptId);
    } else {
      const { threadId } = target;
      if (!withChildren || !("stop" in observed) || context.activeThread?.id !== threadId
        || useTaskStore.getState().activeThreadId !== threadId || !sameStop(observed.stop, runner.getThreadStopTarget(threadId))
        || ("turnId" in target ? target.turnId !== observed.stop.turnId : target.startRevision !== pendingTurnStartRevision(threadId))) return stale(opId);
      await stopConversation(ports, context, observed.stop);
    }
    return { opId, state: "accepted" };
  }

  async function stopAgent({ rootThreadId, childThreadId, activationId }: EngineCommandMap["agent.stop"],
    { opId }: EngineCommandContext): Promise<EngineCommandResult> {
    const target = pending.get(opId);
    if (!ports || !target || !("child" in target)) return stale(opId);
    const link = ports.childLink(childThreadId);
    if (target.child !== link || (link && link.rootThreadId !== rootThreadId) ||
      (activationId && (!link || "sessionId" in link || (link.activationId !== activationId && link.activationAliasId !== activationId)))) return stale(opId);
    await ports.stopChildAgent(rootThreadId, childThreadId);
    return { opId, state: "accepted", threadId: childThreadId };
  }

  const transport = createLocalEngineTransport({
    registry: getThreadRegistry(),
    handlers: {
      "thread.create": prompt,
      "prompt.send": prompt,
      "prompt.steer": prompt,
      "turn.stop": stop,
      "agent.stop": stopAgent,
      "approval.answer": ({ threadId, approvalId, decision }, context) => decision.kind === "provider"
        ? answer(threadId, approvalId, decision.value, context) : Promise.resolve(stale(context.opId)),
      "question.answer": ({ threadId, requestId, answers }, context) => answer(threadId, requestId, {
        answers: Object.fromEntries(answers.map(({ questionId, values }) => [questionId, { answers: values }])),
      }, context, true),
      "queue.retry": (args, context) => queue("queue.retry", args, context),
      "queue.remove": (args, context) => queue("queue.remove", args, context),
      "queue.steer": (args, context) => queue("queue.steer", args, context),
    },
  });

  async function dispatch<Op extends DesktopOp>(op: Op, args: EngineCommandMap[Op], target: Target) {
    const opId = crypto.randomUUID();
    pending.set(opId, target);
    try {
      return await transport.command({ opId, op, args, origin: { kind: "ui", windowLabel: "main" } });
    } finally {
      pending.delete(opId);
    }
  }

  async function issue<Op extends DesktopOp>(op: Op, args: EngineCommandMap[Op], target: Target) {
    const receipt = await dispatch(op, args, target);
    if (receipt.state !== "accepted") throw new Error(receipt.error?.message ?? "Could not confirm this action.");
  }

  async function send(threadId: string | null, workspaceId: string | undefined, text: string, options: PromptOptions = {}, steerTurnId?: string) {
    if (!ports || !text) return false;
    const prompt: PromptPayload = { text, skillInvocationText: options.skillInvocationText,
      ...(options.resolveSkillMentions === false ? { resolveSkillMentions: false } : {}) };
    let receipt: EngineCommandResult;
    if (threadId) {
      receipt = steerTurnId
        ? await dispatch("prompt.steer", { target: { threadId, turnId: steerTurnId }, prompt }, { options })
        : await dispatch("prompt.send", { threadId, prompt }, { options });
    } else {
      if (!workspaceId || steerTurnId) return false;
      const provider = ports.getContext().effectiveSettings.provider;
      receipt = await dispatch("thread.create", { workspaceId, provider, prompt }, { options });
    }
    if (receipt.error) ports?.setError(receipt.error.message);
    return receipt.state === "accepted" || receipt.state === "queued";
  }

  async function stopTurn({ threadId, draftAttemptId, turnId, agentRunId, runStartedAt, parentRunId, workflowRunId }: StopSelection) {
    if (!ports) return;
    try {
      if (!threadId) {
        const id = draftAttemptId ?? ports.getContext().activeFirstPromptIdRef?.current;
        if (id) await issue("turn.stop", { target: { draftAttemptId: id } }, { draftAttemptId: id });
        return;
      }
      const expected = ports.getRunner().getThreadStopTarget(threadId);
      if ((turnId && turnId !== expected.turnId) || (agentRunId && agentRunId !== expected.agentRunId)
        || (runStartedAt !== undefined && runStartedAt !== expected.runStartedAt)
        || parentRunId !== expected.parentRunId || workflowRunId !== expected.workflowRunId) throw new Error("This run changed. Check the conversation before stopping it.");
      const target = expected.turnId ? { threadId, turnId: expected.turnId } : { threadId, startRevision: pendingTurnStartRevision(threadId) };
      await issue("turn.stop", { target, withChildren: true }, { stop: expected });
    } catch (reason) { ports?.setError(friendlyError(reason)); }
  }

  function queueAction(threadId: string | null, op: QueueOp, queued: QueuedTurn | undefined, turnId?: string) {
    if (!threadId || !queued) return;
    const queueId = queued.id;
    const report = (error: Error) => ports?.setError(error.message);
    if (op === "queue.steer") {
      if (!turnId) {
        ports?.setError("Wait for the current turn to start before steering it.");
        return;
      }
      void issue(op, { threadId, queueId, target: { threadId, turnId } }, { queued }).catch(report);
    } else {
      void issue(op, { threadId, queueId }, { queued }).catch(report);
    }
  }

  return {
    attach(next: DesktopPorts) {
      ports = next;
      return () => {
        if (ports !== next) return;
        ports = undefined;
        pending.clear();
        transport.dispose();
      };
    },
    queueAction, send, stopTurn,
    stopChild: (rootThreadId: string, childThreadId: string, child: ChildAgentLink | NativeAgentLink | undefined, activationId?: string) =>
      issue("agent.stop", { rootThreadId, childThreadId, activationId }, { child }),
    respondToApproval: (approval: PendingApproval, value: JsonObject) => issue("approval.answer", {
      threadId: approval.threadId, approvalId: approval.id, decision: { kind: "provider", value },
    }, { approval }),
    answerLiveQuestion: (approval: PendingApproval, answers: Record<string, string[]>) => issue("question.answer", {
      threadId: approval.threadId, requestId: approval.id,
      answers: Object.entries(answers).map(([questionId, values]) => ({ questionId, values })),
    }, { approval }),
  };
}
