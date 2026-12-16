import { checkpointUnlessRemote } from "../remote/host/remoteCheckpoint";
import {
  claimOccurrence, createAutomationDriver, createAutomationTargets, sameAutomationPath, validAutomationRun,
  type AutomationRegistry,
} from "./automationDriver";
import { startCodexTurn, turnDispatchPending, TurnDispatchConflict } from "./turnDispatch";
import { auditEvent, rpc, runtimeInstanceId, runtimeThreadState } from "../codex";
import { useTaskStore } from "../taskStore";
import { scheduleRunSnapshot, threadResumeParams, threadStartParams, turnStartParams } from "../turnConfig";
import { admitBudgetTurn, prepareBudget, spendingEnabled } from "../spending";
import type { LMStudioModel } from "../lmStudio";
import { OPENAI_CUSTOM_NAME, type OpenAiCustomModel } from "../openaiCustom";
import type { ResolvedSkillPrompts } from "../skills";
import { SkillDependencyError } from "../skillDependencies";
import { appendCurrentLearnedPreferences } from "../currentLearnedPreferences";
import { appendProjectKnowledge } from "../projectKnowledge";
import { appendInstructionFileContext, providerKeepsInstructionSnapshots, reportSkippedInstructionFiles } from "../instructionFileContext";
import { safeErrorText } from "../errors";
import { providerFromThread } from "../threadProvider";
import { localScheduleTimeZone, nextScheduledRunAt } from "../schedules";
import { planSubagentCapabilities, recordSubagentCapabilities, subagentCapabilitySignature } from "../threadCapabilities";
import { isActiveAgentRecord } from "../subAgentActivity";
import { parentRunHoldsThread } from "../parentRun";
import { parentAutoCompactionUnavailableReason } from "../threadSubagentSettings";
import type { AppSettings, Project, Provider, ScheduleRunRecord, ScheduleRunSettings, ScheduledTask, Thread } from "../../types";

export interface SchedulerDeps {
  schedules: ScheduledTask[];
  updateSchedule: (id: string, patch: (current: ScheduledTask) => ScheduledTask) => void;
  projects: Project[];
  chatWorkspace?: Project | null;
  settings: AppSettings;
  runtimeAvailable: boolean;
  /** OpenAI can run: a ChatGPT sign-in or an OpenAI API key. */
  chatGptConnected: boolean;
  openRouterReady: boolean;
  lmStudioReady?: boolean;
  lmStudioModels?: LMStudioModel[];
  openAiCustomReady?: boolean;
  openAiCustomModels?: OpenAiCustomModel[];
  ensureSkillRoots: () => Promise<void>;
  resolveSkillPrompt: (message: string) => Promise<string>;
  resolveSkillPrompts?: (message: string, systemPrompt: string, mentionSource?: string) => Promise<ResolvedSkillPrompts>;
  bindThreadToProject: (threadId: string, projectPath: string) => void;
  /** Reused conversations can execute in an isolated project worktree. */
  executionPathFor?: (threadId: string, logicalPath: string) => string;
  /** Isolated worktrees also need access to their shared Git metadata. */
  extraRootsForThread?: (threadId: string) => string[];
  /** Automatic pre-turn file snapshot, same lifecycle user turns get. */
  beginRunCheckpoint: (threadId: string, workspacePath: string, prompt: string, provider: Provider, model: string) => Promise<string | undefined>;
  discardRunCheckpoint: (threadId: string, expectedCheckpointId?: string) => void;
  onThreadStarted: (project: Project) => void;
  /** Persist fresh-thread defaults before any turn preparation can fail. */
  onThreadCreated?: (threadId: string, project: Project, options?: { autoCompactTokens?: number }) => void;
  prepareNewThreadGit?: (threadId: string, workspace: Project, enabled: boolean) => Promise<boolean>;
  /** App owns the shared-runtime reservation and complete cross-thread guards. */
  restartRuntimeForCapabilities?: (threadId: string, allowOwnStarting?: boolean) => Promise<string>;
  /** Reflect the admitted off policy and own window, including provider-default clearing. */
  onThreadDelegationDisabled?: (threadId: string, options: { autoCompactTokens?: number }) => void;
  /** Includes durable/unresolved native children that may not have loaded tasks. */
  threadBusyReason?: (threadId: string, ignoreOwnStarting?: boolean) => string | null;
  /** A reused conversation that must not be revived, such as an archived one. */
  threadUnavailableReason?: (threadId: string) => string | null;
  recordRun: (run: ScheduleRunRecord) => void;
}

interface SchedulePreparation {
  scheduled: ScheduledTask;
  matchesTarget: (deps: SchedulerDeps) => boolean;
  legacyRun?: string;
  targetRevoked: boolean;
  revoked: boolean;
}

