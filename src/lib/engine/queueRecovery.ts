import type { Account, ThreadSubagentSettings } from "../../types";
import { childAgentPolicyForThread, type ChildAgentPolicy } from "../childAgents";
import { claudeTurnState, getClaudeRuntimeStatus, isClaudeTurnSettled } from "../claude";
import { rpc, type RuntimeThreadState } from "../codex";
import { cursorTurnState, getCursorRuntimeStatus, isCursorTurnSettled } from "../cursor";
import { loadLocalTranscriptPage, type LocalTranscriptPage } from "../localTranscriptPersistence";
import { parentAuthKey } from "../parentRun";
import { normalizedProjectPath } from "../paths";
import { providerAuthGeneration } from "../providerAuth";
import { isRemoteStateFenced } from "../storage";
import { parentRunStopEpoch, recordLocalQueueRecovery, useTaskStore, type QueuedTurn } from "../taskStore";
import { isSubAgentThread } from "../threadList";
import { timelineFromTurns } from "../threadTimeline";
import { DEFAULT_THREAD_SUBAGENT_SETTINGS, threadOwnSubagentMax } from "../threadSubagentSettings";
import { resolveComposerSettings, resolveProjectSettings } from "./providerSettings";
import { readCodexHistoryWindow } from "./codexTranscriptRecovery";
import type { ThreadRegistryState } from "./threadRegistry";
import type { TurnRunnerContext, TurnRunnerPorts } from "./turnRunner";

export interface QueueState {
  threads: ThreadRegistryState;
  threadSubagentSettings: Record<string, ThreadSubagentSettings>;
  childAgentPolicies: Record<string, ChildAgentPolicy>;
}

type Identity = Pick<TurnRunnerContext, "account" | "claudeStatus" | "cursorStatus">;

// Key presence does not identify an account. Reopening a conversation is
// still available when a provider cannot prove the original subscriber.
function identity(provider: string, source: Identity) {
  if (provider === "openai" && source.account?.type === "chatgpt" && source.account.email?.trim()) {
    return parentAuthKey({ provider, account: source.account });
  }
  if (provider === "claude" && source.claudeStatus?.billing === "subscription" && source.claudeStatus.email?.trim()) {
    return parentAuthKey({ provider, claude: source.claudeStatus });
  }
  if (provider === "cursor" && source.cursorStatus?.email?.trim()) {
    return parentAuthKey({ provider, cursor: source.cursorStatus });
  }
  return null;
}

export function queueProviderReady(entry: QueuedTurn, live: TurnRunnerContext) {
  switch (entry.localTarget?.provider) {
    case "openai": return Boolean(live.runtimeStatus?.available && live.account);
    case "claude": return Boolean(live.claudeStatus?.available && live.claudeStatus.loggedIn);
    case "cursor": return Boolean(live.cursorStatus?.available && live.cursorStatus.loggedIn);
    default: return false;
  }
}

