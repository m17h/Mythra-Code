import { remotePromptPreparation, type RemotePromptPreparation } from "../lib/remote/host/promptPreparation";
import { runCheckpointLabel } from "../lib/checkpoints";
import { openLocalEngineOwner, rememberRemoteEngineOwner, finishRemoteEngineOwner } from "../lib/remote/host/engineOwners";
import { useCallback, useEffect, useRef } from "react";
import { appendCurrentLearnedPreferences } from "../lib/currentLearnedPreferences";
import { appendProjectInstructionContext, providerKeepsInstructionSnapshots } from "../lib/projectInstructionContext";
import { auditEvent, rpc } from "../lib/codex";
import { startClaudeTurn, killClaudeTurn, saveClaudeTranscript } from "../lib/claude";
import { startCursorTurn, killCursorTurn, saveCursorTranscript } from "../lib/cursor";
import { beginCursorTurnStart, cursorTurnCanSettle, rejectCursorTurnStart } from "../lib/cursorTurnOwnership";
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CURSOR_MODEL } from "../lib/appConfig";
import { withMythraCodeCompletionInstructions } from "../lib/completionPrompt";
import { markProviderStopIntent, clearProviderStopIntent } from "../lib/providerStopIntent";
import { friendlyError, safeErrorText } from "../lib/errors";
import { useTaskStore, type TaskStatus } from "../lib/taskStore";
import { shellCommandWithWindowsQuotes } from "../lib/shellCommand";
import { commandSandbox, threadStartParams, turnStartParams } from "../lib/turnConfig";
import type { LMStudioModel } from "../lib/lmStudio";
import type { ResolvedSkillPrompts } from "../lib/skills";
import {
  interpolateWorkflowText,
  nextWorkflowFailureAt,
  nextWorkflowRunAt,
  normalizeWorkflow,
  shouldRunWorkflowStep,
  validateWorkflow,
  workflowPrompt,
  workflowStepRetries,
  type WorkflowDefinition,
  type WorkflowRunRecord,
  type WorkflowRunSource,
  type WorkflowRunStepRecord,
} from "../lib/workflows";
import type { RemoteWorkflowExecution } from "../lib/remote/host/workflowExecution";
import type { RemoteTurnDelivery } from "../lib/remote/host/workTypes";
import type { CustomAgentProfile, Project, Provider, ScheduleRunSettings, Thread, Turn } from "../types";

const TERMINAL_STATUSES = new Set<TaskStatus>(["completed", "interrupted", "error"]);

class WorkflowStoppedError extends Error {
  readonly code = "workflow_stopped";

  constructor() {
    super("Workflow was stopped.");
    this.name = "WorkflowStoppedError";
  }
}

class WorkflowTurnTimeoutError extends Error {
  readonly code = "workflow_turn_timeout";

  constructor() {
    super("The workflow step timed out.");
    this.name = "WorkflowTurnTimeoutError";
  }
}

class WorkflowDeliveryUncertainError extends Error {
  constructor() {
    super("Workflow prompt delivery could not be confirmed. Automatic runs are paused. The prompt and checkpoint were retained; inspect or stop this conversation before retrying the workflow.");
  }
}

function workflowErrorCode(reason: unknown): string | undefined {
  return reason && typeof reason === "object" && "code" in reason
    ? String(reason.code)
    : undefined;
}

function isWorkflowStoppedError(reason: unknown): boolean {
  return reason instanceof WorkflowStoppedError || workflowErrorCode(reason) === "workflow_stopped";
}

function isWorkflowTurnTimeoutError(reason: unknown): boolean {
  return reason instanceof WorkflowTurnTimeoutError
    || workflowErrorCode(reason) === "workflow_turn_timeout"
    || (reason instanceof Error && (
      reason.name === "WorkflowTurnTimeoutError"
      || reason.message === "The workflow step timed out."
    ));
}

interface ActiveWorkflowRun {
  runId: string;
  remote?: RemoteWorkflowExecution;
  localOwnerHandle?: string;
  provider: Provider;
  stopRequested: boolean;
  threadId?: string;
  turnId?: string;
  processId?: string;
  waitController?: AbortController;
  interrupt?: { turnId: string; promise: Promise<void> };
  stopError?: string;
  deliveryUncertain?: boolean;
  completedTurnBeforeDispatch?: string;
  publish: (patch: Partial<WorkflowRunRecord>) => void;
}

function replaceStep(
  steps: WorkflowRunStepRecord[],
  stepId: string,
  patch: Partial<WorkflowRunStepRecord>,
): WorkflowRunStepRecord[] {
  return steps.map((step) => step.stepId === stepId ? { ...step, ...patch } : step);
}

function workflowVariables(
  workflow: WorkflowDefinition,
  project: Project,
  source: WorkflowRunSource,
  runId: string,
  startedAt: number,
  overrides: Record<string, string>,
): Record<string, string> {
  const configured = Object.fromEntries((workflow.variables ?? []).map((variable) => [
    variable.name,
    overrides[variable.name] ?? variable.value,
  ]));
  return {
    ...configured,
    workflowName: workflow.name,
    projectName: project.name,
    projectPath: project.path,
    trigger: source,
    runId,
    timestamp: new Date(startedAt).toISOString(),
    date: new Date(startedAt).toISOString().slice(0, 10),
    previousStepStatus: "none",
    previousStepOutput: "",
    previousExitCode: "",
  };
}

function createActiveWaitSignal(active: ActiveWorkflowRun): AbortSignal {
  const controller = new AbortController();
  active.waitController = controller;
  if (active.stopRequested) controller.abort();
  return controller.signal;
}

function clearActiveWaitSignal(active: ActiveWorkflowRun, signal: AbortSignal): void {
  if (active.waitController?.signal === signal) active.waitController = undefined;
}