class RevokedSchedulePreparation extends Error {
  constructor() {
    super("Scheduled run stopped before starting because its schedule or execution target changed.");
  }
}

class BusyScheduleThread extends Error {}

function scheduleThreadIsBusy(threadId: string, ownsStartingStatus = false): boolean {
  const state = useTaskStore.getState();
  const task = state.tasks[threadId];
  return Boolean(turnDispatchPending(threadId) || state.workflowOwners[threadId] || task?.activeTurnId || parentRunHoldsThread(state.parentRuns[threadId])
    || state.statuses[threadId] === "running"
    || (!ownsStartingStatus && state.statuses[threadId] === "starting"));
}

function preparationIsCurrent(preparation: SchedulePreparation, deps: SchedulerDeps, registry?: AutomationRegistry): boolean {
  if (preparation.revoked) return false;
  const scheduled = deps.schedules.find((item) => item.id === preparation.scheduled.id);
  // Schedule mutations are immutable. Remember replacement, not only the final
  // enabled value: disabling and re-enabling cannot revive an earlier attempt.
  if (scheduled !== preparation.scheduled || !scheduled.enabled) return false;
  if (!preparation.matchesTarget(deps)) {
    preparation.targetRevoked = true;
    return false;
  }
  if (!preparation.legacyRun) return true;
  try {
    return JSON.stringify(scheduleRunSnapshot(registry?.getSettings() ?? deps.settings)) === preparation.legacyRun;
  } catch {
    return false;
  }
}

/**
 * Fires enabled schedules while the app is open. Each run uses the settings
 * snapshot captured when the schedule was created (falling back to the current
 * settings for schedules created before snapshots existed) and never issues
 * approval requests, since nobody may be present to answer them.
 */