// Only compare values that affect a turn. A project rename, UI settings or
// newer transcript preview must not change an already authored instruction.
function evidence(row: QueuedTurn, after: string, context: TurnRunnerContext) {
  const settings = context.effectiveSettings;
  const account = identity(settings.provider, context);
  const thread = context.activeThread;
  const workspace = context.activeWorkspace;
  const target = row.localTarget;
  const policy = childAgentPolicyForThread(context.childAgentPolicies, row.threadId);
  if (!account || !target || !workspace || !thread || thread.id !== row.threadId
    || thread.modelProvider?.toLowerCase() !== target.provider || target.provider !== settings.provider
    || target.workspaceId !== workspace.id || !settings.model.trim() || !thread.cwd?.trim()
    || row.remoteDelivery || row.attachments.length || row.deliverAt !== undefined
    || context.activeThreadIsChild || isSubAgentThread(thread, context.childAgentLinks)
    || settings.subagentsEnabled || policy?.targets.length || policy?.pendingRecapture) return;
  const tree = context.threadWorktreesRef.current[thread.id];
  return JSON.stringify([
    1, row.id, thread.id, after, row.createdAt, row.text, row.resolveSkillMentions, row.skillInvocationText,
    target.workspaceId, target.workspacePath, target.executionPath, normalizedProjectPath(thread.cwd),
    workspace.worktree, tree?.createdAt, tree?.branch, tree?.gitDir, tree?.baseCommit,
    account, settings.provider, settings.model, settings.reasoningEffort, settings.ultra,
    settings.permission, settings.serviceTier, settings.autoCompactTokens, settings.subagentEngine,
    settings.projectControlTools !== false, settings.customThemeTools !== false, settings.customThemeScreenshots !== false,
    workspace.overrides?.run, workspace.overrides?.check, context.skillsFolder, context.customAgents,
  ], (_key, value: unknown) => {
    // SQLite round trips can change object key order without changing the
    // command or tool policy. Keep array order, including agent priority.
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
}

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function rememberQueueRecovery(row: QueuedTurn, context: TurnRunnerContext) {
  const state = useTaskStore.getState();
  const id = row.threadId;
  const task = state.tasks[id];
  if (!task?.activeTurnId || task.status !== "running" || context.remoteDelivery || context.deliveryGuard
    || state.workflowOwners[id] || state.parentRuns[id] || task.pendingNativeActivationId) return;
  const afterTurnId = task.activeTurnId;
  const epoch = parentRunStopEpoch(id);
  const value = evidence(row, afterTurnId, context);
  if (!value) return;
  const hash = await digest(value);
  if (epoch === parentRunStopEpoch(id)) recordLocalQueueRecovery(row, { version: 1, afterTurnId, digest: hash });
}

function backgroundContext(row: QueuedTurn, ports: TurnRunnerPorts, live: TurnRunnerContext): TurnRunnerContext | undefined {
  const target = row.localTarget;
  if (!target) return;
  const { threads, threadSubagentSettings, childAgentPolicies } = ports.getQueueState();
  const id = row.threadId;
  const thread = threads.knownThreads[id];
  const path = threads.threadProjects[id];
  const chat = ports.getChatWorkspace();
  const workspace = chat?.id === target.workspaceId ? chat : ports.getProjects().find((project) => project.id === target.workspaceId);
  const tree = threads.threadWorktrees[id];
  if (!thread || thread.id !== id || !workspace || !path || threads.threadExecutionPreferences[id]
    || normalizedProjectPath(path) !== normalizedProjectPath(target.workspacePath)
    || normalizedProjectPath(workspace.path) !== normalizedProjectPath(path)
    || normalizedProjectPath(tree?.path ?? path) !== normalizedProjectPath(target.executionPath)
    || (tree && (tree.projectId !== workspace.id || tree.threadId !== id || tree.status === "missing" || tree.status === "removed"
      || normalizedProjectPath(tree.projectPath) !== normalizedProjectPath(path)))
    || threads.archivedThreads.some((entry) => entry.id === id)
    || live.isThreadArchiving?.(id) || live.isThreadUnavailable?.(id)) return;
  const project = workspace.isChat ? null : workspace;
  const projectSettings = resolveProjectSettings(ports.getAppSettings(), project);
  const effectiveSettings = resolveComposerSettings({
    projectSettings, thread, threadModels: threads.threadModels, threadReasoning: threads.threadReasoning,
    threadSubagentSettings, childLinks: live.childAgentLinks, childRootIds: new Set(),
    hasProjectDefaults: Boolean(project?.overrides?.defaults), latestOpenAiSol: "",
    draftProvider: null, draftModel: null, draftSubagents: DEFAULT_THREAD_SUBAGENT_SETTINGS,
  });

  // Explicit allowlist. These engine services are global or take a thread ID.
  // No selected-thread callback, composer, draft, LAN receipt or owner handle
  // is copied from the current view.
  const noop = () => undefined;
  return {
    activeThread: thread, activeWorkspace: workspace, activeProject: project, effectiveSettings,
    threadSubagentMax: threadOwnSubagentMax(threadSubagentSettings, id), defaultSubagentMax: projectSettings.subagentMax,
    deferredDelivery: true, deferredTarget: target, deferredBinding: path, running: false,
    draftThreadIsolated: false, workspaceGitInfo: null, worktreeBusy: live.worktreeBusy,
    attachments: [], resolveSkillMentions: row.resolveSkillMentions, skillInvocationText: row.skillInvocationText,
    resolveSkillPrompt: row.resolveSkillMentions === false ? async (message) => message : live.resolveSkillPrompt,
    resolveSkillPrompts: live.resolveSkillPrompts,
    getSkillReferences: live.getSkillReferences, refreshLocalSkills: live.refreshLocalSkills,
    ensureSkillRoots: live.ensureSkillRoots, skillsFolder: live.skillsFolder, skillRuntimeRootRef: live.skillRuntimeRootRef,
    customAgents: live.customAgents, runtimeStatus: live.runtimeStatus, openRouterModels: live.openRouterModels,
    account: live.account, claudeStatus: live.claudeStatus, cursorStatus: live.cursorStatus,
    nativeReasoningEfforts: live.nativeReasoningEfforts, openRouterReady: live.openRouterReady,
    openAiCustomReady: live.openAiCustomReady, openAiCustomModels: live.openAiCustomModels,
    childAgentPolicies, childAgentLinks: live.childAgentLinks, childAgentReadiness: live.childAgentReadiness,
    persistChildAgentPolicies: live.persistChildAgentPolicies, trackNativeOwners: live.trackNativeOwners,
    threadWorktreesRef: live.threadWorktreesRef, threadProjectBindingsRef: live.threadProjectBindingsRef,
    activeWorkspacePathRef: live.activeWorkspacePathRef, pendingTurnStartsRef: live.pendingTurnStartsRef,
    cursorSessionIdsRef: live.cursorSessionIdsRef, executionPathFor: live.executionPathFor,
    currentThread: live.currentThread, rememberThread: live.rememberThread, onCodexRuntimeOwned: live.onCodexRuntimeOwned,
    isThreadUnavailable: live.isThreadUnavailable, isThreadArchiving: live.isThreadArchiving,
    restartRuntimeForCapabilities: live.restartRuntimeForCapabilities, waitForThreadPreparation: live.waitForThreadPreparation,
    beginRunCheckpoint: live.beginRunCheckpoint, discardRunCheckpoint: live.discardRunCheckpoint,
    scheduleClaudeThreadSave: live.scheduleClaudeThreadSave, scheduleCursorThreadSave: live.scheduleCursorThreadSave,
    answerLiveQuestion: async () => { throw new Error("Queued prompts cannot answer a live question."); },
    bindThreadToProject: noop, onThreadCreated: noop, persistThreadModel: noop, persistThreadReasoning: noop,
    persistThreadWorktrees: noop, setThreads: noop, setActiveThread: noop, setAttachments: noop,
    setStartingDraftTurn: noop, setDraftThreadIsolated: noop, setError: noop, setStatus: noop, setTransientStatus: noop,
    setRuntimeSetupOpen: noop, setAuthRequiredOpen: noop, openSettings: noop,
  };
}

export const queueReviewRequired = "Automatic delivery paused. Review the prior turn, account and conversation settings before retrying.";

export async function recoverQueuedContext(
  row: QueuedTurn, ports: TurnRunnerPorts, live: () => TurnRunnerContext,
): Promise<TurnRunnerContext | undefined> {
  const saved = row.localRecovery;
  if (!saved) return;
  const context = backgroundContext(row, ports, live());
  if (!context) return;
  const provider = context.effectiveSettings.provider;
  const generation = providerAuthGeneration(provider);
  const snapshot = evidence(row, saved.afterTurnId, context);
  if (!snapshot || await digest(snapshot) !== saved.digest) return;
  const verified: Identity = { account: null, claudeStatus: null, cursorStatus: null };
  if (provider === "openai") verified.account = (await rpc<{ account?: Account | null }>("account/read", { refreshToken: false })).account ?? null;
  else if (provider === "claude") verified.claudeStatus = await getClaudeRuntimeStatus();
  else if (provider === "cursor") verified.cursorStatus = await getCursorRuntimeStatus();
  if (identity(provider, verified) !== identity(provider, context)) return;
  const current = () => {
    if (providerAuthGeneration(provider) !== generation || [
      "kiwi.queuedTurns", "kiwi.settings", "kiwi.projects", "kiwi.knownThreads", "kiwi.threadProjects",
      "kiwi.threadWorktrees", "kiwi.threadReasoning", "kiwi.threadModels", "kiwi.threadExecutionPreferences",
      "kiwi.threadSubagentSettings", "kiwi.childAgentPolicies", "kiwi.archivedThreads",
    ].some(isRemoteStateFenced)) return false;
    const next = backgroundContext(row, ports, live());
    return Boolean(next && evidence(row, saved.afterTurnId, next) === snapshot);
  };
  if (!current()) return;
  return { ...context, deliveryGuard: current };
}

/** Read-only recovery first. A newly created idle task, absent native owner,
 * or old success in an earlier turn is never sufficient evidence on its own. */
export async function recoverQueueHistory(row: QueuedTurn, context: TurnRunnerContext, current: () => boolean, host: TurnRunnerPorts["host"]) {
  const id = row.threadId;
  const target = row.localTarget!;
  const after = row.localRecovery!.afterTurnId;
  const original = useTaskStore.getState().tasks[id];
  let page: LocalTranscriptPage | null = null;
  let codex: Awaited<ReturnType<typeof readCodexHistoryWindow>>;
  if (target.provider === "openai") {
    const runtime = () => host.invoke<RuntimeThreadState>("runtime_thread_state", { threadId: id });
    const before = await runtime();
    if (!current() || !before.instance || before.busy !== false) return false;
    codex = await readCodexHistoryWindow(host, before.instance, id, current);
    const last = codex?.turns.at(-1);
    if (last?.id !== after || last.status !== "completed") return false;
    const confirmed = await runtime();
    if (confirmed.busy !== false || confirmed.instance !== before.instance) return false;
  } else if (target.provider === "claude" || target.provider === "cursor") {
    const settled = await (target.provider === "claude" ? isClaudeTurnSettled(id) : isCursorTurnSettled(id));
    if (!settled || !current()) return false;
    page = await loadLocalTranscriptPage<LocalTranscriptPage>(target.provider, id);
    if (!page || page.thread.id !== id || page.thread.modelProvider !== target.provider
      || normalizedProjectPath(page.thread.cwd) !== normalizedProjectPath(context.activeThread!.cwd)) return false;
    if (target.provider === "claude") {
      const receipt = await claudeTurnState(id);
      if (receipt && (receipt.phase !== "completed" || receipt.turnId !== after)) return false;
    } else {
      const receipt = await cursorTurnState(id);
      const resident = context.cursorSessionIdsRef.current[id];
      if (resident && resident !== page.cursorSessionId) return false;
      if (!page.cursorSessionId || receipt && (receipt.phase !== "completed" || receipt.turnId !== after
        || receipt.cursorSessionId && receipt.cursorSessionId !== page.cursorSessionId)) return false;
    }
    // A live completion can precede the transcript writer's final flush.
    // In that case recovery already hydrated the resident, authoritative task.
    const messages = original?.messages.length ? original.messages : page.messages;
    const last = messages.at(-1);
    if (!last || last.role !== "assistant" || last.streaming || last.turnId !== after || last.turnStatus !== "completed") return false;
  } else return false;
  if (!current() || !context.deliveryGuard?.()) return false;
  const state = useTaskStore.getState();
  const task = state.tasks[id];
  if (task !== original || task?.activeTurnId || task?.approvals.length || task?.pendingNativeActivationId
    || task?.pendingTurnStartOrder !== undefined || task && task.status !== "completed" && task.status !== "idle"
    || task?.lastCompletedTurnId && task.lastCompletedTurnId !== after
    || task?.lastCompletedTurnStatus && task.lastCompletedTurnStatus !== "completed"
    || task?.workspacePath && normalizedProjectPath(task.workspacePath) !== normalizedProjectPath(target.executionPath)) return false;
  if (codex && !task?.messages.length && !task?.activities.length) {
    const { messages, activities } = timelineFromTurns(codex.turns, { includeContextCompaction: true });
    state.hydrateTask(id, messages, activities, target.executionPath, codex.history, undefined, { preserveUnread: true });
  } else if (page && !task?.messages.length) {
    if (task?.activities.length || task?.transcriptDirty) return false;
    state.hydrateTask(id, page.messages, page.activities, target.executionPath, {
      nextCursor: page.nextCursor, hasMore: Boolean(page.nextCursor), loading: false, paginated: true,
    }, undefined, { source: "local", preserveUnread: true });
  } else state.ensureTask(id, target.executionPath);
  if (page?.cursorSessionId && target.provider === "cursor") context.cursorSessionIdsRef.current[id] = page.cursorSessionId;
  return true;
}