function waitForRetry(active: ActiveWorkflowRun, seconds: number): Promise<void> {
  if (seconds <= 0) return Promise.resolve();
  const signal = createActiveWaitSignal(active);
  return new Promise((resolve, reject) => {
    const stop = () => {
      window.clearTimeout(timer);
      clearActiveWaitSignal(active, signal);
      reject(new WorkflowStoppedError());
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", stop);
      clearActiveWaitSignal(active, signal);
      resolve();
    }, seconds * 1_000);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
}

export function waitForWorkflowTurn(
  threadId: string,
  turnId?: string,
  signal?: AbortSignal,
  timeoutMs = 2 * 60 * 60_000,
  onTimeout?: () => void,
): Promise<TaskStatus> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (status: TaskStatus) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      unsubscribe();
      signal?.removeEventListener("abort", stop);
      if (status === "completed") resolve(status);
      else if (status === "interrupted") reject(new WorkflowStoppedError());
      else reject(new Error("The agent step failed."));
    };
    const inspect = () => {
      const state = useTaskStore.getState();
      const task = state.tasks[threadId];
      if (turnId && task?.lastCompletedTurnId !== turnId) return;
      const status = turnId ? task?.lastCompletedTurnStatus : state.statuses[threadId];
      if (status && TERMINAL_STATUSES.has(status)) finish(status);
    };
    const stop = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      unsubscribe();
      reject(new WorkflowStoppedError());
    };
    const unsubscribe = useTaskStore.subscribe(inspect);
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      unsubscribe();
      signal?.removeEventListener("abort", stop);
      onTimeout?.();
      reject(new WorkflowTurnTimeoutError());
    }, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) {
      stop();
      return;
    }
    inspect();
  });
}

interface WorkflowEngineDeps {
  /** Native tracking only. Off by default, so local-only starts stay unchanged. */
  trackNativeOwners?: boolean;
  workflows: WorkflowDefinition[];
  projects: Project[];
  automaticGitInitialization?: boolean;
  prepareNewThreadGit?: (threadId: string, workspace: Project, enabled: boolean) => Promise<boolean>;
  runtimeAvailable: boolean;
  /** OpenAI can run: a ChatGPT sign-in or an OpenAI API key. */
  chatGptConnected: boolean;
  claudeReady?: boolean;
  cursorReady?: boolean;
  getSkillsPluginPath?: () => string | undefined;
  onLocalThreadUpdated?: (thread: Thread, cursorSessionId?: string, run?: ScheduleRunSettings) => Thread | void;
  openRouterReady: boolean;
  lmStudioReady?: boolean;
  lmStudioModels?: LMStudioModel[];
  customAgents: CustomAgentProfile[];
  ensureSkillRoots: () => Promise<void>;
  resolveSkillPrompt: (message: string) => Promise<string>;
  resolveSkillPrompts?: (message: string, systemPrompt: string, mentionSource?: string) => Promise<ResolvedSkillPrompts>;
  bindThreadToProject: (threadId: string, projectPath: string) => void;
  /** Automatic per-step file snapshots, same lifecycle user turns get. */
  beginRunCheckpoint: (threadId: string, workspacePath: string, prompt: string, provider: Provider, model: string) => Promise<string | undefined>;
  finalizeRunCheckpoint: (threadId: string, turnId?: string) => Promise<void>;
  discardRunCheckpoint: (threadId: string) => void;
  updateWorkflow: (id: string, patch: (current: WorkflowDefinition) => WorkflowDefinition) => void;
  recordRun: (run: WorkflowRunRecord) => void;
  onThreadStarted: (project: Project, threadId: string, source: WorkflowRunSource) => void;
  /** Record fresh-thread authority before any subsequent preparation. */
  onThreadCreated?: (threadId: string) => void;
  onError: (message: string) => void;
  turnTimeoutMs?: number;
}

type WorkflowPreflightResult =
  | { ready: true; workflow: WorkflowDefinition; project: Project }
  | { ready: false; retryWhenReady: boolean; message: string };

function workflowPreflight(
  current: WorkflowEngineDeps,
  storedWorkflow: WorkflowDefinition,
): WorkflowPreflightResult {
  const workflow = normalizeWorkflow(storedWorkflow);
  const validationError = validateWorkflow(workflow);
  if (validationError) return { ready: false, retryWhenReady: false, message: validationError };
  const project = current.projects.find((item) => item.id === workflow.projectId);
  if (!project) return { ready: false, retryWhenReady: false, message: "The workflow project is no longer available." };
  const localProvider = workflow.run.provider === "claude" || workflow.run.provider === "cursor";
  if (!current.runtimeAvailable && (!localProvider || workflow.steps.some((step) => step.type === "command"))) {
    return { ready: false, retryWhenReady: true, message: localProvider
      ? "Install or reconnect the Codex CLI to run this workflow’s command steps. Its agent steps use the selected provider."
      : "Install or reconnect the Codex CLI before running workflows." };
  }
  if (workflow.run.provider === "openai" && !current.chatGptConnected) {
    return { ready: false, retryWhenReady: true, message: "Sign in with ChatGPT or use an OpenAI API key before running this OpenAI workflow." };
  }
  if (workflow.run.provider === "openrouter" && !current.openRouterReady) {
    return { ready: false, retryWhenReady: true, message: "Add an OpenRouter API key before running this workflow." };
  }
  if (workflow.run.provider === "lmstudio" && !current.lmStudioReady) {
    return { ready: false, retryWhenReady: true, message: "Start LM Studio, load a model, and refresh its connection before running this workflow." };
  }
  if (workflow.run.provider === "claude" && !current.claudeReady) {
    return { ready: false, retryWhenReady: true, message: "Set up Claude Code and sign in before running this Claude workflow." };
  }
  if (workflow.run.provider === "cursor" && !current.cursorReady) {
    return { ready: false, retryWhenReady: true, message: "Set up Cursor and sign in before running this Cursor workflow." };
  }
  return { ready: true, workflow, project };
}

async function interruptActiveTurn(active: ActiveWorkflowRun): Promise<void> {
  if (!active.threadId || !active.turnId) return;
  if (active.interrupt?.turnId === active.turnId) return active.interrupt.promise;
  const { threadId, turnId } = active;
  const promise = (async () => {
    if (active.provider === "claude" || active.provider === "cursor") {
      markProviderStopIntent(threadId, turnId);
      try {
        await (active.provider === "claude" ? killClaudeTurn(threadId, { turnId }) : killCursorTurn(threadId, { turnId }));
        const task = useTaskStore.getState().tasks[threadId];
        if (task?.lastCompletedTurnId !== turnId) useTaskStore.getState().completeTurn(threadId, turnId, "interrupted");
      } finally {
        clearProviderStopIntent(threadId, turnId);
      }
    } else {
      await rpc("turn/interrupt", { threadId, turnId });
    }
  })().catch((error) => {
    active.stopError = `Could not stop the workflow agent: ${friendlyError(error)}`;
    throw error;
  });
  active.interrupt = { turnId, promise };
  return promise;
}