export function createScheduler(registry?: AutomationRegistry) {
  const running = new Map<string, SchedulePreparation>();
  const consumed = new WeakSet<ScheduledTask>();
  const targets = createAutomationTargets();
  const projectsFor = (deps: SchedulerDeps) => registry?.getProjects() ?? deps.projects;
  const chatFor = (deps: SchedulerDeps) => registry?.getChatWorkspace ? registry.getChatWorkspace() : deps.chatWorkspace;
  const resolveProject = (scheduled: ScheduledTask, deps: SchedulerDeps) => scheduled.projectId === null
    ? chatFor(deps) : projectsFor(deps).find((item) => item.id === scheduled.projectId);
  const driver = createAutomationDriver<SchedulerDeps>({
    registry,
    tick,
    onChange(deps) {
      if (deps) targets.observe(deps.schedules, projectsFor(deps), chatFor(deps));
      // Once revoked, restoring the old inputs cannot resurrect a preparation.
      for (const preparation of running.values()) {
        if (!deps || !preparationIsCurrent(preparation, deps, registry)) preparation.revoked = true;
      }
    },
    readyKey: (deps) => [deps.runtimeAvailable, deps.chatGptConnected, deps.lmStudioReady, deps.openRouterReady, deps.openAiCustomReady, chatFor(deps)?.id],
  });

  async function runScheduledTask(scheduled: ScheduledTask) {
    const current = driver.inputs();
    if (running.has(scheduled.id) || consumed.has(scheduled)) return;
    if (scheduled.unconfirmedThreadId) {
      if (scheduled.unconfirmedBaselineUnknown) return;
      const task = useTaskStore.getState().tasks[scheduled.unconfirmedThreadId];
      // A missing/restored-idle task is not evidence that a dispatched turn
      // settled. The durable latch also survives renderer reloads and edits.
      if (!task || task.activeTurnId || !task.lastCompletedTurnId
        || task.lastCompletedTurnId === scheduled.unconfirmedCompletedTurnId
        || !["completed", "interrupted", "error"].includes(task.status)) return;
    }
    const updateOwnedSchedule = (patch: (item: ScheduledTask) => ScheduledTask) => {
      consumed.add(scheduled);
      driver.inputs().updateSchedule(scheduled.id, (item) => item === scheduled && item.enabled ? patch(item) : item);
    };
    const disable = (error: string) => {
      updateOwnedSchedule((item) => ({ ...item, enabled: false }));
      driver.inputs().recordRun({
        id: crypto.randomUUID(),
        scheduleId: scheduled.id,
        scheduleName: scheduled.name,
        projectId: scheduled.projectId,
        at: Date.now(),
        status: "failed",
        error,
      });
      void auditEvent("schedule.failed", { scheduleId: scheduled.id, error }).catch(() => {});
    };
    const changedTarget = "The folder, scheduled conversation or provider changed. Review the target before enabling this schedule again.";
    const target = resolveProject(scheduled, current);
    if (!target) {
      // The chat workspace is established asynchronously during startup.
      if (scheduled.projectId === null) return;
      return disable("This schedule's project was removed from Mythra Code, so the schedule was disabled.");
    }
    if (targets.changed(scheduled, target)) return disable(changedTarget);
    const project = { ...target };
    const settings = registry?.getSettings() ?? current.settings;
    let run: ScheduleRunSettings;
    try {
      run = scheduled.run === undefined ? scheduleRunSnapshot(settings) : { ...scheduled.run };
    } catch (error) {
      return disable(`Review this schedule's settings before enabling it again. ${safeErrorText(error)}`);
    }
    if (!validAutomationRun(run)) return disable("Review this schedule's saved provider, model and permissions before enabling it again.");
    if (run.provider === "claude" || run.provider === "cursor") {
      const error = `${run.provider === "cursor" ? "Cursor" : "Claude"} scheduled tasks are not enabled yet. Use an OpenAI, ${OPENAI_CUSTOM_NAME}, OpenRouter, or LM Studio schedule.`;
      updateOwnedSchedule((item) => ({
        ...item,
        nextRunAt: nextScheduledRunAt(item),
      }));
      current.recordRun({
        id: crypto.randomUUID(),
        scheduleId: scheduled.id,
        scheduleName: scheduled.name,
        projectId: scheduled.projectId,
        at: Date.now(),
        status: "failed",
        error,
      });
      void auditEvent("schedule.failed", { scheduleId: scheduled.id, error }).catch(() => {});
      return;
    }
    if (run.provider === "openai_custom" && !run.model.trim()) return disable(`Choose a model for ${OPENAI_CUSTOM_NAME} before enabling this schedule again.`);
    if (!current.runtimeAvailable) return;
    if (run.provider === "openai" && !current.chatGptConnected) return;
    if (run.provider === "openrouter" && !current.openRouterReady) return;
    if (run.provider === "lmstudio" && !current.lmStudioReady) return;
    if (run.provider === "openai_custom" && !current.openAiCustomReady) return;
    const reuseThread = scheduled.threadMode === "reuse" && Boolean(scheduled.lastThreadId);
    const executionPath = reuseThread && scheduled.lastThreadId
      ? current.executionPathFor?.(scheduled.lastThreadId, project.path) ?? project.path
      : project.path;
    const extraRoots = reuseThread && scheduled.lastThreadId
      ? [...(current.extraRootsForThread?.(scheduled.lastThreadId) ?? [])] : [];
    const originalBinding = reuseThread && scheduled.lastThreadId ? registry?.getThreadProjectPath?.(scheduled.lastThreadId) : undefined;
    const originalTree = reuseThread && scheduled.lastThreadId ? registry?.getThreadWorktree?.(scheduled.lastThreadId) : undefined;
    let reusingExecutionPath = reuseThread;
    let createdFreshThread = false;
    const preparationAnchors = new Map<string, { activeTurnId?: string; pendingTurnStartOrder?: number }>();
    const busyReason = (threadId: string, ownStarting = false): string | null => {
      const state = useTaskStore.getState();
      const task = state.tasks[threadId];
      const unavailable = driver.inputs().threadUnavailableReason?.(threadId);
      if (unavailable) return unavailable;
      const external = driver.inputs().threadBusyReason?.(threadId, ownStarting);
      if (external) return external;
      if (scheduleThreadIsBusy(threadId, ownStarting) || state.statuses[threadId] === "running" || state.statuses[threadId] === "starting" && !ownStarting
        || state.workflowOwners[threadId] || task?.approvals.length || task?.agents.some((agent) => isActiveAgentRecord(agent.status))
        || ownStarting && (task?.activeTurnId !== preparationAnchors.get(threadId)?.activeTurnId
          || task?.pendingTurnStartOrder !== preparationAnchors.get(threadId)?.pendingTurnStartOrder)) {
        return "Finish or stop this thread and every sub-agent before starting a scheduled turn.";
      }
      return null;
    };
    const unavailable = reuseThread && scheduled.lastThreadId ? current.threadUnavailableReason?.(scheduled.lastThreadId) : null;
    if (unavailable) {
      // Reviving a removed conversation would run it outside the inbox. Report
      // the skipped run instead of retrying silently every minute.
      updateOwnedSchedule((item) => ({ ...item, nextRunAt: nextScheduledRunAt(item) }));
      current.recordRun({
        id: crypto.randomUUID(),
        scheduleId: scheduled.id,
        scheduleName: scheduled.name,
        projectId: scheduled.projectId,
        threadId: scheduled.lastThreadId,
        at: Date.now(),
        status: "failed",
        error: unavailable,
      });
      void auditEvent("schedule.failed", { scheduleId: scheduled.id, error: unavailable }).catch(() => {});
      return;
    }
    if (reuseThread && scheduled.lastThreadId && busyReason(scheduled.lastThreadId)) {
      // A recurring prompt must never collide with the previous unattended
      // turn in the same conversation. Retry soon without creating a second
      // thread or recording a misleading failed run.
      updateOwnedSchedule((item) => ({ ...item, nextRunAt: Date.now() + 60_000 }));
      return;
    }
    let startedThreadId: string | undefined;
    let bound = false;
    const preparation: SchedulePreparation = {
      scheduled,
      matchesTarget(live) {
        const currentProject = resolveProject(scheduled, live);
        if (!currentProject || currentProject.id !== project.id || !sameAutomationPath(currentProject.path, project.path)
          || targets.changed(scheduled, currentProject)) return false;
        const threadId = reusingExecutionPath ? scheduled.lastThreadId : startedThreadId;
        if (!threadId) return true;
        const binding = registry?.getThreadProjectPath?.(threadId);
        if (registry?.getThreadProjectPath && (binding || bound || reusingExecutionPath && originalBinding)
          && !sameAutomationPath(binding, project.path)) return false;
        const path = live.executionPathFor?.(threadId, project.path) ?? project.path;
        const roots = live.extraRootsForThread?.(threadId) ?? [];
        if (!sameAutomationPath(path, executionPath) || roots.length !== extraRoots.length
          || roots.some((root, i) => !sameAutomationPath(root, extraRoots[i]))) return false;
        const tree = registry?.getThreadWorktree?.(threadId);
        if (Boolean(tree) !== Boolean(originalTree)) return false;
        if (tree && (tree.threadId !== threadId || tree.projectId !== project.id || !sameAutomationPath(tree.projectPath, project.path)
          || tree.createdAt !== originalTree?.createdAt || tree.status === "removed" || tree.status === "missing"
          || !sameAutomationPath(tree.path, executionPath) || !extraRoots.some((root) => sameAutomationPath(root, tree.gitDir)))) return false;
        const taskPath = useTaskStore.getState().tasks[threadId]?.workspacePath;
        return !taskPath || sameAutomationPath(taskPath, executionPath);
      },
      ...(scheduled.run ? {} : { legacyRun: JSON.stringify(run) }),
      targetRevoked: false,
      revoked: false,
    };
    running.set(scheduled.id, preparation);
    const assertCurrent = () => {
      const live = driver.inputs();
      if (!preparationIsCurrent(preparation, live, registry)) {
        preparation.revoked = true;
        throw new RevokedSchedulePreparation();
      }
    };
    let ownsStartingStatus = false;
    let ownedCheckpointId: string | undefined;
    let pendingMessageId: string | undefined;
    let pendingMessageOrder: number | undefined;
    let completedTurnBeforeDispatch: string | undefined;
    let observedRuntimeAfterDispatch = false;
    let unconfirmedAcknowledgement = false;
    let turnDispatched = false;
    let turnStarted = false;
    const assertIdle = (threadId: string, ownStarting = false) => {
      if (ownStarting && !stillOwnsStartingStatus(threadId)) throw new RevokedSchedulePreparation();
      if (scheduleThreadIsBusy(threadId, ownStarting)) throw new BusyScheduleThread();
      const reason = busyReason(threadId, ownStarting);
      if (reason) throw new Error(reason);
    };
    const claimPreparation = (threadId: string) => {
      const state = useTaskStore.getState();
      state.ensureTask(threadId, executionPath);
      state.setTaskStatus(threadId, "starting");
      ownsStartingStatus = true;
      const task = useTaskStore.getState().tasks[threadId];
      preparationAnchors.set(threadId, { activeTurnId: task?.activeTurnId, pendingTurnStartOrder: task?.pendingTurnStartOrder });
    };
    const stillOwnsStartingStatus = (threadId: string) => {
      const state = useTaskStore.getState();
      const task = state.tasks[threadId];
      const anchor = preparationAnchors.get(threadId);
      return ownsStartingStatus && state.statuses[threadId] === "starting" && anchor
        && !task?.activeTurnId && !state.workflowOwners[threadId]
        && task?.activeTurnId === anchor.activeTurnId && task?.pendingTurnStartOrder === anchor.pendingTurnStartOrder;
    };
    let ticket: Awaited<ReturnType<typeof claimOccurrence>> = null;
    try {
      assertCurrent();
      ticket = await claimOccurrence("prompt", scheduled.id, scheduled.nextRunAt);
      assertCurrent();
      if (!ticket) {
        const error = "This prompt may already have run before the window reloaded. Check the thread before enabling this schedule again.";
        updateOwnedSchedule((item) => ({ ...item, enabled: false }));
        driver.inputs().recordRun({
          id: crypto.randomUUID(), scheduleId: scheduled.id, scheduleName: scheduled.name,
          projectId: scheduled.projectId, at: Date.now(), status: "failed", error,
        });
        return;
      }
      const compactionReason = parentAutoCompactionUnavailableReason(run.provider, run.autoCompactTokens);
      if (compactionReason) throw new Error(compactionReason);
      // App-stored prompts are retired: a stored snapshot's prompt text is
      // ignored, and the instruction files are read fresh below.
      const resolved: ResolvedSkillPrompts = current.resolveSkillPrompts
        ? await current.resolveSkillPrompts(scheduled.prompt, "")
        : { prompt: await current.resolveSkillPrompt(scheduled.prompt), systemPrompt: "" };
      assertCurrent();
      // Instruction files at the run's folder, then learned preferences.
      let skippedFiles: string[] = [];
      const prepareSystemPrompt = async (folder: string, check: () => void) => {
        const skipped: string[] = [];
        const withFiles = await appendInstructionFileContext(
          resolved.systemPrompt, scheduled.projectId === null ? null : folder, run.provider, check,
          (warning) => skipped.push(warning), project.path,
        );
        skippedFiles = skipped;
        check();
        const keepsSnapshots = providerKeepsInstructionSnapshots(run.provider);
        const withKnowledge = appendProjectKnowledge(withFiles, scheduled.projectId, project.path, keepsSnapshots);
        return appendCurrentLearnedPreferences(withKnowledge, scheduled.projectId, keepsSnapshots);
      };
      await current.ensureSkillRoots();
      assertCurrent();
      // Reserve reused threads before selected-file disk work so Stop still
      // owns the preparation, without refreshing the runtime to read files.
      if (reuseThread && scheduled.lastThreadId) {
        assertIdle(scheduled.lastThreadId);
        startedThreadId = scheduled.lastThreadId;
        claimPreparation(scheduled.lastThreadId);
      }
      const projectSystemPrompt = await prepareSystemPrompt(executionPath, () => {
        assertCurrent();
        if (reuseThread && scheduled.lastThreadId) assertIdle(scheduled.lastThreadId, true);
      });
      assertCurrent();
      const budget = spendingEnabled() ? await prepareBudget(run.provider, run.model, reuseThread ? scheduled.lastThreadId : undefined) : undefined;
      assertCurrent();
      const providerPrompt = resolved.prompt;
      // Scheduled roots retain their off policy on every iteration, including
      // old snapshots that predate thread-local delegation authority.
      const runtimeRun = { ...run, systemPrompt: "", subagentsEnabled: false, subagentEngine: "mythra" as const, nativeSubagentOptions: undefined };
      const modelContextWindow = run.provider === "lmstudio"
        ? current.lmStudioModels?.find((entry) => entry.id === run.model)?.maxContextLength
        : run.provider === "openai_custom" ? current.openAiCustomModels?.find((entry) => entry.id === run.model)?.contextWindow
        : undefined;
      const capabilities = subagentCapabilitySignature(
        { subagentsEnabled: false, subagentMax: 1, autoCompactTokens: run.autoCompactTokens },
        { provider: run.provider, lmStudioBaseUrl: run.lmStudioBaseUrl, modelContextWindow },
      );
      const startFreshThread = async () => {
        assertCurrent();
        // A replacement conversation may only use the original working
        // folder. Losing an isolated thread never grants its parent folder.
        if (!sameAutomationPath(executionPath, project.path) || extraRoots.length) {
          preparation.targetRevoked = true;
          throw new RevokedSchedulePreparation();
        }
        reusingExecutionPath = false;
        const instance = await runtimeInstanceId();
        assertCurrent();
        const started = await rpc<{ thread: Thread; model?: unknown }>("thread/start", threadStartParams(runtimeRun, project.path, {
          serviceName: "Mythra Code",
          modelContextWindow,
          interactive: false,
          perTurnSystemPrompt: true,
        }));
        startedThreadId = started.thread.id;
        createdFreshThread = true;
        current.onThreadCreated?.(started.thread.id, project, { autoCompactTokens: run.autoCompactTokens });
        recordSubagentCapabilities(started.thread.id, instance, capabilities);
        assertCurrent();
        return started;
      };
      let started: { thread: Thread; model?: unknown };
      if (reuseThread && scheduled.lastThreadId) {
        const threadId = scheduled.lastThreadId;
        assertIdle(threadId, true);
        const runtime = await runtimeThreadState(threadId);
        assertCurrent();
        assertIdle(threadId, true);
        const plan = planSubagentCapabilities(threadId, runtime.instance, capabilities, runtime.loaded);
        let instance = runtime.instance;
        if (plan.restartRuntime) {
          const restart = driver.inputs().restartRuntimeForCapabilities;
          if (!restart) throw new Error("This scheduled thread needs a safe runtime refresh before delegation can be disabled. The scheduled prompt was not sent.");
          instance = await restart(threadId, true);
          assertCurrent();
          assertIdle(threadId, true);
        }
        try {
          assertCurrent();
          assertIdle(threadId, true);
          started = await rpc<{ thread: Thread; model?: unknown }>("thread/resume", threadResumeParams(
            runtimeRun,
            scheduled.lastThreadId,
            executionPath,
            { modelContextWindow, refreshRuntimeConfig: true, interactive: false, perTurnSystemPrompt: true,
              additionalWorkspaceRoots: extraRoots },
          ));
          if (started.thread.id !== threadId) {
            preparation.targetRevoked = true;
            throw new RevokedSchedulePreparation();
          }
          recordSubagentCapabilities(started.thread.id, instance, capabilities);
          startedThreadId = started.thread.id;
          assertCurrent();
        } catch (reason) {
          // A revoked resume must not create a replacement conversation.
          assertCurrent();
          if (reason instanceof BusyScheduleThread || reason instanceof RevokedSchedulePreparation) throw reason;
          // The user may have deleted the earlier run's conversation. Keep the
          // schedule useful by establishing a new thread that later triggers
          // can reuse, rather than failing forever on a stale id.
          const message = reason instanceof Error ? reason.message : String(reason);
          if (!/no rollout found for thread id|thread.{0,30}(?:not found|does not exist|missing)|unknown thread/i.test(message)) {
            if (scheduleThreadIsBusy(threadId, true)) throw new BusyScheduleThread();
            throw reason;
          }
          const competingClaim = busyReason(threadId, true);
          if (competingClaim) throw new Error(competingClaim);
          assertIdle(threadId, true);
          useTaskStore.getState().setTaskStatus(threadId, "completed");
          startedThreadId = undefined;
          started = await startFreshThread();
        }
      } else {
        started = await startFreshThread();
      }
      startedThreadId = started.thread.id;
      assertCurrent();
      if ((started.thread.cwd && !sameAutomationPath(started.thread.cwd, executionPath))
        || providerFromThread(started.thread, run.provider) !== run.provider) {
        preparation.targetRevoked = true;
        throw new RevokedSchedulePreparation();
      }
      assertIdle(started.thread.id, reuseThread && started.thread.id === scheduled.lastThreadId);
      current.bindThreadToProject(started.thread.id, project.path);
      bound = true;
      claimPreparation(started.thread.id);
      assertCurrent();
      if (!stillOwnsStartingStatus(started.thread.id)) throw new RevokedSchedulePreparation();
      assertIdle(started.thread.id, true);
      const initializeNewThreadGit = createdFreshThread && !project.isChat && settings.automaticGitInitialization === true
        && (registry?.getSettings() ?? driver.inputs().settings).automaticGitInitialization === true;
      // Snapshot before the unattended turn edits anything; the Codex event
      // router finalizes it on turn completion like any user turn.
      try {
        assertCurrent();
        if (!initializeNewThreadGit) ownedCheckpointId = await checkpointUnlessRemote([started.thread.id], project.isChat ? null : started.thread.id, () => current.beginRunCheckpoint(started.thread.id, executionPath, scheduled.prompt, run.provider, run.model));
        assertCurrent();
        assertIdle(started.thread.id, true);
        const model = started.model;
        const params = turnStartParams({ ...runtimeRun, systemPrompt: projectSystemPrompt }, started.thread.id, executionPath, [
          { type: "text", text: providerPrompt, text_elements: [] },
        ], extraRoots, false,
        { systemPrompt: projectSystemPrompt, model: typeof model === "string" ? model : undefined });
        current.onThreadDelegationDisabled?.(started.thread.id, { autoCompactTokens: run.autoCompactTokens });
        assertIdle(started.thread.id, true);
        assertCurrent();
        // Show the captured prompt before optional Git setup. Failed/stopped
        // starts remove it through the existing undelivered-prompt cleanup.
        pendingMessageId = `scheduled-${crypto.randomUUID()}`;
        completedTurnBeforeDispatch = useTaskStore.getState().tasks[started.thread.id]?.lastCompletedTurnId;
        useTaskStore.getState().appendUserMessage(started.thread.id, { id: pendingMessageId, role: "user", text: scheduled.prompt, skillReferences: resolved.skillReferences, skillsFolder: resolved.skillsFolder, skillDependencies: resolved.skillDependencies });
        pendingMessageOrder = useTaskStore.getState().tasks[started.thread.id]?.messages.find((message) => message.id === pendingMessageId)?.timelineOrder;
        const task = useTaskStore.getState().tasks[started.thread.id];
        preparationAnchors.set(started.thread.id, { activeTurnId: task?.activeTurnId, pendingTurnStartOrder: task?.pendingTurnStartOrder });
        if (initializeNewThreadGit) {
          await current.prepareNewThreadGit?.(started.thread.id, project, true);
          assertCurrent();
          assertIdle(started.thread.id, true);
          ownedCheckpointId = await checkpointUnlessRemote([started.thread.id], project.isChat ? null : started.thread.id, () => current.beginRunCheckpoint(started.thread.id, executionPath, scheduled.prompt, run.provider, run.model));
        }
        assertCurrent();
        assertIdle(started.thread.id, true);
        admitBudgetTurn(started.thread.id, run.provider, budget);
        turnDispatched = true;
        const result = await startCodexTurn<{ turn?: { id?: string } }>(params);
        if (typeof result?.turn?.id !== "string" || !result.turn.id.trim()) {
          throw new Error("MYTHRA_DELIVERY_UNCERTAIN: The runtime accepted the start without returning its turn identifier.");
        }
        reportSkippedInstructionFiles(started.thread.id, skippedFiles, result.turn.id);
      } catch (reason) {
        if (reason instanceof TurnDispatchConflict) {
          turnDispatched = false;
          reason = new BusyScheduleThread();
        }
        // The client identity is reconciled locally from the native prompt
        // echo, not transmitted as a request ID. Use it only when no competing
        // local prompt entered this reserved start; otherwise the same text
        // could belong to that prompt. A new active turn alone is ambiguous.
        const task = useTaskStore.getState().tasks[started.thread.id];
        const competingPrompt = task?.messages.some((message) => message.role === "user"
          && message.clientMessageId && message.clientMessageId !== pendingMessageId
          && message.text === scheduled.prompt
          && pendingMessageOrder !== undefined && (message.timelineOrder ?? -1) >= pendingMessageOrder);
        const acceptedMessage = turnDispatched && pendingMessageId && !competingPrompt
          ? task?.messages.find((message) =>
            message.clientMessageId === pendingMessageId && message.id !== pendingMessageId
            && message.turnId && message.turnId !== completedTurnBeforeDispatch)
          : undefined;
        if (!acceptedMessage) {
          observedRuntimeAfterDispatch = turnDispatched && Boolean(task?.activeTurnId
            || (task?.lastCompletedTurnId && task.lastCompletedTurnId !== completedTurnBeforeDispatch));
          const message = reason instanceof Error ? reason.message : reason;
          unconfirmedAcknowledgement = turnDispatched && (observedRuntimeAfterDispatch
            || /^(?:Error:\s*)?MYTHRA_DELIVERY_UNCERTAIN:/.test(safeErrorText(reason))
            || message === "Codex App Server timed out while handling turn/start");
          if (pendingMessageId && !unconfirmedAcknowledgement) {
            const ownsPendingStart = stillOwnsStartingStatus(started.thread.id);
            useTaskStore.getState().removeMessage(started.thread.id, pendingMessageId);
            // Removing our undelivered prompt also clears its pending order.
            // Keep the preparation receipt aligned without adopting another
            // turn's claim so cleanup can settle only our own starting status.
            if (ownsPendingStart) {
              const task = useTaskStore.getState().tasks[started.thread.id];
              preparationAnchors.set(started.thread.id, { activeTurnId: task?.activeTurnId, pendingTurnStartOrder: task?.pendingTurnStartOrder });
            }
          }
          // Runtime activity without this prompt's echo is ambiguous. Keep its
          // checkpoint and status, but do not report that the schedule started.
          if (ownedCheckpointId && !unconfirmedAcknowledgement) current.discardRunCheckpoint(started.thread.id, ownedCheckpointId);
          throw reason;
        }
      }
      turnStarted = true;
      // A concurrent edit may keep the old deadline. Advance that occurrence
      // too, without overwriting an edited target, permission or cadence.
      consumed.add(scheduled);
      driver.inputs().updateSchedule(scheduled.id, (item) => {
        if (item.nextRunAt !== scheduled.nextRunAt || !item.enabled) return item;
        return {
          ...item,
          lastRunAt: Date.now(),
          lastThreadId: item.projectId === scheduled.projectId ? started.thread.id : item.lastThreadId,
          unconfirmedThreadId: undefined,
          unconfirmedCompletedTurnId: undefined,
          unconfirmedBaselineUnknown: undefined,
          nextRunAt: nextScheduledRunAt(item),
        };
      });
      void auditEvent("schedule.started", { scheduleId: scheduled.id, projectId: project.id }, started.thread.id).catch(() => {});
      driver.inputs().recordRun({
        id: crypto.randomUUID(),
        scheduleId: scheduled.id,
        scheduleName: scheduled.name,
        projectId: scheduled.projectId,
        threadId: started.thread.id,
        at: Date.now(),
        status: "started",
      });
      // The runtime may acknowledge after the user moved the project. Keep
      // its receipt without asking the current view to reload the old path.
      if (preparation.matchesTarget(driver.inputs())) driver.inputs().onThreadStarted(project);
    } catch (reason) {
      if (!turnDispatched && (reason instanceof RevokedSchedulePreparation || !preparationIsCurrent(preparation, driver.inputs(), registry))) {
        if (startedThreadId && !turnStarted && stillOwnsStartingStatus(startedThreadId)) {
          useTaskStore.getState().setTaskStatus(startedThreadId, "interrupted");
        }
        if (preparation.targetRevoked) disable(changedTarget);
        return;
      }
      if (reason instanceof BusyScheduleThread) {
        if (startedThreadId && stillOwnsStartingStatus(startedThreadId)) {
          useTaskStore.getState().setTaskStatus(startedThreadId, "interrupted");
        }
        updateOwnedSchedule((item) => ({ ...item, nextRunAt: Date.now() + 60_000 }));
        return;
      }
      const baselineUnknown = unconfirmedAcknowledgement && reusingExecutionPath && !completedTurnBeforeDispatch;
      const error = unconfirmedAcknowledgement
        ? baselineUnknown
          ? "Scheduled prompt delivery could not be confirmed. Automatic runs are paused because earlier history was unavailable. Inspect this conversation; after confirming its work has stopped, recreate the schedule to resume automatic runs."
          : `Scheduled prompt delivery could not be confirmed. Automatic runs are paused; check or stop the conversation before retrying. ${String(reason).slice(0, 120)}`
        : reason instanceof SkillDependencyError ? reason.message : String(reason).slice(0, 200);
      // A thread whose turn never started would otherwise stay "starting"
      // forever, blocking checkpoints, worktree operations, and deletion for
      // the whole project.
      if (startedThreadId && !turnStarted && !unconfirmedAcknowledgement && stillOwnsStartingStatus(startedThreadId)) {
        useTaskStore.getState().setTaskStatus(startedThreadId, "error", error);
      }
      if (unconfirmedAcknowledgement && startedThreadId) {
        const unconfirmedThreadId = startedThreadId;
        consumed.add(scheduled);
        driver.inputs().updateSchedule(scheduled.id, (item) => ({
          ...item,
          unconfirmedThreadId,
          unconfirmedCompletedTurnId: completedTurnBeforeDispatch,
          unconfirmedBaselineUnknown: baselineUnknown || undefined,
          // Keep concurrent edits/enabling decisions; only pause the exact
          // schedule that admitted this failed acknowledgement.
          ...(item === scheduled ? { enabled: false, lastThreadId: unconfirmedThreadId } : {}),
        }));
      } else if (preparationIsCurrent(preparation, driver.inputs(), registry)) {
        updateOwnedSchedule((item) => ({ ...item,
          nextRunAt: Date.now() + 5 * 60_000,
        }));
      }
      driver.inputs().recordRun({
        id: crypto.randomUUID(),
        scheduleId: scheduled.id,
        scheduleName: scheduled.name,
        projectId: scheduled.projectId,
        threadId: startedThreadId,
        at: Date.now(),
        status: "failed",
        error,
      });
      void auditEvent("schedule.failed", { scheduleId: scheduled.id, error: String(reason) }).catch(() => {});
    } finally {
      if (ticket && !turnDispatched) await ticket.releaseUnused().catch(() => {});
      running.delete(scheduled.id);
    }
  }

  function tick() {
    const now = Date.now();
    const timeZone = localScheduleTimeZone();
    for (const scheduled of driver.inputs().schedules) {
      if (scheduled.scheduleMode === "daily" && scheduled.dailyTimeZone !== timeZone) {
        driver.inputs().updateSchedule(scheduled.id, (item) => item === scheduled ? {
          ...item, dailyTimeZone: timeZone,
          // A missing zone is legacy metadata, not evidence of travel.
          nextRunAt: item.dailyTimeZone ? nextScheduledRunAt(item, now) : item.nextRunAt,
        } : item);
        continue;
      }
      if (scheduled.enabled && scheduled.nextRunAt <= now) void runScheduledTask(scheduled);
    }
  }

  return driver.lifecycle;
}