export function useWorkflowEngine(deps: WorkflowEngineDeps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const runningRef = useRef(new Map<string, ActiveWorkflowRun>());
  const appStartRef = useRef(new Set<string>());

  const stopWorkflow = useCallback(async (workflowId: string): Promise<boolean> => {
    const active = runningRef.current.get(workflowId);
    if (!active) return false;
    if (!active.stopRequested) {
      active.stopRequested = true;
      active.publish({ stopRequestedAt: Date.now() });
    }
    active.waitController?.abort();
    const requests: Array<Promise<unknown>> = [];
    if (active.processId) {
      const processId = active.processId;
      requests.push(rpc("command/exec/terminate", { processId }).catch((error) => {
        // A command that already settled needs no termination. A live one
        // must not be reported as stopped when its cutoff was rejected.
        if (active.processId !== processId) return;
        active.stopError = `Could not stop the workflow command: ${friendlyError(error)}`;
        throw error;
      }));
    }
    requests.push(interruptActiveTurn(active));
    try {
      await Promise.all(requests);
      return true;
    } catch (error) {
      depsRef.current.onError(active.stopError ?? friendlyError(error));
      return false;
    }
  }, []);

  /** Stops exactly this run, for a caller that owns the provider cutoff. A
   * failed cutoff is thrown, because that caller reports it. */
  const stopWorkflowRun = useCallback(async (workflowId: string, runId: string, stopRoot?: () => Promise<void>): Promise<boolean> => {
    const active = runningRef.current.get(workflowId);
    if (!active || active.runId !== runId) return false;
    if (!active.stopRequested) {
      active.stopRequested = true;
      active.publish({ stopRequestedAt: Date.now() });
    }
    active.waitController?.abort();
    const requests: Array<Promise<unknown>> = [];
    if (active.processId && !((active.remote || active.localOwnerHandle) && stopRoot)) {
      const processId = active.processId;
      requests.push(rpc("command/exec/terminate", { processId }).catch((error) => {
        if (active.processId === processId) throw error;
      }));
    }
    requests.push(stopRoot ? stopRoot() : interruptActiveTurn(active));
    await Promise.all(requests);
    if ((active.remote || active.localOwnerHandle) && stopRoot) {
      runningRef.current.delete(workflowId);
      if (active.threadId && useTaskStore.getState().workflowOwners[active.threadId]?.runId === runId) useTaskStore.getState().setWorkflowOwner(active.threadId, null);
    }
    return true;
  }, []);

  const runWorkflow = useCallback(async (
    workflowId: string,
    source: WorkflowRunSource = "manual",
    variableOverrides: Record<string, string> = {},
    targetProjectId?: string,
    invocation?: { userPrompt?: string; onStarted?: (threadId: string) => void; remote?: RemoteWorkflowExecution },
  ): Promise<string | undefined> => {
    const current = depsRef.current;
    const remote = invocation?.remote;
    let localOwnerHandle: string | undefined;
    let localOwnerRegistered = false;
    let remotePreparation: RemoteTurnDelivery | undefined;
    const storedWorkflow = current.workflows.find((item) => item.id === workflowId);
    if (!storedWorkflow || runningRef.current.has(workflowId)) return undefined;
    if (storedWorkflow.unconfirmedThreadId) {
      const task = useTaskStore.getState().tasks[storedWorkflow.unconfirmedThreadId];
      if (storedWorkflow.unconfirmedBaselineUnknown || !task || task.activeTurnId || !task.lastCompletedTurnId
        || task.lastCompletedTurnId === storedWorkflow.unconfirmedCompletedTurnId
        || !TERMINAL_STATUSES.has(task.status)) {
        if (source === "manual") current.onError(storedWorkflow.unconfirmedBaselineUnknown
          ? "The previous delivery has no known history baseline. Inspect its conversation; after confirming its work has stopped, recreate the workflow to resume runs."
          : "The previous workflow delivery is still unconfirmed. Inspect or stop its conversation before starting another run.");
        return undefined;
      }
    }
    const preflight = workflowPreflight(current, source === "manual" && targetProjectId
      ? { ...storedWorkflow, projectId: targetProjectId } : storedWorkflow);
    if (!preflight.ready) {
      if (source === "manual") current.onError(preflight.message);
      return undefined;
    }
    const project = preflight.project;
    // Each recipe creates a new root conversation; saved recipe settings
    // cannot grant spawning authority to that fresh conversation.
    const workflow = { ...preflight.workflow, run: { ...preflight.workflow.run, subagentsEnabled: false } };
    const userPrompt = invocation?.userPrompt?.trim() ?? "";
    if (userPrompt && !workflow.steps.some((step) => step.type === "agent")) {
      current.onError("This workflow only runs commands. Use its inputs instead of an additional prompt.");
      return undefined;
    }

    const runId = crypto.randomUUID();
    const startedAt = Date.now();
    const variables = workflowVariables(workflow, project, source, runId, startedAt, variableOverrides);
    let threadId: string | undefined;
    let steps: WorkflowRunStepRecord[] = workflow.steps.map((step) => ({
      stepId: step.id,
      name: step.name,
      type: step.type,
      status: "pending",
      attempts: 0,
    }));
    let runState: WorkflowRunRecord = {
      id: runId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      projectId: workflow.projectId,
      source,
      startedAt,
      currentStep: 0,
      stepCount: workflow.steps.length,
      status: "running",
      variables,
      steps,
    };
    const publish = (patch: Partial<WorkflowRunRecord>) => {
      runState = { ...runState, ...patch };
      current.recordRun(runState);
    };
    const active: ActiveWorkflowRun = { runId, ...(remote ? { remote } : {}), provider: workflow.run.provider, stopRequested: false, publish };
    const localProvider = workflow.run.provider === "claude" || workflow.run.provider === "cursor";
    let localThread: Thread | undefined;
    let appServerModel: string | undefined;
    let cursorSessionId: string | undefined;
    let claudeSessionStarted = false;
    const persistLocalThread = async () => {
      if (!localThread) return;
      const task = useTaskStore.getState().tasks[localThread.id];
      localThread = { ...localThread, updatedAt: Math.floor(Date.now() / 1000) };
      localThread = depsRef.current.onLocalThreadUpdated?.(localThread, cursorSessionId, workflow.run) ?? localThread;
      const value = { thread: localThread, messages: task?.messages ?? [], activities: task?.activities ?? [] };
      if (workflow.run.provider === "claude") await saveClaudeTranscript(value);
      else await saveCursorTranscript({ ...value, cursorSessionId: cursorSessionId ?? "" });
    };

    runningRef.current.set(workflowId, active);
    publish({});
    try {
      if (!remote && current.trackNativeOwners) {
        localOwnerHandle = await openLocalEngineOwner(project.id, runId, "workflow");
        active.localOwnerHandle = localOwnerHandle;
      }
      if (remote) {
        const admission = await remote.begin(workflow, project, runId);
        workflow.run = admission.run;
        remotePreparation = admission.preparation;
        publish({ ...(remote.provenance ? { remote: remote.provenance } : {}) });
        await remote.admitted();
      }
      const resolvedSystemPrompt = current.resolveSkillPrompts && workflow.steps.some((step) => step.type === "agent")
        ? (await current.resolveSkillPrompts("", workflow.run.systemPrompt)).systemPrompt
        : workflow.run.systemPrompt;
      // Validate every authored agent configuration before establishing a
      // provider thread or running commands. Future prior-step output is not
      // an invocation source. Each actual agent delivery reanalyzes its files.
      if (current.resolveSkillPrompts) {
        for (const [index, step] of workflow.steps.entries()) {
          if (step.type !== "agent") continue;
          const prompt = workflowPrompt(workflow, step, index, variables)
            + (userPrompt ? `\n\nAdditional instructions for this run:\n${userPrompt}` : "");
          const mentionSource = [step.prompt.trim(), userPrompt, ...workflow.skillNames.map((name) => `@${name}`)]
            .filter(Boolean).join("\n");
          await current.resolveSkillPrompts(prompt, workflow.run.systemPrompt, mentionSource);
        }
      }
      const providerRun = { ...workflow.run, systemPrompt: resolvedSystemPrompt };
      if (!localProvider) await current.ensureSkillRoots();
      if (active.stopRequested) throw new WorkflowStoppedError();
      if (localProvider) {
        localThread = { id: crypto.randomUUID(), name: `Workflow: ${workflow.name}`, preview: "", cwd: project.path,
          updatedAt: Math.floor(Date.now() / 1000), modelProvider: workflow.run.provider };
        threadId = localThread.id;
      } else {
        const startParams = threadStartParams(providerRun, project.path, {
          serviceName: `Mythra Code Workflow: ${workflow.name}`,
          perTurnSystemPrompt: true,
          customAgents: current.customAgents,
          modelContextWindow: workflow.run.provider === "lmstudio"
            ? current.lmStudioModels?.find((entry) => entry.id === workflow.run.model)?.maxContextLength
            : undefined,
          interactive: source === "manual",
        });
        if (remotePreparation) await remotePreparation.beforeCreate();
        const started = await rpc<{ thread: Thread; model?: string }>("thread/start", remotePreparation ? { ...startParams, remoteDelivery: remotePreparation.metadata() } : localOwnerHandle ? { ...startParams, localOwnerHandle } : startParams);
        if (remotePreparation) await remotePreparation.accepted({ threadId: started.thread.id, provider: workflow.run.provider });
        threadId = started.thread.id;
        appServerModel = started.model;
      }
      current.onThreadCreated?.(threadId);
      active.threadId = threadId;
      if (active.stopRequested) throw new WorkflowStoppedError();
      current.bindThreadToProject(threadId, project.path);
      useTaskStore.getState().ensureTask(threadId, project.path);
      // Keep the entire recipe's thread reserved, including gaps after a turn
      // completes and command steps that do not change the task status.
      useTaskStore.getState().setWorkflowOwner(threadId, { workflowId: workflow.id, runId });
      // Reserve the task BEFORE publishing its native lifetime: ensureTask's
      // idle write must not let the ordinary turn-completion watcher close a
      // workflow owner while its first command/turn is still preparing.
      if (remote) await remote.bindThread(threadId);
      if (localOwnerHandle) {
        rememberRemoteEngineOwner({ generation: 0, local: true, kind: "workflow", threadId, runId, ownerHandle: localOwnerHandle });
        localOwnerRegistered = true;
      }
      if (active.stopRequested) throw new WorkflowStoppedError();
      if (localProvider) await persistLocalThread();
      else await rpc("thread/name/set", { threadId, name: `Workflow: ${workflow.name}` }).catch(() => {});
      if (active.stopRequested) throw new WorkflowStoppedError();
      invocation?.onStarted?.(threadId);
      current.onThreadStarted(project, threadId, source);
      publish({ threadId });

      // No un-stamped implicit repository initialization in a remote engine.
      if (!remote && !project.isChat && current.automaticGitInitialization === true) {
        await current.prepareNewThreadGit?.(threadId, project, true);
        if (active.stopRequested) throw new WorkflowStoppedError();
      }

      let previousStatus: "none" | "completed" | "failed" | "skipped" = "none";
      for (const [index, step] of workflow.steps.entries()) {
        if (active.stopRequested) throw new WorkflowStoppedError();
        variables.previousStepStatus = previousStatus;
        if (!shouldRunWorkflowStep(step, previousStatus, variables)) {
          previousStatus = "skipped";
          variables.previousStepStatus = "skipped";
          variables.previousExitCode = "";
          steps = replaceStep(steps, step.id, {
            status: "skipped",
            finishedAt: Date.now(),
            output: "Condition was not met.",
          });
          publish({ threadId, currentStep: index + 1, variables: { ...variables }, steps });
          continue;
        }

        publish({ threadId, currentStep: index + 1 });
        const stepInputVariables = { ...variables };
        const retry = workflowStepRetries(step);
        let stepError: unknown;
        let stepOutput = "";
        for (let attempt = 1; attempt <= retry.count + 1; attempt += 1) {
          if (active.stopRequested) throw new WorkflowStoppedError();
          const attemptStartedAt = Date.now();
          let attemptTurnTimedOut = false;
          stepOutput = "";
          steps = replaceStep(steps, step.id, {
            status: "running",
            attempts: attempt,
            startedAt: steps.find((item) => item.stepId === step.id)?.startedAt ?? attemptStartedAt,
            finishedAt: undefined,
            output: undefined,
            error: undefined,
          });
          publish({ steps });
          let remoteStep: RemoteTurnDelivery | undefined;
          let stepPreparation: RemotePromptPreparation | undefined;
          // Its own instruction took the before snapshot, so it takes the after one too,
          // here at the step's end and not when the whole workflow's owner closes.
          const finishStepCheckpoint = (turnId?: string) => stepPreparation?.complete(turnId).catch(() => false);
          try {
            if (remote) remoteStep = await remote.step(`step-${index}-attempt-${attempt}`, step.type === "command" ? "command" : "prompt", threadId);
            if (step.type === "command") {
              const command = interpolateWorkflowText(step.command, stepInputVariables);
              variables.previousExitCode = "";
              const activityId = `workflow-${runId}-${step.id}`;
              const processId = `workflow-${runId}-${step.id}-${attempt}`;
              useTaskStore.getState().upsertActivity(threadId, {
                id: activityId,
                kind: "command",
                title: command,
                detail: attempt > 1 ? `${step.name} · attempt ${attempt}` : step.name,
                status: "inProgress",
              });
              // Command steps edit the project unattended; snapshot around
              // them so their changes are restorable like any model turn's.
              if (!remote) await current.beginRunCheckpoint(threadId, project.path, command, workflow.run.provider, workflow.run.model);
              else if (remoteStep && !project.isChat) {
                stepPreparation = remotePromptPreparation(remoteStep, project.id, threadId);
                await stepPreparation.checkpointBefore(threadId, runCheckpointLabel(command));
              }
              let result: { exitCode: number; stdout: string; stderr: string };
              try {
                if (active.stopRequested) throw new WorkflowStoppedError();
                if (remoteStep) await remoteStep.beforeDispatch({ threadId, messageId: remoteStep.messageId, provider: workflow.run.provider, permission: workflow.run.permission });
                if (active.stopRequested) throw new WorkflowStoppedError();
                active.processId = processId;
                result = await rpc<{ exitCode: number; stdout: string; stderr: string }>("command/exec", {
                  command: shellCommandWithWindowsQuotes(command),
                  processId,
                  cwd: project.path,
                  timeoutMs: 30 * 60_000,
                  sandboxPolicy: commandSandbox(workflow.run.permission, project.path),
                  ...(remoteStep ? { remoteDelivery: remoteStep.metadata() } : localOwnerHandle ? { localOwnerHandle } : {}),
                });
                if (remoteStep) await remoteStep.accepted({ threadId });
              } finally {
                active.processId = undefined;
                // Even a failed command may have modified files before it
                // stopped; finish the snapshot so those edits are captured.
                // A remote step can only do that once its delivery has settled.
                if (!remote) await current.finalizeRunCheckpoint(threadId);
              }
              await finishStepCheckpoint();
              stepOutput = [result.stdout, result.stderr].filter(Boolean).join("\n").trim().slice(-12_000);
              useTaskStore.getState().upsertActivity(threadId, {
                id: activityId,
                kind: "command",
                title: command,
                detail: stepOutput || step.name,
                status: result.exitCode === 0 ? "completed" : "failed",
              });
              variables.previousExitCode = String(result.exitCode);
              if (result.exitCode !== 0) throw new Error(`Command exited with code ${result.exitCode}.`);
            } else {
              const prompt = workflowPrompt(workflow, step, index, stepInputVariables)
                + (userPrompt ? `\n\nAdditional instructions for this run:\n${userPrompt}` : "");
              // Headers and interpolated prior-step output are evidence, not
              // authored invocations. The selected skill list and run note are
              // explicit user choices, so include them with the saved step text.
              const mentionSource = [step.prompt.trim(), userPrompt, ...workflow.skillNames.map((name) => `@${name}`)]
                .filter(Boolean).join("\n");
              const resolved: ResolvedSkillPrompts = current.resolveSkillPrompts
                ? await current.resolveSkillPrompts(prompt, workflow.run.systemPrompt, mentionSource)
                : { prompt: await current.resolveSkillPrompt(prompt), systemPrompt: resolvedSystemPrompt };
              // Every agent step is a new turn in the workflow's stored
              // project, independent of the visible project and run snapshot.
              if (active.stopRequested) throw new WorkflowStoppedError();
              const learnedSystemPrompt = await appendCurrentLearnedPreferences(resolved.systemPrompt, workflow.projectId, providerKeepsInstructionSnapshots(workflow.run.provider));
              if (active.stopRequested) throw new WorkflowStoppedError();
              const systemPrompt = await appendProjectInstructionContext(learnedSystemPrompt, project.path, workflow.run, () => {
                if (active.stopRequested) throw new WorkflowStoppedError();
              }, providerKeepsInstructionSnapshots(workflow.run.provider));
              const providerPrompt = resolved.prompt;
              if (active.stopRequested) throw new WorkflowStoppedError();
              variables.previousExitCode = "";
              const beforeMessages = useTaskStore.getState().tasks[threadId]?.messages.length ?? 0;
              active.completedTurnBeforeDispatch = useTaskStore.getState().tasks[threadId]?.lastCompletedTurnId;
              const promptThreadId = threadId;
              const promptMessageId = remoteStep?.messageId ?? `workflow-${runId}-${step.id}-${attempt}`;
              const appendPrompt = () => useTaskStore.getState().appendUserMessage(promptThreadId, {
                id: promptMessageId,
                role: "user",
                text: prompt,
                skillReferences: resolved.skillReferences,
                skillsFolder: resolved.skillsFolder,
                skillDependencies: resolved.skillDependencies,
              });
              const cursorAttempt = workflow.run.provider === "cursor"
                ? beginCursorTurnStart(threadId, useTaskStore.getState().tasks[threadId]?.activeTurnId)
                : undefined;
              useTaskStore.getState().setTaskStatus(threadId, "starting");
              // Snapshot before the model edits anything. Provider event
              // routers finalize completed turns; explicitly await local
              // finalization before the next step can start a new snapshot.
              let result: { turn: Pick<Turn, "id"> };
              let nativeTurnAcknowledged = false;
              let turnDispatched = false;
              try {
                if (!remote) await current.beginRunCheckpoint(threadId, project.path, prompt, workflow.run.provider, workflow.run.model);
                else if (remoteStep && !project.isChat) {
                  stepPreparation = remotePromptPreparation(remoteStep, project.id, threadId);
                  await stepPreparation.checkpointBefore(threadId, runCheckpointLabel(prompt));
                }
                if (active.stopRequested) throw new WorkflowStoppedError();
                if (localProvider) {
                  // Save only prior history while preparation can still fail
                  // or be stopped. The optimistic prompt belongs to dispatch.
                  await persistLocalThread();
                  if (active.stopRequested) throw new WorkflowStoppedError();
                  const options = {
                    ...(remoteStep ? { remoteDelivery: remoteStep.metadata() } : localOwnerHandle ? { localOwnerHandle } : {}),
                    threadId, cwd: project.path, prompt: providerPrompt,
                    model: workflow.run.model || (workflow.run.provider === "claude" ? DEFAULT_CLAUDE_MODEL : DEFAULT_CURSOR_MODEL),
                    effort: workflow.run.ultra ? "ultra" as const : workflow.run.reasoningEffort,
                    permission: workflow.run.permission,
                    systemPrompt: withMythraCodeCompletionInstructions(systemPrompt, false),
                    attachments: [], interactive: source === "manual",
                  };
                  if (workflow.run.provider === "claude") {
                    const claudeOptions = { ...options, resume: claudeSessionStarted,
                      subagentMax: workflow.run.subagentsEnabled ? workflow.run.subagentMax : 0,
                      customAgents: workflow.run.subagentsEnabled ? current.customAgents : [],
                      skillsPluginPath: current.getSkillsPluginPath?.() };
                    if (active.stopRequested) throw new WorkflowStoppedError();
                    if (remoteStep) await remoteStep.beforeDispatch({ threadId, messageId: promptMessageId, provider: workflow.run.provider, permission: workflow.run.permission });
                    if (active.stopRequested) throw new WorkflowStoppedError();
                    appendPrompt();
                    turnDispatched = true;
                    const started = await startClaudeTurn(claudeOptions);
                    if (typeof started?.turnId !== "string" || !started.turnId.trim()) {
                      throw new Error("MYTHRA_DELIVERY_UNCERTAIN: Claude accepted the start without returning its turn identifier.");
                    }
                    nativeTurnAcknowledged = true;
                    claudeSessionStarted = true;
                    result = { turn: { id: started.turnId } };
                  } else {
                    const cursorOptions = { ...options, startRequestId: cursorAttempt?.owner.startRequestId, resumeSessionId: cursorSessionId };
                    if (active.stopRequested) throw new WorkflowStoppedError();
                    if (remoteStep) await remoteStep.beforeDispatch({ threadId, messageId: promptMessageId, provider: workflow.run.provider, permission: workflow.run.permission });
                    if (active.stopRequested) throw new WorkflowStoppedError();
                    appendPrompt();
                    turnDispatched = true;
                    const started = await startCursorTurn(cursorOptions);
                    if (typeof started?.turnId !== "string" || !started.turnId.trim()) {
                      throw new Error("MYTHRA_DELIVERY_UNCERTAIN: Cursor accepted the start without returning its turn identifier.");
                    }
                    nativeTurnAcknowledged = true;
                    if (started.superseded || started.stopped) {
                      // Accepted-but-stopped is not failed-to-start: the
                      // process may have edited files. Finalize only while
                      // this exact owner still owns the thread checkpoint.
                      if (cursorTurnCanSettle(threadId, started.turnId, cursorOptions.startRequestId)) {
                        if (started.stopped && !started.superseded) {
                          cursorSessionId = started.cursorSessionId;
                          localThread = depsRef.current.onLocalThreadUpdated?.(localThread!, cursorSessionId, workflow.run) ?? localThread;
                        }
                        if (!remote) await current.finalizeRunCheckpoint(threadId, started.turnId);
                      }
                      throw new WorkflowStoppedError();
                    }
                    cursorSessionId = started.cursorSessionId;
                    localThread = depsRef.current.onLocalThreadUpdated?.(localThread!, cursorSessionId, workflow.run) ?? localThread;
                    result = { turn: { id: started.turnId } };
                  }
                } else {
                  const params = turnStartParams(
                    { ...providerRun, systemPrompt },
                    threadId,
                    project.path,
                    [{ type: "text", text: providerPrompt, text_elements: [] }],
                    [],
                    source === "manual",
                    { systemPrompt, model: appServerModel },
                  );
                  if (active.stopRequested) throw new WorkflowStoppedError();
                  // Validate parameters before append; no await separates the
                  // last cancellation check, optimistic history and dispatch.
                  if (remoteStep) await remoteStep.beforeDispatch({ threadId, messageId: promptMessageId, provider: workflow.run.provider, permission: workflow.run.permission });
                  if (active.stopRequested) throw new WorkflowStoppedError();
                  appendPrompt();
                  turnDispatched = true;
                  result = await rpc<{ turn: Turn }>("turn/start", remoteStep ? { ...params, remoteDelivery: remoteStep.metadata() } : localOwnerHandle ? { ...params, localOwnerHandle } : params);
                  nativeTurnAcknowledged = true;
                }
                if (typeof result?.turn?.id !== "string" || !result.turn.id.trim()) {
                  active.deliveryUncertain = true;
                  throw new WorkflowDeliveryUncertainError();
                }
              } catch (reason) {
                const task = useTaskStore.getState().tasks[threadId];
                const runtimeObserved = Boolean(task?.activeTurnId
                  || task?.lastCompletedTurnId && task.lastCompletedTurnId !== active.completedTurnBeforeDispatch);
                if (turnDispatched && (active.deliveryUncertain || !nativeTurnAcknowledged && (runtimeObserved
                  || /^(?:Error:\s*)?MYTHRA_DELIVERY_UNCERTAIN:/.test(safeErrorText(reason))
                  || safeErrorText(reason) === "Codex App Server timed out while handling turn/start"))) {
                  // An unacknowledged request can still own a provider turn.
                  // Replaying the step or advancing the recipe could run two
                  // prompts against the same files and duplicate provider use.
                  active.deliveryUncertain = true;
                  // This recipe exclusively owns its new thread. If native
                  // events already supplied the ID, a concurrent Stop can
                  // still interrupt that exact turn despite the lost reply.
                  if (active.stopRequested) active.turnId = useTaskStore.getState().tasks[threadId]?.activeTurnId;
                  throw new WorkflowDeliveryUncertainError();
                }
                if (cursorAttempt && !nativeTurnAcknowledged) rejectCursorTurnStart(threadId, cursorAttempt);
                // No turn ever started, so no completion event will finalize
                // the snapshot; drop it instead of leaving it running forever.
                if (!nativeTurnAcknowledged) {
                  current.discardRunCheckpoint(threadId);
                  useTaskStore.getState().removeMessage(threadId, promptMessageId);
                }
                throw reason;
              }
              if (remoteStep) await remoteStep.accepted({ threadId, turnId: result.turn.id, provider: workflow.run.provider });
              remote?.stepAccepted?.(threadId);
              if (localOwnerHandle) rememberRemoteEngineOwner({ generation: 0, local: true, kind: "workflow", threadId, runId, ownerHandle: localOwnerHandle });
              active.turnId = result.turn?.id;
              if (useTaskStore.getState().tasks[threadId]?.lastCompletedTurnId !== active.turnId) {
                useTaskStore.getState().setActiveTurn(threadId, active.turnId);
                if (localProvider) useTaskStore.getState().setTaskStatus(threadId, "running");
              }
              if (active.stopRequested) {
                await interruptActiveTurn(active);
                throw new WorkflowStoppedError();
              }
              const signal = createActiveWaitSignal(active);
              try {
                await waitForWorkflowTurn(
                  threadId,
                  active.turnId,
                  signal,
                  current.turnTimeoutMs ?? 2 * 60 * 60_000,
                  () => { attemptTurnTimedOut = true; },
                );
              } finally {
                clearActiveWaitSignal(active, signal);
              }
              if (localProvider) await current.finalizeRunCheckpoint(threadId, active.turnId);
              await finishStepCheckpoint(active.turnId);
              active.turnId = undefined;
              const messages = useTaskStore.getState().tasks[threadId]?.messages.slice(beforeMessages) ?? [];
              stepOutput = [...messages].reverse().find((message) => message.role === "assistant")?.text.trim().slice(-12_000) ?? "";
            }
            if (active.stopRequested) throw new WorkflowStoppedError();
            steps = replaceStep(steps, step.id, {
              status: "completed",
              finishedAt: Date.now(),
              output: stepOutput,
              error: undefined,
            });
            publish({ steps });
            stepError = undefined;
            break;
          } catch (reason) {
            // A replayed/dispatched child may refuse before returning a new
            // delivery object. Never reinterpret that as a retryable attempt.
            if (remote && workflowErrorCode(reason) === "uncertain") active.deliveryUncertain = true;
            if (remoteStep) {
              await remoteStep.failure(reason);
              if (remoteStep.result().state === "uncertain") active.deliveryUncertain = true;
              await finishStepCheckpoint();
            }
            if (step.type === "command") {
              const activity = useTaskStore.getState().tasks[threadId]?.activities
                .find((item) => item.id === `workflow-${runId}-${step.id}`);
              // Checkpoint preparation, command dispatch and finalization can
              // all reject before the normal exit-code update. Do not leave
              // those attempts displayed as live after failure or Stop.
              if (activity?.status === "inProgress") {
                useTaskStore.getState().upsertActivity(threadId, {
                  ...activity,
                  status: !active.stopError && (active.stopRequested || isWorkflowStoppedError(reason)) ? "interrupted" : "failed",
                  detail: friendlyError(reason),
                });
              }
            }
            const turnTimedOut = attemptTurnTimedOut
              || isWorkflowTurnTimeoutError(reason)
              || (step.type === "agent"
                && Date.now() - attemptStartedAt >= (current.turnTimeoutMs ?? 2 * 60 * 60_000));
            if (turnTimedOut || active.stopRequested || isWorkflowStoppedError(reason)) await interruptActiveTurn(active);
            if (localProvider && active.turnId) await current.finalizeRunCheckpoint(threadId, active.turnId);
            active.processId = undefined;
            active.turnId = undefined;
            stepError = reason;
            // An agent turn that never started (turn/start rejected) leaves
            // the workflow thread in "starting" with no runtime event coming
            // to repair it. Reset it here whenever this attempt is terminal —
            // a retried attempt re-marks "starting" itself.
            const stopped = !active.deliveryUncertain && (active.stopRequested || isWorkflowStoppedError(reason));
            const willRetry = !stopped && !active.deliveryUncertain && attempt <= retry.count && !turnTimedOut;
            if (!willRetry && !active.deliveryUncertain && useTaskStore.getState().tasks[threadId]?.status === "starting") {
              useTaskStore.getState().setTaskStatus(
                threadId,
                stopped ? "interrupted" : "error",
                stopped ? undefined : friendlyError(reason),
              );
            }
            if (stopped) {
              throw new WorkflowStoppedError();
            }
            if (willRetry) {
              steps = replaceStep(steps, step.id, {
                status: "running",
                error: `${friendlyError(reason)} Retrying…`,
              });
              publish({ steps });
              await waitForRetry(active, retry.delaySeconds);
              continue;
            }
            steps = replaceStep(steps, step.id, {
              status: "failed",
              finishedAt: Date.now(),
              output: stepOutput,
              error: friendlyError(reason),
            });
            publish({ steps });
            break;
          }
        }

        if (localProvider) await persistLocalThread();
        if (stepError) {
          previousStatus = "failed";
          variables.previousStepStatus = "failed";
          variables.previousStepOutput = stepOutput || friendlyError(stepError);
          publish({ variables: { ...variables } });
          if (active.deliveryUncertain || !step.continueOnError) throw stepError;
          useTaskStore.getState().upsertActivity(threadId, {
            id: `workflow-warning-${runId}-${step.id}`,
            kind: "warning",
            title: `${step.name} failed; workflow continued`,
            detail: friendlyError(stepError),
            status: "failed",
          });
        } else {
          previousStatus = "completed";
          variables.previousStepStatus = "completed";
          variables.previousStepOutput = stepOutput;
          publish({ variables: { ...variables }, steps });
        }
      }

      const finishedAt = Date.now();
      if (threadId && !useTaskStore.getState().tasks[threadId]?.activeTurnId) {
        useTaskStore.getState().setTaskStatus(threadId, "completed");
      }
      publish({
        threadId,
        currentStep: workflow.steps.length,
        finishedAt,
        status: "completed",
        variables: { ...variables },
        steps,
      });
      current.updateWorkflow(workflow.id, (item) => ({
        ...item,
        lastRunAt: finishedAt,
        lastThreadId: threadId,
        unconfirmedThreadId: undefined,
        unconfirmedCompletedTurnId: undefined,
        unconfirmedBaselineUnknown: undefined,
        nextRunAt: source === "interval"
          ? nextWorkflowRunAt(item.trigger, finishedAt)
          : item.nextRunAt,
        consecutiveFailures: source === "interval" ? 0 : item.consecutiveFailures,
        updatedAt: finishedAt,
      }));
      void auditEvent("workflow.completed", {
        workflowId: workflow.id,
        source,
        stepCount: workflow.steps.length,
      }, threadId).catch(() => {});
      return threadId;
    } catch (reason) {
      remote?.failed(reason);
      const stopped = !active.stopError && !active.deliveryUncertain && (active.stopRequested || isWorkflowStoppedError(reason));
      const message = active.stopError ?? (stopped ? "Workflow was stopped." : friendlyError(reason));
      const finishedAt = Date.now();
      // A command-only recipe has no provider completion event to set a
      // terminal task status. Keep held follow-ups queued after Stop/failure.
      if (threadId && !active.deliveryUncertain && !useTaskStore.getState().tasks[threadId]?.activeTurnId) {
        useTaskStore.getState().setTaskStatus(threadId, stopped ? "interrupted" : "error", stopped ? undefined : message);
      }
      if (localProvider) await persistLocalThread().catch((error) => current.onError(`Workflow transcript save failed: ${friendlyError(error)}`));
      steps = steps.map((step) => step.status !== "running" ? step : {
        ...step,
        status: stopped ? "interrupted" : "failed",
        finishedAt,
        error: message,
      });
      publish({
        threadId,
        finishedAt,
        status: stopped ? "interrupted" : "failed",
        error: message.slice(0, 300),
        variables: { ...variables },
        steps,
      });
      current.updateWorkflow(workflow.id, (item) => {
        if (active.deliveryUncertain && threadId) {
          return {
            ...item,
            unconfirmedThreadId: threadId,
            unconfirmedCompletedTurnId: active.completedTurnBeforeDispatch,
            // Preserve a recipe edited while this run was preparing. The
            // ownership latch still prevents it from replaying unknown work.
            ...(item === storedWorkflow ? { enabled: false, lastRunAt: finishedAt, lastThreadId: threadId, updatedAt: finishedAt } : {}),
          };
        }
        const consecutiveFailures = stopped
          ? item.consecutiveFailures ?? 0
          : (item.consecutiveFailures ?? 0) + 1;
        return {
          ...item,
          lastRunAt: finishedAt,
          lastThreadId: threadId ?? item.lastThreadId,
          nextRunAt: source === "interval"
            ? stopped
              ? nextWorkflowRunAt(item.trigger, finishedAt)
              : nextWorkflowFailureAt(item.trigger, consecutiveFailures, finishedAt)
            : item.nextRunAt,
          consecutiveFailures: source === "interval" ? consecutiveFailures : item.consecutiveFailures,
          updatedAt: finishedAt,
        };
      });
      void auditEvent(stopped ? "workflow.interrupted" : "workflow.failed", {
        workflowId: workflow.id,
        source,
        error: message,
      }, threadId).catch(() => {});
      if (source === "manual" && !stopped) current.onError(message);
      return threadId;
    } finally {
      active.waitController?.abort();
      // A completed stamped Stop may already have forgotten this owner while
      // checkpoint finalization was awaiting. Never resurrect that lifetime.
      if (localOwnerHandle && !localOwnerRegistered) rememberRemoteEngineOwner({ generation: 0, local: true, kind: "workflow", threadId: threadId ?? `preparing:${runId}`, runId, ownerHandle: localOwnerHandle });
      const ownerFinished = remote ? await remote.finish() : localOwnerHandle ? await finishRemoteEngineOwner(localOwnerHandle) : true;
      if ((remote || localOwnerHandle) && !ownerFinished && !active.stopRequested) {
        active.deliveryUncertain = true;
        publish({ status: "failed", error: "This workflow's native owners have not confirmed completion. Inspect or Stop it on the host.", finishedAt: Date.now() });
      }
      if ((!remote && !localOwnerHandle) || ownerFinished) runningRef.current.delete(workflowId);
      if (threadId && ((!remote && !localOwnerHandle) || ownerFinished || active.stopRequested) && useTaskStore.getState().workflowOwners[threadId]?.runId === runId) {
        useTaskStore.getState().setWorkflowOwner(threadId, null);
      }
    }
  }, []);

  useEffect(() => {
    const check = () => {
      const now = Date.now();
      const current = depsRef.current;
      for (const workflow of current.workflows) {
        if (!workflow.enabled) continue;
        if (workflow.trigger.type === "manual") continue;
        // Preflight normalizes every step and validates the full recipe. Its
        // result cannot affect a future interval or an app-start run already
        // considered this session, so avoid rebuilding those recipes per tick.
        if (workflow.trigger.type === "interval" && (workflow.nextRunAt ?? 0) > now) continue;
        if (workflow.trigger.type === "app-start" && appStartRef.current.has(workflow.id)) continue;
        const preflight = workflowPreflight(current, workflow);
        if (!preflight.ready) {
          if (!preflight.retryWhenReady) {
            const source = workflow.trigger.type === "app-start" ? "app-start" : "interval";
            const due = workflow.trigger.type === "app-start"
              ? !appStartRef.current.has(workflow.id)
              : (workflow.nextRunAt ?? 0) <= now;
            if (due) {
              current.recordRun({
                id: crypto.randomUUID(),
                workflowId: workflow.id,
                workflowName: workflow.name,
                projectId: workflow.projectId,
                source,
                startedAt: now,
                finishedAt: now,
                currentStep: 0,
                stepCount: workflow.steps.length,
                status: "failed",
                error: preflight.message,
              });
              void auditEvent("workflow.preflightFailed", {
                workflowId: workflow.id,
                source,
                error: preflight.message,
              }).catch(() => {});
            }
            if (workflow.trigger.type === "interval" && due) {
              current.updateWorkflow(workflow.id, (item) => ({
                ...item,
                nextRunAt: nextWorkflowRunAt(item.trigger, now),
                updatedAt: now,
              }));
            }
            if (workflow.trigger.type === "app-start") appStartRef.current.add(workflow.id);
          }
          continue;
        }
        if (workflow.trigger.type === "interval" && (workflow.nextRunAt ?? 0) <= now) {
          void runWorkflow(workflow.id, "interval");
        }
        if (workflow.trigger.type === "app-start" && !appStartRef.current.has(workflow.id)) {
          appStartRef.current.add(workflow.id);
          void runWorkflow(workflow.id, "app-start");
        }
      }
    };
    check();
    const timer = window.setInterval(check, 30_000);
    return () => window.clearInterval(timer);
  }, [runWorkflow, deps.runtimeAvailable, deps.chatGptConnected, deps.lmStudioReady, deps.openRouterReady, deps.claudeReady, deps.cursorReady]);

  return { runWorkflow, stopWorkflow, stopWorkflowRun };
}
