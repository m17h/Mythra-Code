import { pairedAnswerPending, savedQuestionAnswers } from "../agentQuestionRecords";
import { remotePromptPreparation, settleRemotePromptPreparation, type RemotePromptPreparation } from "../remote/host/promptPreparation";
import { beginTurnTiming } from "../firstTokenTiming";
import type { ReasoningEffort } from "../../components/ModelPowerControl";
import { rpc, runtimeInstanceId, runtimeThreadState, type CodexRuntimeStatus } from "../codex";
import {
  isClaudeThreadBusyError,
  killClaudeTurn,
  saveClaudeTranscript,
  steerClaudeTurn,
  type ClaudeRuntimeStatus,
} from "../claude";
import {
  killCursorTurn,
  loadCursorTranscript,
  saveCursorTranscript,
  steerCursorTurn,
  type CursorRuntimeStatus,
} from "../cursor";
import type { AgentQuestionSubmission } from "../agentQuestionContext";
import { beginCursorTurnStart, cursorTurnOwner, isCurrentCursorTurnStart, rejectCursorTurnStart, type CursorStartAttempt } from "../cursorTurnOwnership";
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CURSOR_MODEL } from "../appConfig";
import { cacheChildAgentPolicy, ensureChildAgentBridge, releaseUnusedChildAgentBridge, type ChildAgentBridgeResult } from "../childAgentSessions";
import { childAgentPolicyForThread, settingsWithoutChildDelegation, settingsWithProjectSubagents, type ChildAgentLink, type ChildAgentPolicy, type ChildAgentReadiness } from "../childAgents";
import { nativeSubagentUnavailableReason, parentAutoCompactionUnavailableReason, sanitizeNativeSubagentMax, sanitizeSubagentEngine } from "../threadSubagentSettings";
import {
  planSubagentCapabilities,
  recordSubagentCapabilities,
  subagentCapabilitySignature,
} from "../threadCapabilities";
import { threadResumeParams, threadStartParams, turnStartParams } from "../turnConfig";
import { buildTurnInput, withoutSentAttachments } from "../turnInput";
import { optimisticStartedThread, upsertThread } from "../threadList";
import { parentRunStopEpoch, pauseLocalQueueRecovery, storedLocalQueueCandidates, storedPendingTimedTurns, storedQueuedTurnsForThread, useTaskStore, type LocalQueueTarget, type TaskStatus, type QueuedTurn, type RemoteQueuedDelivery } from "../taskStore";
import { flushPendingStateWrites } from "../storage";
import type { RemoteStopSnapshot, RemoteTurnDelivery, RemoteTurnRunner } from "../remote/host/workTypes";
import type { RemoteWorkResult } from "../remote/wire";
import { HostReadError } from "../remote/host/scope";
import { noteCheckpointSkipped } from "../remote/host/remoteCheckpoint";
import { noteLocalWork, noteRemoteWork, rememberRemoteEngineOwner, remoteEngineOwner, remoteStartOwner, remoteThreadOwner, forgetRemoteEngineOwner, finishRemoteThreadOwner, hasRemoteEngineOwners, remoteEngineOwnerThreads, isLiveRemoteEngineOwner, openLocalEngineOwner, type RemoteEngineOwner } from "../remote/host/engineOwners";
import { claimParentRun, parentAuthKey, pausedParentRun, PARENT_EXECUTION_UNCONFIRMED, PARENT_NOTICE_PROVENANCE, PARENT_RUN_CHECKPOINT_LABEL, type ParentExecution, type ParentRun } from "../parentRun";
import { claudeSteerReadState } from "../claudeEvents";
import {
  eligibleQueueHead,
  formatDeliveryTime,
  hasEligibleQueuedTurns,
  TIMED_PROMPT_MAX_TIMER_MS,
  timedClockDecision,
} from "../timedPrompts";
import {
  applyNewThreadSnapshot,
  findNewThreadTimedPrompt,
  newThreadSnapshot,
  useNewThreadTimedPrompts,
  type NewThreadTimedPrompt,
} from "../newThreadTimedPrompts";
import { friendlyError, safeErrorText } from "../errors";
import { beginProviderPreparation, providerAuthGeneration } from "../providerAuth";
import { admitBudgetTurn, prepareBudget, spendingEnabled, type BudgetAdmission } from "../spending";
import { clearProviderStopIntent, markProviderStopIntent } from "../providerStopIntent";
import { sealStoppedTurn } from "../stopTurnHistory";
import { isClaudeThread, isCursorThread, modelForProvider, providerFromThread } from "../threadProvider";
import { mythraCodeDeveloperInstructions, withMythraCodeCompletionInstructions } from "../completionPrompt";
import { appToolsPromptState } from "../appTools/tools";
import { bindSessionToThread, revokeThemeToolsForThread, setPendingThemeDesigner, setThemeDesignerForThread, themeDesignerPurpose, type ThemeDesignerPurpose } from "../customThemes/store";
import { RUN_COMMAND_TOOL } from "../projectRun";
import { CHECK_COMMAND_TOOL } from "../projectChecks";
import {
  createThreadWorktree,
  removeThreadWorktree,
  type CreatedWorktree,
  type ThreadWorktreeRecord,
  type WorkspaceGitInfo,
} from "../worktrees";
import { normalizedProjectPath } from "../paths";
import { isPullRequestMutationRunning } from "../pullRequestOperations";
import { unsupportedImageReason } from "../attachments";
import type { ResolvedSkillPrompts } from "../skills";
import { definitelyNotDispatched } from "../childRun";
import { appendCurrentLearnedPreferences } from "../currentLearnedPreferences";
import { appendProjectKnowledge } from "../projectKnowledge";
import { beginTurnContextReceipt, createTurnContextReceipt, turnContextRecordingGeneration, type TurnContextReceipt } from "../turnContextReceipts";
import { appendInstructionFileContext, providerKeepsInstructionSnapshots, reportSkippedInstructionFiles } from "../instructionFileContext";
import type { EngineHost } from "./host";
import { queueProviderReady, queueReviewRequired, recoverQueuedContext, recoverQueueHistory, rememberQueueRecovery, type QueueState } from "./queueRecovery";
import { assertTurnDispatchAvailable, startClaudeTurn, startCodexTurn, startCursorTurn, TurnDispatchConflict } from "./turnDispatch";
import type { PendingTurnStarts, PendingTurnStart } from "../pendingTurnStarts";
import type { PendingFirstPrompt } from "../pendingFirstPrompt";
import type { OpenRouterModel } from "../../components/OpenRouterModelControl";
import type { LMStudioModel } from "../lmStudio";
import { OPENAI_CUSTOM_NO_MODEL, OPENAI_CUSTOM_NOT_READY, type OpenAiCustomModel } from "../openaiCustom";
import { isRoutedProvider } from "../providerIds";
import type { AttachmentRecord } from "../../components/StudioDock";
import type { Account, AppSettings, ChatMessage, CustomAgentProfile, NativeSubagentOptions, Project, Provider, SettingsSection, SubagentEngine, Thread, ThreadReasoning, Turn } from "../../types";

/** Stop before a provider request is an undelivered prompt, not a runtime error. */
class CancelledTurnStart extends Error {}

/** An automatic continuation lost the execution identity it was authorized for. */
class ParentExecutionChanged extends CancelledTurnStart {
  constructor(readonly difference: string) {
    super(`The parent's ${difference} changed or could not be confirmed before its continuation was delivered.`);
  }
}

/** Is another run using this folder, other than this thread and anything it excludes? */
function sharedFolderRunActive(
  context: Pick<TurnRunnerContext, "threadProjectBindingsRef" | "executionPathFor">,
  sharedPath: string,
  ownThreadId: string | undefined,
  ownChild: (threadId: string) => boolean,
): boolean {
  const taskState = useTaskStore.getState();
  return Object.entries(taskState.statuses).some(([threadId, threadStatus]) => {
    if (threadId === ownThreadId || ownChild(threadId)
      || (threadStatus !== "starting" && threadStatus !== "running" && !taskState.workflowOwners[threadId])) return false;
    const logicalPath = context.threadProjectBindingsRef.current?.[threadId];
    const executionPath = taskState.tasks[threadId]?.workspacePath
      ?? (logicalPath ? context.executionPathFor(threadId, logicalPath) : undefined);
    return Boolean(executionPath && normalizedProjectPath(executionPath) === sharedPath);
  });
}

/** The local provider can cross a lifecycle boundary after the UI enables Steer. */
function isUnavailableSteerError(reason: unknown): boolean {
  const raw = reason instanceof Error ? reason.message : String(reason ?? "");
  return [
    /(?:Claude|Cursor).*(?:not currently running|no longer running)/i,
    /Could not (?:write to|flush) (?:Claude Code|Cursor Agent)/i,
    /Cursor session is still starting/i,
    /Claude turn is finishing|Cursor already finished this turn/i,
    /no active turn|active turn is still starting|expected turn(?: id)?.*(?:does not match|mismatch)/i,
  ].some((pattern) => pattern.test(raw));
}

/** Two resolutions of one prompt that would send and record the same thing. */
function sameSkillResolution(left: ResolvedSkillPrompts, right: ResolvedSkillPrompts): boolean {
  return left.prompt === right.prompt
    && left.systemPrompt === right.systemPrompt
    && left.skillsFolder === right.skillsFolder
    && JSON.stringify(left.skillReferences ?? []) === JSON.stringify(right.skillReferences ?? [])
    && JSON.stringify(left.skillDependencies ?? null) === JSON.stringify(right.skillDependencies ?? null);
}

/** Inspect the native disposition before friendly wording can hide a timeout. */
function deliveryIsUncertain(reason: unknown): boolean {
  return /^(?:Error:\s*)?MYTHRA_DELIVERY_UNCERTAIN:/.test(safeErrorText(reason));
}

function localTarget(context: TurnRunnerContext): LocalQueueTarget | undefined {
  const { activeWorkspace, activeThread } = context;
  if (!activeWorkspace || !activeThread) return;
  return {
    workspaceId: activeWorkspace.id,
    workspacePath: activeWorkspace.path,
    executionPath: context.executionPathFor(activeThread.id, activeWorkspace.path),
    provider: context.effectiveSettings.provider,
  };
}

function sameFolder(left?: string, right?: string): boolean {
  return Boolean(left?.trim() && right?.trim() && normalizedProjectPath(left) === normalizedProjectPath(right));
}

function sameWorkspace(left: Project | null | undefined, right: Project | null | undefined): boolean {
  return Boolean(left && right && left.id === right.id && Boolean(left.isChat) === Boolean(right.isChat)
    && sameFolder(left.path, right.path));
}

function queuedDeliveryContext(context: TurnRunnerContext, threadId: string, attachments: AttachmentRecord[], resolveSkillMentions?: false, skillInvocationText?: string): TurnRunnerContext {
  const visible = () => useTaskStore.getState().activeThreadId === threadId
    && sameFolder(context.activeWorkspace?.path, context.activeWorkspacePathRef.current ?? undefined);
  return {
    ...context,
    running: false,
    deferredDelivery: true,
    deferredTarget: localTarget(context),
    deferredBinding: context.threadProjectBindingsRef.current?.[threadId],
    attachments: attachments.map((attachment) => ({ ...attachment })),
    // Durable entries already own their finished copies. Never retain a
    // foreground draft's one-shot preparation callback in a queued context.
    prepareAttachments: undefined,
    skillInvocationText,
    ...(resolveSkillMentions === false ? {
      resolveSkillMentions: false as const,
      resolveSkillPrompt: async (message: string) => message,
    } : {}),
    // Always treat a deferred send as background-capable. The normal delivery
    // path still updates durable thread/task state and the sidebar entry, but
    // it must never activate a task or clear attachments in whichever
    // conversation the user happens to be viewing when the queued turn starts.
    // The live workspace ref is deliberately kept: delivery still has to know
    // whether the user is in the workspace this turn was queued from.
    setActiveThread: () => undefined,
    setAttachments: () => undefined,
    setStartingDraftTurn: () => undefined,
    setDraftThreadIsolated: () => undefined,
    setError: (error) => { if (visible()) context.setError(error); },
    setStatus: (status) => { if (visible()) context.setStatus(status); },
    setTransientStatus: (status) => { if (visible()) context.setTransientStatus(status); },
  };
}

/** Deferred admission refreshes global preview authority; execution choices stay captured. */
function withLiveDeliveryReadiness(captured: TurnRunnerContext, live: TurnRunnerContext, settings: AppSettings): TurnRunnerContext {
  return {
    ...captured,
    effectiveSettings: {
      ...captured.effectiveSettings,
      managedSubagentV2: settings.managedSubagentV2 === true,
      automaticGitInitialization: settings.automaticGitInitialization === true,
      customThemeTools: settings.customThemeTools !== false,
      projectControlTools: settings.projectControlTools !== false,
    },
    // A queued turn is not admitted yet. Current ownership decides whether
    // an existing V2 crew still needs its review tools after the default flips.
    childAgentLinks: live.childAgentLinks,
    childAgentPolicies: live.childAgentPolicies,
    runtimeStatus: live.runtimeStatus,
    claudeStatus: live.claudeStatus,
    cursorStatus: live.cursorStatus,
    account: live.account,
    openRouterReady: live.openRouterReady,
    lmStudioReady: live.lmStudioReady,
    openAiCustomReady: live.openAiCustomReady,
    childAgentReadiness: live.childAgentReadiness,
    worktreeBusy: live.worktreeBusy,
  };
}


/** Keep only the image metadata the transcript needs, detached from composer state. */
function messageImageAttachments(attachments: AttachmentRecord[]) {
  const images = attachments
    .filter((attachment) => attachment.kind === "image")
    .map(({ path, name }) => ({ path, name, kind: "image" as const }));
  return images.length ? images : undefined;
}

/** The verbatim isolation record persisted for a thread's private worktree. */
function threadWorktreeRecord(threadId: string, project: Project, worktree: CreatedWorktree): ThreadWorktreeRecord {
  return {
    threadId,
    projectId: project.id,
    projectPath: project.path,
    path: worktree.path,
    branch: worktree.branch,
    baseCommit: worktree.baseCommit,
    gitDir: worktree.gitDir,
    createdAt: Date.now(),
    status: "active",
  };
}

/** Tracking-only completion bookkeeping, never selection or provider dispatch. */
function trackNativeStartOwner(ctx: TurnRunnerContext, threadId: string, preparing = false): void {
  const store = useTaskStore.getState();
  if (!preparing && store.parentRuns[threadId]) return;
  const ownerHandle = ctx.remoteDelivery?.ownerHandle ?? ctx.localOwnerHandle;
  if (!ownerHandle) return;
  rememberRemoteEngineOwner({ generation: ctx.remoteDelivery?.metadata().generation ?? 0, ...(ctx.remoteDelivery ? {} : { local: true }),
    threadId, runId: ctx.remoteDelivery?.ownerRunId ?? ctx.localOwnerRunId!, ownerHandle, kind: "start" });
  const task = store.tasks[threadId];
  if (task?.status !== "starting" && task?.status !== "running") finishRemoteThreadOwner(threadId, false, store.workflowOwners[threadId]?.runId);
}

/** What the transcript's turn header names: the model and effort this turn was sent with. */
function turnModelMetadata(settings: { model?: string; reasoningEffort?: string; ultra?: boolean }): { model?: string; effort?: string } {
  const effort = settings.ultra ? "ultra" : settings.reasoningEffort;
  return { ...(settings.model ? { model: settings.model } : {}), ...(effort ? { effort } : {}) };
}

export interface ParentResumeRequest {
  threadId: string;
  notice: string;
  progress: string;
  wokenQuestions: string[];
  /** The user pressed Continue in this conversation. */
  explicit?: boolean;
  /** Explicit host-resolved remote target; never the selected-thread closure. */
  deliveryContext?: TurnRunnerContext;
}

type LiveValue<T> = { current: T };
type WriteValue<T> = (update: T | ((current: T) => T)) => void;

/** Captured at admission. Changing the visible model never retargets an in-flight turn. */
export interface TurnRunnerConfiguration {
  effectiveSettings: AppSettings;
  customAgents: CustomAgentProfile[];
  openRouterModels: OpenRouterModel[];
  lmStudioModels?: LMStudioModel[];
  openAiCustomModels?: OpenAiCustomModel[];
  runtimeStatus: CodexRuntimeStatus | null;
  nativeReasoningEfforts?: Partial<Record<string, ReasoningEffort[]>>;
  claudeStatus: ClaudeRuntimeStatus | null;
  cursorStatus: CursorRuntimeStatus | null;
  account: Account | null;
  openRouterReady: boolean;
  lmStudioReady?: boolean;
  openAiCustomReady?: boolean;
  workspaceGitInfo: WorkspaceGitInfo | null;
  draftThreadIsolated: boolean;
  draftHandoff?: import("../../types").ThreadHandoff;
  worktreeBusy: boolean;
  skillsFolder: string;
}

/** Only the presentation adapter owns draft selection, banners and dialogs. */
export interface TurnRunnerView {
  /** View-only attempt identity; never sent to or persisted by a provider. */
  activeFirstPromptIdRef?: LiveValue<string | null>;
  onFirstPromptStarted?: (prompt: PendingFirstPrompt) => void;
  onFirstPromptFinished?: (id: string) => void;
  setThreads: WriteValue<Thread[]>;
  setActiveThread: WriteValue<Thread | null>;
  setAttachments: WriteValue<AttachmentRecord[]>;
  setDraftThreadIsolated: (isolated: boolean) => void;
  setStartingDraftTurn: (starting: boolean) => void;
  setError: (error: string | null) => void;
  setStatus: (status: string) => void;
  setTransientStatus: (message: string) => void;
  setRuntimeSetupOpen: (open: boolean) => void;
  setAuthRequiredOpen: (open: boolean) => void;
  openSettings: (section?: SettingsSection) => void;
}

export interface TurnRunnerContext extends TurnRunnerConfiguration, TurnRunnerView {
  answerLiveQuestion: (approval: import("../../types").PendingApproval, answers: Record<string, string[]>) => Promise<void>;
  /** Optional remote-only hooks; local calls retain their existing path. */
  remoteDelivery?: RemoteTurnDelivery;
  remoteEngineOwner?: RemoteEngineOwner;
  remoteNextDelivery?: (stepId: string) => Promise<RemoteTurnDelivery>;
  /** Tracking-only metadata; the native host strips it before provider input. */
  trackNativeOwners?: boolean;
  localOwnerHandle?: string;
  localOwnerRunId?: string;
  /** Replacement instructions must refuse a concurrent start, never silently queue. */
  remoteRequireIdle?: true;
  remoteStop?: (args: Record<string, unknown>) => Promise<void>;
  resolveRemoteQueuedDelivery?: (entry: QueuedTurn) => Promise<TurnRunnerContext>;
  remoteQueuesReady?: () => boolean;
  remoteAttachmentIds?: string[];
  /** Optional exact parent identity for a UI-generated worker instruction. */
  deliveryGuard?: (ownedRunStartedAt?: number) => boolean;
  /** This turn is a parent run's generated continuation, not an authored prompt. */
  coordinationResume?: { dispatchId: string; priorStatus: TaskStatus; priorError?: string; priorWokenQuestions: string[]; execution?: ParentRun };
  /** Synchronous root-owned recheck after preparation awaits; null means unchanged. */
  parentExecutionCurrent?: (run: ParentRun) => string | null;
  activeThread: Thread | null;
  activeWorkspace: Project | null;
  activeProject: Project | null;
  running: boolean;
  /**
   * Set only on the synthetic context a queued follow-up is delivered with.
   * Such a send starts without the user watching, so it must never block the
   * window on a modal prompt.
   */
  deferredDelivery?: boolean;
  /** A local follow-up owns the logical project and the checkout it was queued in. */
  deferredTarget?: LocalQueueTarget;
  deferredBinding?: string;
  /** A timed composer prompt, whether it was released on schedule or by the user. */
  scheduledDelivery?: boolean;
  /** Renderer acknowledgement owned by this foreground first-send attempt. */
  firstPromptAttemptId?: string;
  /** Theme design belongs to the captured composer draft, across navigation. */
  draftThemeDesigner?: { key: string; purpose: ThemeDesignerPurpose };
  attachments: AttachmentRecord[];
  /** Foreground sends acknowledge before waiting for durable image copies. */
  prepareAttachments?: () => Promise<AttachmentRecord[] | null>;
  resolveSkillPrompt: (message: string, mentionSource?: string) => Promise<string>;
  resolveSkillPrompts?: (message: string, systemPrompt: string, mentionSource?: string) => Promise<ResolvedSkillPrompts>;
  getSkillReferences?: (message: string, mentionSource?: string) => Pick<ChatMessage, "skillReferences" | "skillsFolder">;
  /** Preserve literal generated prompts through deferred and restored delivery. */
  resolveSkillMentions?: false;
  /** Skill invocations in formatted prompts come only from authored text. */
  skillInvocationText?: string;
  /** Bridge sessions for cross-provider sub-agents, keyed by session id. */
  childAgentPolicies: Record<string, ChildAgentPolicy>;
  childAgentLinks: Record<string, ChildAgentLink>;
  /** True for both Mythra Code bridge children and provider-native children. */
  activeThreadIsChild?: boolean;
  childAgentReadiness: ChildAgentReadiness;
  persistChildAgentPolicies: WriteValue<Record<string, ChildAgentPolicy>>;
  threadWorktreesRef: LiveValue<Record<string, ThreadWorktreeRecord>>;
  threadProjectBindingsRef: LiveValue<Record<string, string> | null>;
  activeWorkspacePathRef: LiveValue<string | null>;
  pendingTurnStartsRef: LiveValue<PendingTurnStarts>;
  skillRuntimeRootRef: LiveValue<string>;
  cursorSessionIdsRef: LiveValue<Record<string, string>>;
  executionPathFor: (threadId: string | null | undefined, logicalPath: string) => string;
  bindThreadToProject: (threadId: string, projectPath: string) => void;
  rememberThread: (thread: Thread) => void;
  /** Latest known record for a thread, so a long-delayed delivery never
   * writes back a stale title or preview captured when it was scheduled. */
  currentThread?: (threadId: string) => Thread | null | undefined;
  /** Exact native process expected to own this Codex start. */
  onCodexRuntimeOwned?: (threadId: string, instance: string) => void;
  onExplicitChildStart?: (threadId: string, attemptId: string) => void;
  onExplicitChildStartSettled?: (threadId: string, attemptId: string, dispatched: boolean) => void;
  isExplicitChildStartCurrent?: (threadId: string, attemptId: string) => boolean;
  ensureManagedLocalThreadHydrated?: (threadId: string, assertCanStart: () => void) => Promise<void>;
  /** `deferred` marks a scheduled first prompt, which must not consume the
   * visible draft's pending handoff; `subagentsEnabled` is its snapshot. */
  onThreadCreated: (threadId: string, options?: { deferred?: boolean; subagentsEnabled?: boolean; subagentEngine?: SubagentEngine; nativeSubagentMax?: number; subagentMax?: number; nativeSubagentOptions?: NativeSubagentOptions; autoCompactTokens?: number }) => void;
  /**
   * The conversation's own Automatic-mode limit (a thread's, or the draft's
   * the user set in the composer), already reflected in `effectiveSettings`.
   * Absent while it follows the project or app default. A new thread keeps it.
   */
  threadSubagentMax?: number;
  /** The project or app default limit for this context's workspace. */
  defaultSubagentMax?: number;
  /** Runs only for a new project root, while its transient prompt is visible. */
  prepareNewThreadGit?: (threadId: string, workspace: Project, enabled: boolean) => Promise<boolean>;
  onThreadTitlePending?: (threadId: string, prompt: string) => void;
  onThreadTitleCancelled?: (threadId: string) => void;
  onThreadTitleRequested?: (threadId: string, prompt: string) => void;
  /** Only direct human-authored input accepted by a provider is learning evidence. */
  onAuthoredPromptAccepted?: (threadId: string, text: string, messageId: string, capturedAt?: number) => void;
  /** Live archive ownership. Existing threads must not start provider work
   * while their archive operation is awaiting cleanup or persistence. */
  isThreadArchiving?: (threadId: string) => boolean;
  /** Durable removal state, including completed archive/delete operations. */
  isThreadUnavailable?: (threadId: string) => boolean;
  persistThreadModel: (threadId: string, model: string) => void;
  persistThreadReasoning: (threadId: string, reasoning: ThreadReasoning) => void;
  persistThreadWorktrees: WriteValue<Record<string, ThreadWorktreeRecord>>;
  /** Restart the shared Codex app-server between idle turns so startup-only
   * capability config can be reapplied to an already loaded thread. Resolves
   * with the identity of the app-server that replaced it. */
  restartRuntimeForCapabilities: (threadId: string, allowOwnStarting?: boolean) => Promise<string>;
  /** Wait for view-first OpenAI navigation to finish preparing its runtime. */
  waitForThreadPreparation: (threadId: string) => Promise<void>;
  beginRunCheckpoint: (threadId: string, workspacePath: string, prompt: string, provider: Provider, model: string) => Promise<string | undefined>;
  discardRunCheckpoint: (threadId: string, expectedCheckpointId?: string) => void;
  refreshLocalSkills: () => Promise<unknown>;
  /** With an instance, the update is fenced to that app-server process. */
  ensureSkillRoots: (expectedRuntimeInstance?: string) => Promise<void>;
  scheduleClaudeThreadSave: (threadId: string) => void;
  scheduleCursorThreadSave: (threadId: string) => void;
}

interface SendMessageOptions {
  useComposerAttachments?: boolean;
  resolveSkillMentions?: boolean;
  skillInvocationText?: string;
  firstPromptAttemptId?: string;
  /** Durable attachments from the sending draft, even after navigation. */
  attachments?: AttachmentRecord[];
  prepareAttachments?: () => Promise<AttachmentRecord[] | null>;
  /** The user typed this. Applied only if it starts a turn directly; never captured for the queue. */
  typedFollowUp?: boolean;
}

interface SteerMessageOptions extends Pick<SendMessageOptions, "attachments" | "resolveSkillMentions" | "skillInvocationText" | "typedFollowUp"> {
  expectedThreadId?: string;
  expectedTurnId?: string;
  expectedRunStartedAt?: number;
  deliveryGuard?: () => boolean;
}

export interface TurnRunnerSnapshot {
  pendingFirstPrompts: readonly PendingFirstPrompt[];
  /** Presentation only; preparation must not write undelivered history. */
  pendingThreadPrompts: Readonly<Record<string, ChatMessage>>;
  /** Re-renders consumers when a parent preparation begins or settles. */
  subagentPreparationLockRevision: number;
}

export interface TurnRunnerCommands extends RemoteTurnRunner {
  beginFirstPrompt: (text: string) => string | undefined;
  finishFirstPrompt: (id: string | undefined) => void;
  sendMessage: (text: string, options?: SendMessageOptions) => Promise<boolean>;
  answerQuestions: (threadId: string, text: string, submission?: AgentQuestionSubmission) => Promise<boolean>;
  steerMessage: (text: string, options?: SteerMessageOptions) => Promise<boolean>;
  steerQueuedMessage: (queuedTurnId: string) => Promise<void>;
  retryQueuedMessage: (queuedTurnId: string) => void;
  removeQueuedMessage: (queuedTurnId: string) => void;
  beginEditQueuedMessage: (queuedTurnId: string) => boolean;
  finishEditQueuedMessage: (queuedTurnId: string, text?: string) => boolean;
  scheduleMessage: (text: string, deliverAt: number, options?: { useComposerAttachments?: boolean; skillInvocationText?: string }) => Promise<boolean>;
  rescheduleQueuedMessage: (queuedTurnId: string, deliverAt: number) => boolean;
  queueTimedMessageNow: (queuedTurnId: string) => boolean;
  beginEditNewThreadPrompt: (id: string) => boolean;
  finishEditNewThreadPrompt: (id: string, text?: string) => boolean;
  rescheduleNewThreadPrompt: (id: string, deliverAt: number) => boolean;
  sendNewThreadPromptNow: (id: string) => boolean;
  removeNewThreadPrompt: (id: string) => void;
  stopTurn: (draftAttemptId?: string) => Promise<void>;
  /** Start one claimed continuation of a parent run through the normal send path. */
  resumeParentTurn: (request: ParentResumeRequest) => Promise<void>;
  hasParentRunDelivery: (threadId: string) => boolean;
  parentRunFolderBusy: (threadId: string) => boolean;
  /** Fresh preview-switch authority before a parent has a captured crew. */
  getSubagentPreparationLockedReason: () => string | undefined;
}

export interface TurnRunnerPorts {
  host: Pick<EngineHost, "invoke">;
  getProjects: () => readonly Project[];
  getChatWorkspace: () => Project | null;
  getAppSettings: () => AppSettings;
  getQueueState: () => QueueState;
  /** A persisted idle status cannot authorize delivery until the provider
   * journal and any still-running work for this thread have been restored. */
  waitForRecovery?: (threadId: string) => Promise<void>;
  confirmSharedFolder: (message: string) => Promise<boolean>;
  subscribeWake: (wake: () => void) => () => void;
}

/**
 * One runner owns all local and remote delivery reservations in an engine.
 * update() supplies committed configuration and callbacks. Each command reads
 * that snapshot once, then rechecks live authority at admission boundaries.
 * start() attaches the clock and queue observers. Detaching the view never
 * erases a stop target or cancels a provider call already in flight.
 */
export function createTurnRunner(ports: TurnRunnerPorts) {
  let latestContext: TurnRunnerContext | undefined;
  function currentContext(): TurnRunnerContext {
    if (!latestContext) throw new Error("The turn runner has no workspace context.");
    return latestContext;
  }

  const unavailableTarget = "The original conversation, provider or workspace could not be confirmed. Remove this message and queue it again in the intended conversation.";
  const changedCheckout = "This conversation’s execution folder changed. Review the current checkout and retry the message there.";

  // The selected workspace can change freely. Only the live registry can
  // confirm that the original project still owns this path and its commands.
  function localWorkspaceIssue(ctx: TurnRunnerContext): string | undefined {
    const workspace = ctx.activeWorkspace;
    const live = workspace?.isChat ? ports.getChatWorkspace() : ports.getProjects().find((project) => project.id === workspace?.id);
    if (!workspace || !live || !sameWorkspace(live, workspace)
      || (workspace.isChat ? Boolean(ctx.activeProject) : !sameWorkspace(ctx.activeProject, workspace))) {
      return "The original workspace is unavailable or its folder changed. Open the intended workspace before sending this prompt.";
    }
    const projectPolicy = (project: Project | null) => JSON.stringify([
      project?.worktree, project?.overrides?.run, project?.overrides?.check, project?.overrides?.subagents,
    ]);
    if (!workspace.isChat && live !== ctx.activeProject && projectPolicy(live) !== projectPolicy(ctx.activeProject)) {
      return "The project checkout, commands or agent settings changed. Review the project and retry this prompt.";
    }
  }

  function localThreadIssue(ctx: TurnRunnerContext, target: LocalQueueTarget | undefined, thread: Thread): string | undefined {
    const current = currentContext();
    const id = thread.id;
    const known = current.currentThread?.(id);
    const binding = current.threadProjectBindingsRef.current?.[id];
    const task = useTaskStore.getState().tasks[id];
    if (!target || !known || known.id !== id || !task || task.threadId !== id
      || target.workspaceId !== ctx.activeWorkspace?.id || !sameFolder(target.workspacePath, ctx.activeWorkspace?.path)
      || target.provider !== ctx.effectiveSettings.provider || providerFromThread(known, target.provider) !== target.provider
      || providerFromThread(thread, target.provider) !== target.provider
      || !sameFolder(binding ?? known.cwd, target.workspacePath)
      || (ctx.deferredBinding !== undefined && !sameFolder(ctx.deferredBinding, binding))
      || current.isThreadUnavailable?.(id)) return unavailableTarget;
    // A prior isolated cwd can survive "Continue shared" in provider history.
    // The explicit project binding and the live checkout record own execution.
    const tree = current.threadWorktreesRef.current[id];
    if (tree && (tree.threadId !== id || tree.projectId !== target.workspaceId
      || !sameFolder(tree.projectPath, target.workspacePath) || tree.status === "removed" || tree.status === "missing")) {
      return "The original isolated checkout is unavailable. Restore it or explicitly continue in the shared project before retrying.";
    }
    if (!sameFolder(target.executionPath, tree?.path ?? target.workspacePath)
      || !sameFolder(target.executionPath, current.executionPathFor(id, target.workspacePath))
      || !sameFolder(target.executionPath, task.workspacePath)) return changedCheckout;
    if (tree && current.worktreeBusy) return "Wait for the isolated worktree operation to finish before retrying.";
  }

  function localDeliveryIssue(ctx: TurnRunnerContext): string | undefined {
    return localWorkspaceIssue(ctx) ?? (ctx.activeThread ? localThreadIssue(ctx, ctx.deferredTarget, ctx.activeThread) : undefined);
  }

  // Older queues only recorded the thread ID. They may attach when that
  // conversation is opened, but malformed newer records must never downgrade.
  function queuedTargetIssue(entry: QueuedTurn, ctx: TurnRunnerContext, explicitRetry = false): string | undefined {
    const saved = entry.localTarget;
    const target = ctx.deferredTarget;
    if (entry.threadId !== ctx.activeThread?.id || !target || saved === null) return unavailableTarget;
    if (saved) {
      if (saved.workspaceId !== target.workspaceId || !sameFolder(saved.workspacePath, target.workspacePath)
        || saved.provider !== target.provider) return unavailableTarget;
      if (!explicitRetry && !sameFolder(saved.executionPath, target.executionPath)) return changedCheckout;
    }
    return localDeliveryIssue(ctx);
  }

  function scheduledWorkspaceIssue(prompt: NewThreadTimedPrompt, ctx: TurnRunnerContext): string | undefined {
    if (!sameFolder(prompt.workspacePath, ctx.activeWorkspace?.path)
      || (prompt.workspaceId !== undefined && prompt.workspaceId !== ctx.activeWorkspace?.id)) {
      return "The scheduled prompt’s original workspace could not be confirmed. Remove it and schedule it again in the intended workspace.";
    }
    return localWorkspaceIssue(ctx);
  }

  let snapshot: TurnRunnerSnapshot = {
    subagentPreparationLockRevision: 0,
    pendingFirstPrompts: [],
    pendingThreadPrompts: {},
  };
  const listeners = new Set<() => void>();
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  function publish(change: Partial<TurnRunnerSnapshot>) {
    snapshot = { ...snapshot, ...change };
    for (const listener of listeners) listener();
  }
  function notifySubagentPreparationChanged() {
    publish({ subagentPreparationLockRevision: snapshot.subagentPreparationLockRevision + 1 });
  }
  function setPendingFirstPrompts(change: (current: TurnRunnerSnapshot["pendingFirstPrompts"]) => TurnRunnerSnapshot["pendingFirstPrompts"]) {
    publish({ pendingFirstPrompts: change(snapshot.pendingFirstPrompts) });
  }
  function setPendingThreadPrompts(change: (current: TurnRunnerSnapshot["pendingThreadPrompts"]) => TurnRunnerSnapshot["pendingThreadPrompts"]) {
    const pendingThreadPrompts = change(snapshot.pendingThreadPrompts);
    if (pendingThreadPrompts !== snapshot.pendingThreadPrompts) publish({ pendingThreadPrompts });
  }

  const queuedDeliveries = new Map<string, { threadId: string; context: TurnRunnerContext; retryCheckout?: boolean }>();
  // Only rows present at engine creation need cold recovery. Live enqueues
  // already hold their exact context, including during a renderer remount.
  const restoredQueues = new Map<string, QueuedTurn[]>();
  const awaitingTurnId = new Map<string, { row: QueuedTurn; runId: string; epoch: number }>();
  for (const row of storedLocalQueueCandidates()) {
    const entries = restoredQueues.get(row.threadId) ?? [];
    entries.push(row);
    restoredQueues.set(row.threadId, entries);
  }
  function queuedClaimGuard(threadId: string, row: QueuedTurn, owner: typeof attached): NonNullable<TurnRunnerContext["deliveryGuard"]> {
    const capture = queuedDeliveries.get(row.id);
    return (startedAt) => {
      if (!owner || attached !== owner || !capture || queuedDeliveries.get(row.id) !== capture) return false;
      const state = useTaskStore.getState();
      const claimed = state.tasks[threadId]?.queuedTurns.find((entry) => entry.id === row.id);
      return !state.workflowOwners[threadId] && claimed?.status === "sending" && !claimed.remoteDelivery
        && claimed.threadId === threadId && claimed.createdAt === row.createdAt && claimed.text === row.text
        && (capture.context.deliveryGuard?.(startedAt) ?? true);
    };
  }
  /**
   * What an open parent run needs to continue: the root's own delivery context,
   * captured when it started. Never read from the visible thread, and never
   * present after a reload, which is what keeps a loaded run from starting.
   */
  const parentRunDeliveries = new Map<string, TurnRunnerContext>();
  const activeQueuedDeliveries = new Set<string>();
  /** Shared-folder new starts own their folder before a provider assigns a thread id. */
  const pendingSharedDraftStarts = new Map<symbol, string>();
  /** One bounded recovery attempt for a local-provider slot still unwinding. */
  const queuedBusyRetries = new Set<string>();
  /** Delivery contexts for timed first prompts of not-yet-created threads. */
  const newThreadDeliveries = new Map<string, TurnRunnerContext>();
  /** New-thread starts run one at a time so the shared-folder check sees each. */
  let newThreadDeliveryChain: Promise<void> = Promise.resolve();
  const newThreadDeliveriesInFlight = new Set<string>();

  /**
   * Last timed-prompt clock check in this renderer session. `null` until the
   * first check after launch/reload, so anything already due then is missed.
   */
  let lastTimedClockCheckAt: number | null = null;
  let lastTimedPerformanceCheckAt: number | null = null;
  /** Failure text reported by a deferred new-thread start, keyed by prompt id. */
  const newThreadDeliveryErrors = new Map<string, string>();

  /**
   * Release the captured delivery contexts for a thread. A context pins the whole
   * App render context, so a deleted conversation must not keep one alive. With
   * no thread id every capture is dropped, which tests use to isolate cases.
   */
  function forgetQueuedDeliveries(threadId?: string): void {
    if (threadId === undefined) {
      restoredQueues.clear();
      awaitingTurnId.clear();
      queuedDeliveries.clear();
      parentRunDeliveries.clear();
      activeQueuedDeliveries.clear();
      pendingSharedDraftStarts.clear();
      queuedBusyRetries.clear();
      newThreadDeliveries.clear();
      newThreadDeliveryErrors.clear();
      newThreadDeliveriesInFlight.clear();
      newThreadDeliveryChain = Promise.resolve();
      lastTimedClockCheckAt = null;
      lastTimedPerformanceCheckAt = null;
      return;
    }
    for (const [queuedTurnId, delivery] of queuedDeliveries) {
      if (delivery.threadId === threadId) {
        awaitingTurnId.delete(queuedTurnId);
        queuedDeliveries.delete(queuedTurnId);
        queuedBusyRetries.delete(queuedTurnId);
      }
    }
    activeQueuedDeliveries.delete(threadId);
    restoredQueues.delete(threadId);
    parentRunDeliveries.delete(threadId);
  }

  /**
   * The deferred equivalent of pressing Send in a new-thread draft. The provider
   * identity and isolation choice come from the snapshot taken when the prompt
   * was scheduled, never from whatever the draft picker shows now. Errors are
   * captured for the scheduled row; they reach the visible banner only while
   * the user is looking at that same draft.
   */
  function newThreadDeliveryContext(context: TurnRunnerContext, prompt: NewThreadTimedPrompt): TurnRunnerContext {
    const base = queuedDeliveryContext({ ...context, activeThread: null }, prompt.threadId, prompt.attachments, prompt.resolveSkillMentions, prompt.skillInvocationText);
    // Rebuild the workspace defaults even when a child or a conversation with
    // its own crew is open. No part of that conversation's policy is a draft.
    const defaults = settingsWithProjectSubagents(ports.getAppSettings(), context.activeProject?.overrides?.subagents);
    const visible = () => useTaskStore.getState().activeThreadId === null
      && context.activeWorkspacePathRef.current === normalizedProjectPath(prompt.workspacePath);
    return {
      ...base,
      activeThread: null,
      activeThreadIsChild: false,
      scheduledDelivery: true,
      draftHandoff: undefined,
      draftThreadIsolated: prompt.snapshot.isolated,
      // The draft's own limit, never the visible thread's.
      threadSubagentMax: prompt.snapshot.subagentMax,
      // Instruction files are read for the scheduled provider when it starts.
      effectiveSettings: applyNewThreadSnapshot({ ...defaults, systemPrompt: "" }, prompt.snapshot),
      setError: (error) => {
        if (error) newThreadDeliveryErrors.set(prompt.id, error);
        if (visible()) context.setError(error);
      },
      setStatus: (status) => { if (visible()) context.setStatus(status); },
      setTransientStatus: (status) => { if (visible()) context.setTransientStatus(status); },
    };
  }

  const subagentPreparations = new Set<symbol>();
  const firstPromptAttempts = new Map<string, PendingFirstPrompt>();
  const firstPromptContexts = new Map<string, TurnRunnerContext>();
  const deliveringFirstPromptIds = new Set<string>();
  const getSubagentPreparationLockedReason = (): string | undefined => {
    if (subagentPreparations.size) {
      return "Wait for the parent turn to finish preparing before changing this preview.";
    }
    // Composer admission precedes deliverMessage. Read its captured policy
    // synchronously, including drafts no longer selected in the visible UI.
    for (const id of firstPromptAttempts.keys()) {
      const captured = firstPromptContexts.get(id);
      if (captured?.effectiveSettings.subagentsEnabled && captured.effectiveSettings.subagentEngine !== "native" && !captured.activeThreadIsChild
        && !(captured.activeThread && captured.childAgentLinks[captured.activeThread.id])) {
        return "Wait for the parent turn to finish preparing before changing this preview.";
      }
    }
    return undefined;
  };
  const beginFirstPrompt = (text: string): string | undefined => {
    const ctx = currentContext();
    if (ctx.activeThread || ctx.deferredDelivery || !ctx.activeWorkspace) return undefined;
    const selectedAttempt = ctx.activeFirstPromptIdRef?.current;
    if (selectedAttempt && firstPromptAttempts.has(selectedAttempt)) return undefined;
    const id = crypto.randomUUID();
    const prompt: PendingFirstPrompt = {
      id, workspacePath: normalizedProjectPath(ctx.activeWorkspace.path), text, status: "starting",
      attachmentNames: ctx.attachments.map((attachment) => attachment.name),
      provider: ctx.effectiveSettings.provider,
      model: ctx.effectiveSettings.model,
      isolated: ctx.draftThreadIsolated,
    };
    firstPromptAttempts.set(id, prompt);
    firstPromptContexts.set(id, ctx);
    ctx.onFirstPromptStarted?.(prompt);
    publish({
      pendingFirstPrompts: [...snapshot.pendingFirstPrompts, prompt],
      subagentPreparationLockRevision: snapshot.subagentPreparationLockRevision + 1,
    });
    ctx.setStartingDraftTurn(true);
    return id;
  };
  const finishFirstPrompt = (id: string | undefined) => {
    if (!id) return;
    const attempt = firstPromptAttempts.get(id);
    if (!attempt) return;
    firstPromptAttempts.delete(id);
    firstPromptContexts.delete(id);
    publish({
      pendingFirstPrompts: snapshot.pendingFirstPrompts.filter((prompt) => prompt.id !== id),
      subagentPreparationLockRevision: snapshot.subagentPreparationLockRevision + 1,
    });
    const ctx = currentContext();
    if (attempt && !ctx.activeThread && ctx.activeWorkspacePathRef.current === attempt.workspacePath
      && (!ctx.activeFirstPromptIdRef || ctx.activeFirstPromptIdRef.current === id)) ctx.setStartingDraftTurn(false);
    ctx.onFirstPromptFinished?.(id);
  };
  const createdFirstPromptThreads = new Map<string, string>();
  const bindPendingFirstPrompt = (attemptId: string | undefined, threadId: string) => {
    if (!attemptId) return;
    createdFirstPromptThreads.set(attemptId, threadId);
    const attempt = firstPromptAttempts.get(attemptId);
    if (attempt) firstPromptAttempts.set(attemptId, { ...attempt, threadId });
    setPendingFirstPrompts((current) => current.map((prompt) => prompt.id === attemptId ? { ...prompt, threadId } : prompt));
  };
  let draftStartGeneration = 0;
  const ordinarySharedDraftStarts = new Map<symbol, string | undefined>();
  const remoteStartAdmissions = new Map<string, Promise<void>>();
  const localStartRequests = new Map<string, { startRequestId: string; runStartedAt?: number; turnId?: string }>();

  const archiveOwnsThread = (threadId: string): boolean => {
    const current = currentContext();
    if (current.isThreadUnavailable?.(threadId)) {
      current.setError("This conversation is unavailable. Open an active conversation before sending another message.");
      return true;
    }
    if (!current.isThreadArchiving?.(threadId)) return false;
    current.setError("This thread is being archived. Wait for archiving to finish before sending another message.");
    return true;
  };

  // Returns true when the message was delivered; the Composer restores its
  // draft when it was not.
  const deliverMessage = async (
    ctx: TurnRunnerContext,
    text: string,
    mode: "turn" | "steer",
    onUnavailableSteer?: () => void,
    onResolutionFailure?: (reason: unknown) => void,
    // An argument, not context: contexts are captured for the queue and for
    // continuations, and neither may inherit the authority of a typed message.
    typedFollowUp = false,
  ): Promise<boolean> => {
    if (ctx.deliveryGuard && !ctx.deliveryGuard()) return false;
    const localDeferred = !ctx.remoteDelivery && Boolean(ctx.deferredDelivery || ctx.firstPromptAttemptId);
    if (localDeferred) {
      const issue = localDeliveryIssue(ctx);
      if (issue) {
        ctx.setError(issue);
        onResolutionFailure?.(new Error(issue));
        return false;
      }
      if (ctx.activeThread) {
        const thread = currentContext().currentThread?.(ctx.activeThread.id);
        if (!thread || thread.id !== ctx.activeThread.id) { ctx.setError(unavailableTarget); return false; }
        ctx = { ...ctx, activeThread: thread };
      }
    }
    // Capture before publishing an optimistic row. A synchronous subscriber
    // may advance the task before skill resolution starts.
    const steerOwner = mode === "steer" && ctx.activeThread ? useTaskStore.getState().tasks[ctx.activeThread.id] : undefined;
    const coordinationResume = mode === "turn" ? ctx.coordinationResume : undefined;
    const checkpointPrompt = coordinationResume ? PARENT_RUN_CHECKPOINT_LABEL : text;
    const noticeProvenance = coordinationResume ? { provenance: PARENT_NOTICE_PROVENANCE } : {};
    const submissionMessageId = ctx.remoteDelivery?.messageId ?? `local-${crypto.randomUUID()}`;
    const showPendingPrompt = (threadId: string, turnId?: string) => {
      setPendingThreadPrompts((current) => ({ ...current, [threadId]: {
        id: submissionMessageId, role: "user", text,
        attachments: messageImageAttachments(ctx.attachments),
        ...(turnId ? { turnId, steerStatus: "sending" as const } : {}),
      } }));
    };
    const explicitThreadId = mode === "turn" ? ctx.activeThread?.id : undefined;
    // A previous start may still own the thread even if the renderer hasn't
    // received its first event. Leave that start's identity and Stop intact.
    if (explicitThreadId) {
      try { assertTurnDispatchAvailable(explicitThreadId); }
      catch (reason) {
        if (!(reason instanceof TurnDispatchConflict)) throw reason;
        ctx.setError(friendlyError(reason));
        ctx.remoteDelivery?.refusedBeforeProvider?.();
        await ctx.remoteDelivery?.rejected("busy");
        return false;
      }
    }
    const explicitAttemptId = explicitThreadId ? crypto.randomUUID() : undefined;
    let explicitDispatched = false;
    const localStartRequestId = explicitAttemptId ?? crypto.randomUUID();
    const subagentPreparation = mode === "turn" && ctx.effectiveSettings.subagentsEnabled && ctx.effectiveSettings.subagentEngine !== "native"
      && !ctx.activeThreadIsChild && !(ctx.activeThread && ctx.childAgentLinks[ctx.activeThread.id])
      ? Symbol("parent sub-agent preparation") : undefined;
    if (subagentPreparation) {
      subagentPreparations.add(subagentPreparation);
      notifySubagentPreparationChanged();
    }
    const explicitAttemptCurrent = () => !explicitThreadId || !explicitAttemptId
      || ctx.isExplicitChildStartCurrent?.(explicitThreadId, explicitAttemptId) !== false;
    let finishProviderPreparation: (() => void) | undefined;
    let finishRemoteStartAdmission: (() => void) | undefined;
    let remotePreparation: RemotePromptPreparation | undefined;
    try {
    try {
      if (coordinationResume || ctx.effectiveSettings.provider === "openai" || ctx.effectiveSettings.provider === "claude") {
        finishProviderPreparation = beginProviderPreparation(ctx.effectiveSettings.provider === "claude" ? "anthropic" : ctx.effectiveSettings.provider);
      }
    } catch (reason) {
      ctx.setError(friendlyError(reason));
      return false;
    }
    if (explicitThreadId && explicitAttemptId) {
      try { ctx.onExplicitChildStart?.(explicitThreadId, explicitAttemptId); }
      catch (reason) { finishProviderPreparation?.(); ctx.setError(friendlyError(reason)); return false; }
    }
    const capturedAt = Date.now();
    const recordAuthoredPrompt = (threadId: string, messageId: string) => {
      // Generated reviews/handoffs explicitly disable mention resolution. A
      // wrapper may instead supply its original authored source separately.
      if (coordinationResume || ctx.activeThreadIsChild || (ctx.resolveSkillMentions === false && ctx.skillInvocationText === undefined)) return;
      const authoredText = ctx.skillInvocationText ?? text;
      if (!authoredText.trim()) return;
      try {
        ctx.onAuthoredPromptAccepted?.(threadId, authoredText, messageId, capturedAt);
      } catch {
        // Optional learning capture cannot turn a successful provider send
        // into an undelivered draft or remove an already accepted steer.
      }
    };
    const {
      activeThread, activeWorkspace, activeProject, running, attachments, deferredDelivery,
      effectiveSettings: configuredSettings, customAgents, openRouterModels, lmStudioModels = [], openAiCustomModels = [],
      runtimeStatus, claudeStatus, cursorStatus, account, openRouterReady, lmStudioReady, openAiCustomReady,
      workspaceGitInfo, draftThreadIsolated, worktreeBusy, skillsFolder, resolveSkillPrompt,
      childAgentPolicies, childAgentLinks, activeThreadIsChild, childAgentReadiness, persistChildAgentPolicies,
      threadWorktreesRef, threadProjectBindingsRef, activeWorkspacePathRef,
      pendingTurnStartsRef, skillRuntimeRootRef, cursorSessionIdsRef,
      executionPathFor, bindThreadToProject, rememberThread, onThreadCreated, persistThreadModel, persistThreadReasoning,
      persistThreadWorktrees, waitForThreadPreparation, beginRunCheckpoint: beginLocalRunCheckpoint, discardRunCheckpoint,
      refreshLocalSkills, ensureSkillRoots, scheduleClaudeThreadSave, scheduleCursorThreadSave,
      setThreads, setActiveThread, setAttachments, setDraftThreadIsolated: setContextDraftThreadIsolated,
      setStartingDraftTurn: setContextStartingDraftTurn, setError, setStatus, setTransientStatus,
      setRuntimeSetupOpen, setAuthRequiredOpen, openSettings,
    } = ctx;
    const designerDraft = ctx.firstPromptAttemptId && !activeThread && !deferredDelivery
      ? ctx.draftThemeDesigner
      : undefined;
    const ownsVisibleDraft = () => !(ctx.firstPromptAttemptId && ctx.activeFirstPromptIdRef
        && ctx.activeFirstPromptIdRef.current !== ctx.firstPromptAttemptId
        && useTaskStore.getState().activeThreadId !== createdFirstPromptThreads.get(ctx.firstPromptAttemptId));
    const setStartingDraftTurn = (starting: boolean) => { if (ownsVisibleDraft()) setContextStartingDraftTurn(starting); };
    const setDraftThreadIsolated = (isolated: boolean) => { if (ownsVisibleDraft()) setContextDraftThreadIsolated(isolated); };
    const childThread = Boolean(activeThreadIsChild || (activeThread && childAgentLinks[activeThread.id]));
    const budgetParent = activeThread ? childAgentLinks[activeThread.id]?.rootThreadId : undefined;
    let budgetAdmission: BudgetAdmission | undefined;
    const effectiveSettings = childThread ? settingsWithoutChildDelegation(configuredSettings) : configuredSettings;
    const nativeDelegation = effectiveSettings.subagentsEnabled && effectiveSettings.subagentEngine === "native";
    if (!text || !activeWorkspace) return false;
    const handoff = !activeThread && !ctx.scheduledDelivery ? ctx.draftHandoff : undefined;
    const sourceTree = handoff?.worktree;
    if (handoff) {
      if (handoff.targetProvider !== effectiveSettings.provider || normalizedProjectPath(handoff.workspacePath) !== normalizedProjectPath(activeWorkspace.path)
        || (sourceTree && (!draftThreadIsolated || !activeProject || activeWorkspace.isChat))) {
        setError("The handoff destination changed. Prepare a new handoff from the original thread.");
        return false;
      }
      // Historical messages and command titles are quoted evidence, not skill
      // invocations or fresh preferences to teach to the destination account.
      ctx = { ...ctx, resolveSkillMentions: false, skillInvocationText: undefined, resolveSkillPrompt: async (message) => message };
    }
    const initializeNewThreadGit = !ctx.remoteDelivery && !activeThread && !childThread && !activeWorkspace.isChat && !sourceTree && effectiveSettings.automaticGitInitialization === true;
    const beginRunCheckpoint: TurnRunnerContext["beginRunCheckpoint"] = ctx.remoteDelivery
      ? async (threadId) => {
        if (activeProject && !remotePreparation?.preparedCheckpointId) noteCheckpointSkipped(threadId);
        return remotePreparation?.preparedCheckpointId;
      } : (threadId, ...details) => {
        // Someone at this machine took over, unless this is an automatic continuation.
        if (!ctx.coordinationResume) noteLocalWork(threadId);
        return beginLocalRunCheckpoint(threadId, ...details);
      };
    const compactionReason = parentAutoCompactionUnavailableReason(effectiveSettings.provider, effectiveSettings.autoCompactTokens);
    if (compactionReason) {
      setError(compactionReason);
      return false;
    }
    if (activeThread && archiveOwnsThread(activeThread.id)) return false;
    if (isPullRequestMutationRunning(executionPathFor(activeThread?.id, activeWorkspace.path))) {
      setError("Wait for the pull request operation to finish before starting another model turn.");
      return false;
    }
    if (nativeDelegation) {
      const reason = nativeSubagentUnavailableReason(effectiveSettings.provider, {
        codexRuntime: runtimeStatus,
        claudeRuntime: claudeStatus,
        readiness: childAgentReadiness,
        nativeOptions: effectiveSettings.nativeSubagentOptions,
        nativeDefaultModel: effectiveSettings.model,
        autoCompactTokens: effectiveSettings.autoCompactTokens,
        nativeReasoningEfforts: ctx.nativeReasoningEfforts,
      });
      if (reason) {
        setError(reason);
        return false;
      }
    }
    for (const attachment of attachments) {
      const reason = attachment.kind === "image" ? unsupportedImageReason(attachment.path) : undefined;
      if (reason) {
        setError(reason);
        return false;
      }
    }
    const currentIsolation = activeThread ? threadWorktreesRef.current[activeThread.id] : undefined;
    if (currentIsolation && worktreeBusy) {
      setError("Wait for the isolated worktree operation to finish before starting another model turn.");
      return false;
    }
    if (currentIsolation?.status === "missing" || currentIsolation?.status === "removed") {
      setError("This thread's isolated worktree is unavailable. Recreate it or explicitly continue in the shared project before sending another message.");
      return false;
    }
    if (!ctx.remoteDelivery && !activeThread && draftThreadIsolated && (!workspaceGitInfo?.isRepo || !workspaceGitInfo.isRoot || !workspaceGitInfo.hasCommit)) {
      setError("Isolated threads require a Git repository root with at least one commit.");
      return false;
    }
    if (effectiveSettings.provider !== "claude" && effectiveSettings.provider !== "cursor" && !runtimeStatus?.available) {
      if (!deferredDelivery) setRuntimeSetupOpen(true);
      setError("Set up the model runtime before starting this prompt.");
      return false;
    }
    if (effectiveSettings.provider === "openai" && account?.type !== "chatgpt" && account?.type !== "apiKey") {
      if (!deferredDelivery) setAuthRequiredOpen(true);
      setError("Sign in with ChatGPT or use an OpenAI API key before starting this prompt.");
      return false;
    }
    if (effectiveSettings.provider === "openrouter" && !openRouterReady) {
      if (!deferredDelivery) openSettings("models");
      setError("Add an OpenRouter API key before using OpenRouter.");
      return false;
    }
    if (effectiveSettings.provider === "lmstudio" && !lmStudioReady) {
      if (!deferredDelivery) openSettings("models");
      setError("Start the LM Studio local server and load at least one model before using LM Studio.");
      return false;
    }
    if (effectiveSettings.provider === "openai_custom" && !openAiCustomReady) {
      if (!deferredDelivery) openSettings("models");
      setError(OPENAI_CUSTOM_NOT_READY);
      return false;
    }
    if (effectiveSettings.provider === "claude" && (!claudeStatus?.available || !claudeStatus.loggedIn)) {
      if (!deferredDelivery) openSettings("models");
      setError(!claudeStatus?.available
        ? "Install Claude Code, then sign in or add an Anthropic API key before using the Claude provider."
        : claudeStatus.billing === "apiKey"
          ? "Add an Anthropic API key in Models & accounts, or switch Claude back to your subscription."
          : "Sign in to Claude Code before using your Claude subscription.");
      return false;
    }
    if (effectiveSettings.provider === "cursor" && (!cursorStatus?.available || !cursorStatus.loggedIn)) {
      if (!deferredDelivery) openSettings("models");
      setError(cursorStatus?.available ? "Refresh Cursor's connection or sign in from Models & accounts before using your Cursor subscription." : "Install Cursor Agent, then sign in before using the Cursor provider.");
      return false;
    }
    if (effectiveSettings.provider === "openrouter" && !effectiveSettings.model.trim()) {
      setError("Choose an OpenRouter model before starting this thread.");
      return false;
    }
    if (effectiveSettings.provider === "lmstudio" && !effectiveSettings.model.trim()) {
      setError("Choose an LM Studio model before starting this thread.");
      return false;
    }
    if (effectiveSettings.provider === "openai_custom" && !effectiveSettings.model.trim()) {
      setError(OPENAI_CUSTOM_NO_MODEL);
      return false;
    }
    const openRouterModel = effectiveSettings.provider === "openrouter"
      ? openRouterModels.find((entry) => entry.id === effectiveSettings.model)
      : undefined;
    const lmStudioModel = effectiveSettings.provider === "lmstudio"
      ? lmStudioModels.find((entry) => entry.id === effectiveSettings.model)
      : undefined;
    const modelContextWindow = openRouterModel?.context_length ?? lmStudioModel?.maxContextLength ?? (effectiveSettings.provider === "openai_custom"
      ? openAiCustomModels.find((entry) => entry.id === effectiveSettings.model)?.contextWindow : undefined);
    let providerText: string;
    // App-stored prompts are retired. The turn's authored instructions come
    // from the instruction files, read fresh below.
    let resolvedSystemPrompt = "";
    let userSkillMetadata: Pick<ChatMessage, "skillReferences" | "skillsFolder" | "skillDependencies"> = {};
    // What this turn's instructions were built from, for the dock's audit.
    const receiptGeneration = turnContextRecordingGeneration();
    let contextReceipt: TurnContextReceipt | null = null;
    let receiptAttempt: ReturnType<typeof beginTurnContextReceipt> | undefined;
    // Instruction files left out of this turn, shown once it has started.
    const skippedInstructionFiles: string[] = [];
    if (activeThread && !deferredDelivery) {
      // Acknowledge the authored prompt before skill scans, checkpoints,
      // transcript saves or provider startup. This row is never persisted.
      showPendingPrompt(activeThread.id, steerOwner?.activeTurnId);
    }
    if (mode === "steer" && running && activeThread) {
      const expectedSteerTurnId = steerOwner?.activeTurnId;
      const expectedSteerRunStartedAt = steerOwner?.agentRunStartedAt;
      try {
        if (ctx.resolveSkillPrompts) {
          // Steering changes only user input. Never re-resolve or resend the
          // running turn's frozen system policy.
          const resolved = await ctx.resolveSkillPrompts(text, "", ctx.resolveSkillMentions === false ? "" : ctx.skillInvocationText);
          providerText = resolved.prompt;
          userSkillMetadata = { skillReferences: ctx.resolveSkillMentions === false ? [] : resolved.skillReferences, skillsFolder: resolved.skillsFolder, skillDependencies: resolved.skillDependencies };
        } else {
          providerText = await resolveSkillPrompt(text, ctx.skillInvocationText);
          userSkillMetadata = ctx.resolveSkillMentions === false ? { skillReferences: [] } : ctx.getSkillReferences?.(text, ctx.skillInvocationText) ?? {};
        }
      } catch (reason) {
        onResolutionFailure?.(reason);
        setError(friendlyError(reason));
        return false;
      }
      const sentAttachments = [...attachments];
      if (ctx.deliveryGuard && !ctx.deliveryGuard()) return false;
      if (localDeferred) {
        const issue = localDeliveryIssue(ctx);
        if (issue) {
          ctx.setError(issue);
          onResolutionFailure?.(new Error(issue));
          return false;
        }
      }
      const currentSteerOwner = useTaskStore.getState().tasks[activeThread.id];
      if (currentContext().isThreadArchiving?.(activeThread.id)
        || currentContext().isThreadUnavailable?.(activeThread.id)
        || !expectedSteerTurnId
        || currentSteerOwner?.status !== "running"
        || currentSteerOwner.agentRunId !== steerOwner?.agentRunId
        || currentSteerOwner.activeTurnId !== expectedSteerTurnId
        || currentSteerOwner.agentRunStartedAt !== expectedSteerRunStartedAt) {
        onUnavailableSteer?.();
        return false;
      }
      setError(null);
      const steerMessageId = submissionMessageId;
      useTaskStore.getState().appendUserMessage(activeThread.id, {
        id: steerMessageId,
        role: "user",
        text,
        ...userSkillMetadata,
        attachments: messageImageAttachments(sentAttachments),
        turnId: expectedSteerTurnId,
        steerStatus: "sending",
      });
      try {
        if (ctx.remoteDelivery) await ctx.remoteDelivery.beforeDispatch({ threadId: activeThread.id, messageId: steerMessageId,
          provider: effectiveSettings.provider, turnId: expectedSteerTurnId, permission: effectiveSettings.permission });
        if (ctx.remoteDelivery) {
          ctx.remoteDelivery.assertAllowed();
          // Steering reuses the existing provider turn and its MCP descriptor.
          // Remove only its appearance authority before handing off remote input.
          revokeThemeToolsForThread(activeThread.id);
        }
        if (isClaudeThread(activeThread)) {
          const steerRuntimeId = ctx.remoteDelivery
            ? await ctx.remoteDelivery.invokeSteer<string>("claude_turn_steer", { threadId: activeThread.id, prompt: providerText,
              attachments: [], expectedTurnId: expectedSteerTurnId })
            : await steerClaudeTurn(
            activeThread.id,
            providerText,
            sentAttachments.map((attachment) => ({ path: attachment.path, kind: attachment.kind === "image" ? "image" : "file" })),
            expectedSteerTurnId,
          );
          // Claude reads steering between steps. Its lifecycle events then
          // move this message from "queued" to "read" (claudeEvents.ts).
          useTaskStore.getState().setMessageSteerStatus(activeThread.id, steerMessageId, claudeSteerReadState(activeThread.id, expectedSteerTurnId, steerRuntimeId) ?? "queued", steerRuntimeId);
          scheduleClaudeThreadSave(activeThread.id);
        } else if (isCursorThread(activeThread)) {
          if (ctx.remoteDelivery) await ctx.remoteDelivery.invokeSteer("cursor_turn_steer", { threadId: activeThread.id, prompt: providerText,
            attachments: [], expectedTurnId: expectedSteerTurnId });
          else await steerCursorTurn(
            activeThread.id,
            providerText,
            sentAttachments.map((attachment) => ({ path: attachment.path, kind: attachment.kind === "image" ? "image" : "file" })),
            expectedSteerTurnId,
          );
          scheduleCursorThreadSave(activeThread.id);
        } else {
          const expectedTurnId = expectedSteerTurnId;
          if (!expectedTurnId) throw new Error("The active turn is still starting");
          const steerParams = {
            threadId: activeThread.id,
            expectedTurnId,
            input: buildTurnInput(providerText, sentAttachments),
          };
          if (ctx.remoteDelivery) await ctx.remoteDelivery.invokeSteer("codex_steer", steerParams);
          else await rpc("turn/steer", steerParams);
        }
        if (ctx.remoteDelivery) await ctx.remoteDelivery.accepted({ threadId: activeThread.id, turnId: expectedSteerTurnId, messageId: steerMessageId });
        if (!isClaudeThread(activeThread)) useTaskStore.getState().setMessageSteerStatus(activeThread.id, steerMessageId, "accepted");
        recordAuthoredPrompt(activeThread.id, steerMessageId);
        setAttachments((current) => withoutSentAttachments(current, sentAttachments));
        setTransientStatus(isClaudeThread(activeThread) ? "Steer sent to Claude" : "Steer accepted by the active turn");
        return true;
      } catch (reason) {
        if (ctx.remoteDelivery) await ctx.remoteDelivery.failure(reason);
        if (deliveryIsUncertain(reason) || ctx.remoteDelivery?.result().state === "uncertain") {
          // Keep uncertain input visible without returning it to the draft or
          // automatically queueing another copy after a transport failure.
          useTaskStore.getState().setMessageSteerStatus(activeThread.id, steerMessageId, "unconfirmed");
          setAttachments((current) => withoutSentAttachments(current, sentAttachments));
          if (isClaudeThread(activeThread)) scheduleClaudeThreadSave(activeThread.id);
          else if (isCursorThread(activeThread)) scheduleCursorThreadSave(activeThread.id);
          setError("The provider may have received this steering message, but delivery could not be confirmed. It remains visible in this conversation; inspect the current work before retrying it.");
          return true;
        }
        // The message never reached the runtime — remove the optimistic bubble
        // so a retry does not duplicate it in the timeline.
        useTaskStore.getState().removeMessage(activeThread.id, steerMessageId);
        if (isUnavailableSteerError(reason)) {
          // A lifecycle update may still be crossing the Tauri bridge. Let the
          // caller preserve this as a normal queued follow-up instead of
          // presenting the harmless timing race as a broken provider.
          onUnavailableSteer?.();
        } else {
          setError(friendlyError(reason));
        }
        return false;
      }
    }

    // First-token diagnostics: every await between Send and the native start
    // below falls between the `send` and `frontend_prepared` marks.
    const timing = beginTurnTiming({
      provider: effectiveSettings.provider,
      model: effectiveSettings.model,
      effort: effectiveSettings.ultra ? "ultra" : effectiveSettings.reasoningEffort,
      permission: effectiveSettings.permission,
      newThread: !activeThread,
      projectPath: activeWorkspace.path,
    });
    timing.detail("subagents", effectiveSettings.subagentsEnabled ? effectiveSettings.subagentEngine : "off");
    if (deferredDelivery || coordinationResume) timing.detail("automatic", true);
    if (activeThread) timing.bind(activeThread.id);
    const willUseSharedFolder = !activeWorkspace.isChat && !currentIsolation && !(draftThreadIsolated && !activeThread);
    const sharedDraftStart = !activeThread && willUseSharedFolder ? Symbol("shared draft start") : undefined;
    const sharedFolderOverlapMessage = activeThread
      ? "This queued follow-up is waiting because another conversation is working in the same shared project folder. Start it again after that task finishes."
      : "This scheduled prompt did not start because another conversation is working in the same shared project folder. Start it again after that task finishes, or reschedule it.";
    const anotherSharedRun = (ownThreadId = activeThread?.id): boolean => {
      if (!willUseSharedFolder) return false;
      const sharedPath = normalizedProjectPath(activeWorkspace.path);
      if ([...pendingSharedDraftStarts].some(([token, path]) => token !== sharedDraftStart && path === sharedPath)) return true;
      // The parent's crew already shares this folder by design. Both an
      // automatic continuation and the user's next message may coordinate it;
      // unrelated conversations still require the existing overlap handling.
      return sharedFolderRunActive(ctx, sharedPath, ownThreadId, (threadId) => Boolean(activeThread
        && ctx.childAgentLinks[threadId]?.rootThreadId === activeThread.id));
    };
    const needsSharedFolderConfirmation = willUseSharedFolder && anotherSharedRun();
    if (needsSharedFolderConfirmation && deferredDelivery) {
      // A queued follow-up starts on its own schedule, possibly while the
      // user is reading another conversation. A modal there would block the
      // whole window with no context, but silently allowing two models to
      // edit one shared folder is unsafe. Hold the queue at this entry and
      // let the user retry it once the other run is finished.
      if (activeThread) useTaskStore.getState().upsertActivity(activeThread.id, {
        id: `shared-folder-overlap-${activeThread.id}-${Date.now()}`,
        kind: "warning",
        title: "Another thread is working in this project folder",
        detail: sharedFolderOverlapMessage,
      });
      throw new Error(sharedFolderOverlapMessage);
    }

    setError(null);
    // Workspace identity captured at send start. After each await below the
    // continuation may resume in a different workspace; installation into the
    // visible UI (thread list, active thread) is then skipped, while the
    // thread itself still starts and stays bound to its own project.
    const sendWorkspacePath = normalizedProjectPath(activeWorkspace.path);
    const originalThreadBinding = activeThread ? threadProjectBindingsRef.current?.[activeThread.id] : undefined;
    const sendThreadBinding = originalThreadBinding === undefined ? undefined : normalizedProjectPath(originalThreadBinding);
    const selectedThreadAtSend = useTaskStore.getState().activeThreadId;
    let activatedCreatedThreadId: string | undefined;
    const workspaceChangedMidSend = () => activeWorkspacePathRef.current !== sendWorkspacePath;
    const threadSelectionChangedMidSend = () => {
      const selectedThread = useTaskStore.getState().activeThreadId;
      if (ctx.firstPromptAttemptId && ctx.activeFirstPromptIdRef
        && ctx.activeFirstPromptIdRef.current !== ctx.firstPromptAttemptId
        && (!activatedCreatedThreadId || selectedThread !== activatedCreatedThreadId)) return true;
      return selectedThread !== selectedThreadAtSend && selectedThread !== activatedCreatedThreadId;
    };
    let pendingStart: PendingTurnStart | undefined;
    let cursorAttempt: CursorStartAttempt | undefined;
    let guardedRunStartedAt: number | undefined;
    let draftGeneration: number | undefined;
    // Mark the start synchronously, before the first await, so Stop and the
    // composer reflect it immediately — and only on the thread actually
    // starting. A send with no active thread yet is tracked by the draft
    // flag until the created thread's own status takes over.
    const startingThreadId = activeThread?.id;
    // A refused start must leave the parent run exactly as it was. Stop and a
    // newer start are checked first, so a slow failure can never undo either.
    const parentRunBefore: ParentRun | undefined = startingThreadId ? useTaskStore.getState().parentRuns[startingThreadId] : undefined;
    const parentDeliveryBefore = startingThreadId ? parentRunDeliveries.get(startingThreadId) : undefined;
    const parentStopEpochBefore = startingThreadId ? parentRunStopEpoch(startingThreadId) : 0;
    let startedAgentRunId: string | undefined;
    if (startingThreadId) {
      if (ctx.remoteDelivery) {
        let finish!: () => void;
        const admission = new Promise<void>((resolve) => { finish = resolve; });
        remoteStartAdmissions.set(startingThreadId, admission);
        finishRemoteStartAdmission = () => {
          if (remoteStartAdmissions.get(startingThreadId) === admission) remoteStartAdmissions.delete(startingThreadId);
          finish();
        };
      }
      if (effectiveSettings.provider === "cursor") cursorAttempt = beginCursorTurnStart(startingThreadId, useTaskStore.getState().tasks[startingThreadId]?.activeTurnId);
      useTaskStore.getState().beginAgentRun(startingThreadId, undefined, coordinationResume?.dispatchId, typedFollowUp && !deferredDelivery);
      guardedRunStartedAt = useTaskStore.getState().tasks[startingThreadId]?.agentRunStartedAt;
      startedAgentRunId = useTaskStore.getState().tasks[startingThreadId]?.agentRunId;
      pendingStart = pendingTurnStartsRef.current.begin(startingThreadId);
      useTaskStore.getState().setTaskStatus(startingThreadId, "starting");
    } else if (!deferredDelivery) {
      // A scheduled first prompt is not the visible draft: it must neither
      // cancel the user's own draft send nor be cancelled by its Stop.
      draftGeneration = ++draftStartGeneration;
      setStartingDraftTurn(true);
    }
    const draftCancelled = () => ctx.firstPromptAttemptId
      ? firstPromptAttempts.get(ctx.firstPromptAttemptId)?.status !== "starting"
      : draftGeneration !== undefined && draftGeneration !== draftStartGeneration;
    setStatus("Starting");

    let startedThreadId: string | undefined;
    let sentMessageId: string | undefined;
    let providerAccepted = false;
    let activeTurnBeforeDispatch: string | undefined;
    let completedTurnBeforeDispatch: string | undefined;
    let provisionalWorktree: CreatedWorktree | undefined;
    let provisionalPersisted = false;
    let childBridge: ChildAgentBridgeResult | null = null;
    // Opt-out during preparation ends the promise without cancelling the
    // user's foreground prompt. Never recreate a run deleted by that action.
    const parentRunRetiredDuringStart = () => {
      const threadId = startingThreadId ?? startedThreadId;
      return Boolean(threadId && parentRunStopEpoch(threadId) !== (startingThreadId ? parentStopEpochBefore : 0));
    };
    // True only while this turn can still be followed by a managed crew.
    let parentRunReady = false;
    let sentAttachments = [...attachments];
    let preparedExecutionPath: string | undefined;
    let ownedCheckpointId: string | undefined;
    // The skill resolution the prompt was built from, while it can go stale.
    let resolvedSkills: { result: ResolvedSkillPrompts; mentionSource: string | undefined } | undefined;
    /**
     * Right before dispatch: if the skills library changed after the prompt
     * was resolved (a refresh during bridge, runtime or checkpoint
     * preparation), resolve it again. The prompt already built is sent only
     * if that fresh resolution is identical; otherwise the start is refused
     * before anything reaches the provider. Returns whether it re-resolved.
     */
    const confirmSkillsCurrent = async (): Promise<boolean> => {
      if (!resolvedSkills || resolvedSkills.result.isCurrent?.() !== false || !ctx.resolveSkillPrompts) return false;
      const fresh = await ctx.resolveSkillPrompts(text, "", resolvedSkills.mentionSource);
      assertCanStart();
      if (!sameSkillResolution(resolvedSkills.result, fresh)) {
        throw new Error("The skills library changed while preparing this prompt. Please send it again.");
      }
      resolvedSkills = { ...resolvedSkills, result: fresh };
      return true;
    };
    /**
     * After the last await before dispatch (root publication, a remote
     * `beforeDispatch`): a library change during it leaves the prompt built
     * from the old library, so the start is refused. Synchronous, so nothing
     * can change between this check and the dispatch itself. No provider call
     * was made, so a remote delivery records a definitive rejection.
     */
    const assertSkillsStillCurrent = () => {
      if (resolvedSkills?.result.isCurrent?.() === false) {
        ctx.remoteDelivery?.refusedBeforeProvider?.();
        throw new Error("The skills library changed while preparing this prompt. Please send it again.");
      }
    };
    // The run checkpoint starts as soon as its thread and folder are known
    // and runs alongside the preparation that cannot touch project files.
    // It is always joined before the prompt is dispatched, so the snapshot
    // still precedes anything the model can do.
    type RunCheckpointAttempt = { threadId: string; path: string; result: Promise<string | undefined>; capturedAt?: number };
    let runCheckpoint: RunCheckpointAttempt | undefined;
    const startRunCheckpoint = (threadId: string, path: string) => {
      if (runCheckpoint) return;
      timing.mark("checkpoint_started");
      const result = beginRunCheckpoint(threadId, path, checkpointPrompt, effectiveSettings.provider, effectiveSettings.model);
      const started: RunCheckpointAttempt = { threadId, path, result };
      runCheckpoint = started;
      // The capture time is kept here and becomes `checkpoint_done` only once
      // the provider accepts the prompt (see publishRetainedCheckpoint).
      result.then((id) => { if (id) started.capturedAt = Date.now(); }, () => undefined);
    };
    // Only a snapshot this turn keeps counts as done: a folder without
    // checkpoints, a failed snapshot, a stale folder's snapshot, or one a
    // cancelled or refused start discards records none.
    const publishRetainedCheckpoint = () => {
      if (ownedCheckpointId && runCheckpoint?.capturedAt !== undefined) timing.mark("checkpoint_done", runCheckpoint.capturedAt);
    };
    const joinRunCheckpoint = async (threadId: string, path: string) => {
      if (runCheckpoint && (runCheckpoint.threadId !== threadId || normalizedProjectPath(runCheckpoint.path) !== normalizedProjectPath(path))) {
        // Started for a folder this turn no longer runs in.
        const stale = runCheckpoint;
        runCheckpoint = undefined;
        const staleId = await stale.result.catch(() => undefined);
        if (staleId) discardRunCheckpoint(stale.threadId, staleId);
      }
      startRunCheckpoint(threadId, path);
      ownedCheckpointId = await runCheckpoint!.result;
      timing.mark("checkpoint_joined");
    };
    let createdLocalThread: Thread | undefined;
    const assertCanStart = () => {
      if (ctx.remoteDelivery) ctx.remoteDelivery.assertAllowed();
      if (localDeferred) {
        const issue = localDeliveryIssue(ctx) ?? (createdLocalThread && preparedExecutionPath
          ? localThreadIssue(ctx, {
            workspaceId: activeWorkspace.id, workspacePath: activeWorkspace.path,
            executionPath: preparedExecutionPath, provider: effectiveSettings.provider,
          }, createdLocalThread) : undefined);
        if (issue) throw new Error(issue);
      }
      const ownedThreadId = startedThreadId ?? startingThreadId;
      if (ownedThreadId && (currentContext().isThreadArchiving?.(ownedThreadId)
        || currentContext().isThreadUnavailable?.(ownedThreadId))) {
        throw new CancelledTurnStart("The thread became unavailable before the model turn could start");
      }
      if (!explicitAttemptCurrent()) throw new CancelledTurnStart("A newer explicit child turn superseded this preparation");
      if (startingThreadId && guardedRunStartedAt !== undefined
        && useTaskStore.getState().tasks[startingThreadId]?.agentRunStartedAt !== guardedRunStartedAt) {
        throw new CancelledTurnStart("A newer turn superseded this preparation");
      }
      if (ctx.deliveryGuard && !ctx.deliveryGuard(guardedRunStartedAt)) throw new CancelledTurnStart("The parent conversation or turn changed before this instruction was delivered");
      if (coordinationResume?.execution) {
        const validate = currentContext().parentExecutionCurrent;
        const difference = validate ? validate(coordinationResume.execution) : PARENT_EXECUTION_UNCONFIRMED;
        if (difference) throw new ParentExecutionChanged(difference);
      }
      if (cursorAttempt && (cursorAttempt.owner.closed || !isCurrentCursorTurnStart(startedThreadId ?? startingThreadId!, cursorAttempt))) {
        throw new CancelledTurnStart("This Cursor start was superseded");
      }
      if (pendingStart?.cancelRequested || (!activeThread && draftCancelled())) {
        throw new CancelledTurnStart("Stopped before starting the model turn");
      }
      if (parentRunRetiredDuringStart()) parentRunReady = false;
      if (activeThread) {
        const binding = threadProjectBindingsRef.current?.[activeThread.id];
        const liveThreadBinding = binding === undefined ? undefined : normalizedProjectPath(binding);
        const liveIsolation = threadWorktreesRef.current[activeThread.id];
        if (liveIsolation?.status === "missing" || liveIsolation?.status === "removed") {
          throw new CancelledTurnStart("The thread's isolated worktree became unavailable before starting the model turn");
        }
        if (liveThreadBinding !== sendThreadBinding
          || preparedExecutionPath !== undefined
            && normalizedProjectPath(executionPathFor(activeThread.id, activeWorkspace.path)) !== normalizedProjectPath(preparedExecutionPath)) {
          throw new CancelledTurnStart("The thread's execution folder changed before starting the model turn");
        }
      }
      // Preparation can await skill scans, bridges, worktrees and checkpoints.
      // A scheduled first prompt has no task identity during the early awaits,
      // so another shared-folder turn may start after the initial preflight.
      // Check the live owner again at each boundary, including immediately
      // before the provider call; exclude the thread this send just created.
      if (deferredDelivery && anotherSharedRun(startedThreadId ?? activeThread?.id)) {
        throw new Error(sharedFolderOverlapMessage);
      }
    };

    // The approved cross-provider destinations are captured once, on the first
    // turn of a thread, and reused verbatim afterwards. Binding them to the
    // thread id can only happen once the runtime has reported it.
    const rememberChildAgentPolicy = (threadId: string) => {
      if (!childBridge) return;
      const { policy, captured, policyUpdated } = childBridge;
      // Bind the dispatched model with the thread. Editing the model picker
      // while this turn runs changes the settings for the next turn only.
      if (childBridge.launch.toolNames.includes("create_custom_theme")) {
        bindSessionToThread(policy.sessionId, threadId, {
          model: effectiveSettings.model.trim() || undefined,
          supportsImageInput: openRouterModel?.supportsImageInput === true
            || Boolean(lmStudioModel?.imageInputEndpoint && lmStudioModel.imageInputEndpoint === effectiveSettings.lmStudioBaseUrl.trim()),
        });
      }
      if (!captured && !policyUpdated && policy.rootThreadId === threadId) return;
      const next = { ...policy, rootThreadId: threadId };
      childBridge = { ...childBridge, policy: next, captured: false, policyUpdated: false };
      cacheChildAgentPolicy(next);
      persistChildAgentPolicies((current) => ({ ...current, [next.sessionId]: next }));
    };

    /**
     * Record the run before any provider request. A renderer reload after this
     * leaves an honest paused state instead of silently losing the promise the
     * model was given, and nothing here can start work on its own.
     */
    const openParentRun = (thread: Thread, executionPath: string) => {
      const policy = childBridge?.policy;
      if (parentRunRetiredDuringStart()) parentRunReady = false;
      if (!parentRunReady || !policy) return;
      const agentRunId = useTaskStore.getState().tasks[thread.id]?.agentRunId;
      const provider = effectiveSettings.provider;
      const execution: ParentExecution = {
        provider,
        // The same normalization the root's own later state resolves through.
        model: modelForProvider(provider, effectiveSettings.model),
        reasoningEffort: effectiveSettings.reasoningEffort,
        ultra: effectiveSettings.ultra === true,
        serviceTier: effectiveSettings.serviceTier,
        permission: effectiveSettings.permission,
        engine: sanitizeSubagentEngine(effectiveSettings.subagentEngine),
        subagentsEnabled: effectiveSettings.subagentsEnabled,
        executionPath,
        sessionId: policy.sessionId,
        policyCapturedAt: policy.capturedAt,
        endpoint: provider === "lmstudio" ? effectiveSettings.lmStudioBaseUrl : provider === "openai_custom" ? effectiveSettings.openaiCustomBaseUrl : "",
        authKey: parentAuthKey({
          provider,
          claude: claudeStatus,
          cursor: cursorStatus,
          account,
          ready: provider === "openrouter" ? openRouterReady
            : provider === "openai_custom" ? openAiCustomReady
            : provider === "lmstudio" ? Boolean(lmStudioReady && lmStudioModels.some((model) => model.id === effectiveSettings.model)) : undefined,
        }),
        authGeneration: providerAuthGeneration(provider),
      };
      useTaskStore.getState().updateParentRun(thread.id, (run) => run
        ? { ...run, sessionId: policy.sessionId, execution, autoResume: true, ownerRunId: agentRunId ?? run.ownerRunId }
        : { id: crypto.randomUUID(), rootThreadId: thread.id, sessionId: policy.sessionId, phase: "active", ownerRunId: agentRunId,
          resumesUsed: 0, wokenQuestions: [], execution, autoResume: true });
      const capture = (owner?: RemoteEngineOwner) => parentRunDeliveries.set(thread.id, { ...queuedDeliveryContext({ ...ctx, activeThread: thread }, thread.id, [], false),
        // Each continuation needs a fresh durable native step, never reuse the
        // accepted prompt's dispatch identity or silently fall back to local.
        firstPromptAttemptId: undefined, deliveryGuard: undefined, coordinationResume: undefined, remoteDelivery: undefined, remoteStop: undefined, remoteEngineOwner: owner,
        remoteNextDelivery: owner && ctx.remoteDelivery?.childStep ? (stepId) => ctx.remoteDelivery!.childStep!(stepId, thread.id) : undefined });
      if (ctx.remoteDelivery) {
        const delivery = ctx.remoteDelivery;
        if (!delivery.openOwner) throw new HostReadError("unsupported", "Native parent ownership is not connected.");
        const runId = useTaskStore.getState().parentRuns[thread.id]!.id;
        return (async () => {
          const ownerHandle = delivery.ownerHandle ?? await delivery.openOwner!("parent", runId, thread.id);
          await delivery.bindOwner?.(thread.id);
          const owner: RemoteEngineOwner = { generation: delivery.metadata().generation, threadId: thread.id, runId: delivery.ownerRunId ?? runId, parentRunId: runId, stopEpoch: parentRunStopEpoch(thread.id), kind: "parent", ownerHandle };
          rememberRemoteEngineOwner(owner); capture(owner);
        })();
      }
      if (ctx.localOwnerHandle) {
        rememberRemoteEngineOwner({ generation: 0, local: true, threadId: thread.id, kind: "parent", runId: ctx.localOwnerRunId!, parentRunId: useTaskStore.getState().parentRuns[thread.id]!.id, stopEpoch: parentRunStopEpoch(thread.id), ownerHandle: ctx.localOwnerHandle });
      } else forgetRemoteEngineOwner(thread.id);
      capture();
    };

    // Shared body of the Claude/Cursor subscription paths: bootstrap the
    // locally-owned thread record, bump its preview, mark the run, take the
    // checkpoint, post the optimistic message, then hand off to the provider
    // strategy for its transcript save + start RPC. Cleanup on failure is
    // handled by sendMessage's own catch via the shared mutable markers.
    const runLocalTurn = async (
      provider: "claude" | "cursor",
      executionPath: string,
      strategy: {
        prepareTurn: (thread: Thread, updatedThread: Thread) => Promise<void>;
        startTurn: (thread: Thread) => Promise<{ turnId: string; superseded?: boolean; stopped?: boolean }>;
        afterStart?: (threadId: string) => void;
        hardStop: (threadId: string, turnId?: string) => Promise<unknown>;
      },
    ): Promise<boolean> => {
      let thread = activeThread;
      if (!thread) {
        thread = { id: crypto.randomUUID(), name: null, preview: text.slice(0, 140), cwd: executionPath, updatedAt: Math.floor(Date.now() / 1000), modelProvider: provider };
        assertTurnDispatchAvailable(thread.id);
        startedThreadId = thread.id;
        bindPendingFirstPrompt(ctx.firstPromptAttemptId, thread.id);
        if (!remotePreparation?.ownsNativeBinding) bindThreadToProject(thread.id, activeWorkspace.path);
        if (provisionalWorktree && activeProject) {
          const record = threadWorktreeRecord(thread.id, activeProject, provisionalWorktree);
          if (!remotePreparation) persistThreadWorktrees((current) => ({ ...current, [thread!.id]: record }));
          provisionalPersisted = true;
          setDraftThreadIsolated(false);
        }
        rememberThread(thread);
        currentContext().onThreadTitlePending?.(thread.id, text);
        if (designerDraft) setThemeDesignerForThread(thread.id, designerDraft.purpose);
        onThreadCreated(thread.id, { deferred: Boolean(deferredDelivery), subagentsEnabled: effectiveSettings.subagentsEnabled, subagentEngine: effectiveSettings.subagentEngine, nativeSubagentMax: effectiveSettings.nativeSubagentMax, subagentMax: ctx.threadSubagentMax, nativeSubagentOptions: effectiveSettings.nativeSubagentOptions, autoCompactTokens: effectiveSettings.autoCompactTokens });
        persistThreadModel(thread.id, effectiveSettings.model);
        persistThreadReasoning(thread.id, { reasoningEffort: effectiveSettings.reasoningEffort, ultra: effectiveSettings.ultra });
        useTaskStore.getState().ensureTask(thread.id, executionPath);
        createdLocalThread = thread;
        if (!workspaceChangedMidSend()) {
          setThreads((current) => upsertThread(current, thread!));
          if (!deferredDelivery && !threadSelectionChangedMidSend()) {
            activatedCreatedThreadId = thread.id;
            setActiveThread(thread);
            useTaskStore.getState().setActiveThread(thread.id);
          }
        }
      }
      startedThreadId = thread.id;
      timing.bind(thread.id);
      timing.mark("thread_ready");
      if (ctx.remoteDelivery) await ctx.remoteDelivery.bindThread(thread.id);
      rememberChildAgentPolicy(thread.id);
      // Stop landed while this brand-new thread was still being created. The
      // prompt was never delivered, so report it as undelivered and let the
      // composer hand the user their text back instead of silently eating it.
      if (!activeThread && draftCancelled()) {
        currentContext().onThreadTitleCancelled?.(thread.id);
        useTaskStore.getState().setTaskStatus(thread.id, "interrupted");
        setStartingDraftTurn(false);
        setTransientStatus("Stopped");
        return false;
      }
      const updatedThread = { ...thread, preview: (coordinationResume ? "" : text.slice(0, 140)) || thread.preview, updatedAt: Math.floor(Date.now() / 1000) };
      rememberThread(updatedThread);
      if (!workspaceChangedMidSend()) {
        setThreads((current) => upsertThread(current, updatedThread));
        if (!threadSelectionChangedMidSend()) setActiveThread(updatedThread);
      }
      useTaskStore.getState().ensureTask(thread.id, executionPath);
      if (provider === "cursor" && !cursorAttempt) cursorAttempt = beginCursorTurnStart(thread.id);
      if (!activeThread) {
        useTaskStore.getState().beginAgentRun(thread.id);
        guardedRunStartedAt = useTaskStore.getState().tasks[thread.id]?.agentRunStartedAt;
        startedAgentRunId = useTaskStore.getState().tasks[thread.id]?.agentRunId;
        const opened = openParentRun(thread, executionPath);
        if (opened) await opened;
      }
      if (!pendingStart) pendingStart = pendingTurnStartsRef.current.begin(thread.id);
      useTaskStore.getState().setTaskStatus(thread.id, "starting");
      if (!activeThread && !deferredDelivery) showPendingPrompt(thread.id);
      // The snapshot runs alongside hydration and the transcript save (app
      // data only) and is joined before anything is dispatched.
      if (!initializeNewThreadGit) startRunCheckpoint(thread.id, executionPath);
      assertCanStart();
      // Persist the owned thread/prior history before dispatch, not the new
      // optimistic prompt. A Stop or failed save must not leave undelivered
      // skill provenance in a durable (possibly paged) transcript.
      await ctx.ensureManagedLocalThreadHydrated?.(thread.id, assertCanStart);
      timing.mark("thread_hydrated");
      assertCanStart();
      await strategy.prepareTurn(thread, updatedThread);
      timing.mark("transcript_saved");
      assertCanStart();
      if (!initializeNewThreadGit) {
        await joinRunCheckpoint(thread.id, executionPath);
        assertCanStart();
      }
      if (initializeNewThreadGit) {
        await ctx.prepareNewThreadGit?.(thread.id, activeWorkspace, true);
        assertCanStart();
        await joinRunCheckpoint(thread.id, executionPath);
        assertCanStart();
      }
      await confirmSkillsCurrent();
      // Only the transient acknowledgement exists while preparation awaits.
      // Install provenance with the real row at the dispatch boundary.
      sentMessageId = submissionMessageId;
      receiptAttempt = beginTurnContextReceipt(thread.id, receiptGeneration);
      useTaskStore.getState().appendUserMessage(thread.id, {
        id: sentMessageId,
        role: "user",
        text,
        ...noticeProvenance,
        ...userSkillMetadata,
        attachments: messageImageAttachments(sentAttachments),
        ...turnModelMetadata(effectiveSettings),
      });
      const taskBeforeDispatch = useTaskStore.getState().tasks[thread.id];
      activeTurnBeforeDispatch = taskBeforeDispatch?.activeTurnId;
      completedTurnBeforeDispatch = taskBeforeDispatch?.lastCompletedTurnId;
      const nativeStart: { startRequestId: string; runStartedAt?: number; turnId?: string } = {
        startRequestId: provider === "cursor" ? cursorAttempt?.owner.startRequestId ?? localStartRequestId : localStartRequestId,
        runStartedAt: guardedRunStartedAt,
      };
      localStartRequests.set(thread.id, nativeStart);
      assertCanStart();
      if (ctx.remoteDelivery) await ctx.remoteDelivery.beforeDispatch({ threadId: thread.id, messageId: sentMessageId,
        provider, startRequestId: nativeStart.startRequestId, permission: effectiveSettings.permission });
      assertCanStart();
      assertSkillsStillCurrent();
      assertTurnDispatchAvailable(thread.id);
      admitBudgetTurn(thread.id, provider, budgetAdmission, budgetParent);
      explicitDispatched = true;
      timing.mark("frontend_prepared");
      const result = await strategy.startTurn(thread);
      // Bound before `native_returned`: a short turn's terminal events can
      // arrive before the start's response.
      if (typeof result?.turnId === "string" && !result.superseded) timing.turn(result.turnId);
      timing.mark("native_returned");
      if (typeof result?.turnId !== "string" || !result.turnId.trim()) {
        throw new Error("MYTHRA_DELIVERY_UNCERTAIN: The provider accepted the start without returning its turn identifier.");
      }
      if (localStartRequests.get(thread.id) === nativeStart) nativeStart.turnId = result.turnId;
      providerAccepted = true;
      publishRetainedCheckpoint();
      if (ctx.remoteDelivery) {
        await ctx.remoteDelivery.accepted({ threadId: thread.id, turnId: result.turnId, messageId: sentMessageId });
        await remotePreparation?.bind(thread.id);
      }
      trackNativeStartOwner(ctx, thread.id);
      reportSkippedInstructionFiles(thread.id, skippedInstructionFiles, result.turnId);
      if (!activeThread) currentContext().onThreadTitleRequested?.(thread.id, text);
      recordAuthoredPrompt(thread.id, sentMessageId);
      // Provider events can race ahead of the start RPC response. If a very
      // short turn already delivered its result, reinstalling it here would
      // resurrect the completed thread as permanently running.
      const completedBeforeStartReturned = useTaskStore.getState().tasks[thread.id]?.lastCompletedTurnId === result.turnId;
      const ownsIdentity = explicitAttemptCurrent()
        && useTaskStore.getState().tasks[thread.id]?.agentRunStartedAt === guardedRunStartedAt
        && !result.superseded && (!cursorAttempt || isCurrentCursorTurnStart(thread.id, cursorAttempt));
      if (ownsIdentity && contextReceipt) receiptAttempt.confirm({
        ...contextReceipt,
        model: effectiveSettings.model || (provider === "claude" ? DEFAULT_CLAUDE_MODEL : DEFAULT_CURSOR_MODEL),
      });
      const ownsStart = ownsIdentity && !result.stopped;
      if (ownsStart && !completedBeforeStartReturned) {
        useTaskStore.getState().setActiveTurn(thread.id, result.turnId);
        useTaskStore.getState().setTaskStatus(thread.id, "running");
      }
      setStartingDraftTurn(false);
      setAttachments((current) => withoutSentAttachments(current, sentAttachments));
      if (ownsIdentity) strategy.afterStart?.(thread.id);
      if (pendingTurnStartsRef.current.finish(thread.id, pendingStart) && ownsStart && !completedBeforeStartReturned) {
        markProviderStopIntent(thread.id, result.turnId);
        try {
          await strategy.hardStop(thread.id, result.turnId);
        } catch (reason) {
          clearProviderStopIntent(thread.id, result.turnId);
          throw reason;
        }
        if (!cursorAttempt || isCurrentCursorTurnStart(thread.id, cursorAttempt)) {
          if (sealStoppedTurn(thread.id, result.turnId)) setTransientStatus("Stopped");
          strategy.afterStart?.(thread.id);
        }
        clearProviderStopIntent(thread.id, result.turnId);
      }
      return true;
    };

    try {
      // A follow-up already knows its thread and folder: snapshot it now,
      // alongside skills, instructions, bridge and transcript preparation.
      // Not while a shared-folder confirmation is pending, which can wait on
      // the user while another thread edits the folder.
      if (!ctx.remoteDelivery && activeThread && !initializeNewThreadGit && !needsSharedFolderConfirmation) {
        startRunCheckpoint(activeThread.id, executionPathFor(activeThread.id, activeWorkspace.path));
      }
      if (!ctx.remoteDelivery && !ctx.localOwnerHandle && ctx.trackNativeOwners && effectiveSettings.subagentsEnabled && effectiveSettings.subagentEngine !== "native") {
        const localOwnerRunId = crypto.randomUUID();
        const localOwnerHandle = await openLocalEngineOwner(activeWorkspace.id, localOwnerRunId, "start", activeThread?.id);
        if (localOwnerHandle) ctx = { ...ctx, localOwnerHandle, localOwnerRunId };
      }
      if (ctx.remoteDelivery) {
        await ctx.remoteDelivery.beforeCreate();
        // Ownership must precede ANY native thread/start/resume preparation.
        if (!ctx.remoteDelivery.ownerHandle && ctx.remoteDelivery.openOwner) await ctx.remoteDelivery.openOwner("start", ctx.remoteDelivery.attemptId, activeThread?.id);
        // Existing threads already have a native-attested binding. Expose the
        // start owner before skills/checkpoints/RPC preparation can await.
        if (activeProject) {
          remotePreparation = remotePromptPreparation(ctx.remoteDelivery, activeWorkspace.id, activeThread?.id);
          remotePreparation.hold();
        }
        if (activeThread) trackNativeStartOwner(ctx, activeThread.id, true);
        finishRemoteStartAdmission?.();
      }
      if (sharedDraftStart) {
        // Reserve synchronously before any preparation await. The draft flag
        // alone is invisible to other background deliveries until a thread id
        // exists; the reservation bridges that identity gap.
        pendingSharedDraftStarts.set(sharedDraftStart, sendWorkspacePath);
        if (!deferredDelivery) ordinarySharedDraftStarts.set(sharedDraftStart, ctx.firstPromptAttemptId);
      }
      if (needsSharedFolderConfirmation) {
        // Claim this start before the modal yields. A second send must queue
        // behind this owner, and Stop must apply to this exact preparation.
        const confirmed = await ports.confirmSharedFolder(
          "Another thread is already working in this shared project folder.\n\nBoth models can edit the same files at the same time. Continue anyway, or cancel and start this as an isolated worktree instead?",
        );
        assertCanStart();
        if (!confirmed) throw new CancelledTurnStart("Cancelled the shared-folder turn start");
      }
      if (spendingEnabled()) {
        budgetAdmission = await prepareBudget(effectiveSettings.provider, effectiveSettings.model, activeThread?.id, budgetParent);
        assertCanStart();
      }
      // Attachment copies and skill scans are independent reads: run them
      // together, then honor Stop and report failures in the original order.
      const attachmentsReady = ctx.prepareAttachments?.();
      // Skill scans can wait on disk or startup preparation. They are part of
      // starting a turn, so expose Stop before awaiting them and honor it
      // before creating any workspace, bridge, or provider process.
      const skillsReady = ctx.resolveSkillPrompts
        ? ctx.resolveSkillPrompts(text, "", ctx.resolveSkillMentions === false ? "" : ctx.skillInvocationText)
        : ctx.resolveSkillPrompt(text, ctx.skillInvocationText);
      // Whichever is not awaited first must not surface as an unhandled rejection.
      attachmentsReady?.catch(() => undefined);
      Promise.resolve(skillsReady).catch(() => undefined);
      if (attachmentsReady) {
        const prepared = await attachmentsReady;
        assertCanStart();
        if (!prepared) throw new CancelledTurnStart("The thread's execution folder changed while attachments were prepared");
        sentAttachments = prepared;
      }
      timing.mark("attachments_ready");
      let skills = await skillsReady;
      // Resolution may have finished while attachments were still copying.
      // If the skills library changed since, that result may describe skills
      // the runtime no longer holds: resolve again now, as the sequential
      // order did.
      if (typeof skills !== "string" && skills.isCurrent?.() === false && ctx.resolveSkillPrompts) {
        skills = await ctx.resolveSkillPrompts(text, "", ctx.resolveSkillMentions === false ? "" : ctx.skillInvocationText);
        assertCanStart();
      }
      if (typeof skills !== "string") {
        resolvedSkills = { result: skills, mentionSource: ctx.resolveSkillMentions === false ? "" : ctx.skillInvocationText };
        providerText = skills.prompt;
        resolvedSystemPrompt = skills.systemPrompt;
        userSkillMetadata = { skillReferences: ctx.resolveSkillMentions === false ? [] : skills.skillReferences, skillsFolder: skills.skillsFolder, skillDependencies: skills.skillDependencies };
      } else {
        providerText = skills;
        userSkillMetadata = ctx.resolveSkillMentions === false ? { skillReferences: [] } : ctx.getSkillReferences?.(text, ctx.skillInvocationText) ?? {};
      }
      const instructionsWithSkills = resolvedSystemPrompt;
      timing.mark("skills_resolved");
      assertCanStart();
      let executionPath = activeWorkspace.path;
      // Native gitInit currently has manual initialize+commit semantics. Do not
      // substitute it for local automatic init (which never stages/commits).
      if (!activeThread && draftThreadIsolated && activeProject) {
        if (sourceTree) {
          const from = threadWorktreesRef.current[sourceTree.threadId];
          const state = useTaskStore.getState();
          const sourceTask = state.tasks[sourceTree.threadId];
          if (!from || from.threadId !== handoff?.sourceThreadId || from.projectId !== activeProject.id
            || from.projectPath !== activeProject.path || from.path !== sourceTree.path || from.branch !== sourceTree.branch
            || from.baseCommit !== sourceTree.baseCommit || from.status === "missing" || from.status === "removed"
            || ctx.isThreadUnavailable?.(from.threadId)) {
            throw new Error("The original worktree changed or is unavailable. Prepare a fresh handoff from the original thread.");
          }
          if (worktreeBusy || sourceTask?.status === "running" || sourceTask?.status === "starting"
            || state.workflowOwners[from.threadId] || isPullRequestMutationRunning(from.path) || ctx.isThreadArchiving?.(from.threadId)) {
            throw new Error("The original worktree is busy. Wait for its current operation to finish before sending.");
          }
        }
        provisionalWorktree = remotePreparation
          ? await remotePreparation.isolatedCreate(text, sourceTree)
          : await createThreadWorktree(activeProject.path, text, sourceTree);
        executionPath = provisionalWorktree.path;
      } else if (activeThread) {
        executionPath = executionPathFor(activeThread.id, activeWorkspace.path);
      }
      preparedExecutionPath = executionPath;
      assertCanStart();
      // Global and project instruction files, read fresh at the folder this
      // turn runs in. They take the place of the retired app prompt layer.
      resolvedSystemPrompt = await appendInstructionFileContext(
        resolvedSystemPrompt, activeProject ? executionPath : null, effectiveSettings.provider, assertCanStart,
        (warning) => skippedInstructionFiles.push(warning), activeWorkspace.path,
      );
      const instructionsWithFiles = resolvedSystemPrompt;
      timing.mark("instructions_loaded");
      // Learned documents never enter authored skill resolution or saved
      // settings/child baselines. Read the captured target's current documents
      // once for this new turn; steering keeps its running policy frozen.
      assertCanStart();
      const keepsSnapshots = providerKeepsInstructionSnapshots(effectiveSettings.provider);
      const instructionsWithKnowledge = appendProjectKnowledge(instructionsWithFiles, activeProject?.id, activeProject?.path, keepsSnapshots);
      resolvedSystemPrompt = await appendCurrentLearnedPreferences(instructionsWithKnowledge, activeProject?.id ?? null, keepsSnapshots);
      timing.mark("learned_preferences_loaded");
      assertCanStart();
      contextReceipt = receiptGeneration !== null && receiptGeneration === turnContextRecordingGeneration() ? createTurnContextReceipt({
        provider: effectiveSettings.provider,
        model: effectiveSettings.model,
        effort: effectiveSettings.ultra ? "ultra" : effectiveSettings.reasoningEffort,
        permission: effectiveSettings.permission,
        stages: [
          { label: "Skills", text: instructionsWithSkills },
          { label: "Instruction files", text: instructionsWithFiles },
          { label: "Project knowledge", text: instructionsWithKnowledge },
          { label: "Memory", text: resolvedSystemPrompt },
        ],
        userSkillPrompt: providerText,
        skills: userSkillMetadata.skillReferences?.map((reference) => reference.name),
        attachments: sentAttachments.length,
      }) : null;
      if (isPullRequestMutationRunning(executionPath)) {
        throw new Error("Wait for the pull request operation to finish before starting another model turn.");
      }
      const isolationGitDir = provisionalWorktree?.gitDir ?? currentIsolation?.gitDir;
      const additionalWorkspaceRoots = isolationGitDir ? [isolationGitDir] : [];
      // Provision only for real project threads, never a normal chat's backing
      // directory. Existing installations are shared across project worktrees.
      if (!ctx.remoteDelivery && !activeThread && activeProject) {
        setStatus("Checking language tools…");
        await ports.host.invoke("language_tools_prepare_project", { cwd: executionPath, permission: effectiveSettings.permission }).catch(() => undefined);
        timing.mark("language_tools_checked");
        assertCanStart();
      }
      if (activeThread && effectiveSettings.provider !== "claude" && effectiveSettings.provider !== "cursor") {
        await waitForThreadPreparation(activeThread.id);
        assertCanStart();
      }
      childBridge = await ensureChildAgentBridge({
        provider: effectiveSettings.provider,
        projectPath: activeProject ? executionPath : undefined,
        threadId: activeThread?.id,
        policies: childAgentPolicies,
        links: childAgentLinks,
        isChildThread: Boolean(activeThread && childThread),
        settings: effectiveSettings,
        permission: effectiveSettings.permission,
        reasoningEffort: effectiveSettings.ultra ? "ultra" : effectiveSettings.reasoningEffort,
        serviceTier: effectiveSettings.serviceTier,
        readiness: childAgentReadiness,
        settingsProposalsEnabled: Boolean(activeProject) && effectiveSettings.subagentEngine !== "native",
        // Custom-theme tools for every root conversation, including plain
        // chats, unless switched off. Stable per thread (a flip would rotate
        // the bridge). Native workers inherit the root MCP registration, so
        // give it theme tools only when native delegation is off.
        themeToolsEnabled: effectiveSettings.customThemeTools !== false
          && !ctx.scheduledDelivery
          && !ctx.remoteDelivery
          && !nativeDelegation
          && !(activeThread && childThread)
          && !(activeThread && useTaskStore.getState().workflowOwners[activeThread.id]),
        // Project control tools: interactive local root project turns only.
        // Must match the attach in App.tsx, or navigation rotates the bridge.
        appToolsEnabled: effectiveSettings.projectControlTools !== false
          && !ctx.scheduledDelivery
          && !ctx.remoteDelivery
          && !(activeThread && childThread)
          && !(activeThread && useTaskStore.getState().workflowOwners[activeThread.id]),
        // Thread selection may attach a bridge, but only sending a prompt is
        // allowed to consume a staged thread-local crew edit.
        promoteStagedEdits: true,
        // An automatic parent continuation keeps the crew its run was
        // authorized with; the next prompt the user sends moves it on.
        recaptureCrew: !coordinationResume?.execution,
      });
      timing.mark("bridge_ready");
      assertCanStart();
      // A managed crew retains its captured budget. Native delegation uses
      // the conversation's separate budget, even after switching away from a
      // previously captured Mythra crew.
      const capturedPolicy = childAgentPolicyForThread(childAgentPolicies, activeThread?.id);
      const runtimeSubagentMax = effectiveSettings.subagentEngine === "native"
        ? sanitizeNativeSubagentMax(effectiveSettings.nativeSubagentMax)
        : childBridge?.policy.maxConcurrent
          ?? capturedPolicy?.maxConcurrent
          ?? effectiveSettings.subagentMax;
      const runtimeSettings = { ...effectiveSettings, systemPrompt: resolvedSystemPrompt, subagentMax: runtimeSubagentMax };
      const collaborationV2 = !nativeDelegation && childBridge?.policy.collaborationV2 === true
        && Boolean(childBridge?.launch.toolNames.includes("send_agent_message")
        && childBridge?.launch.toolNames.includes("accept_agent"));
      // The Run button is a project feature: the model is told about it (and
      // its current command) only when this thread's bridge can change it.
      const runButton = {
        toolAvailable: Boolean(childBridge?.launch.toolNames.includes(RUN_COMMAND_TOOL)),
        commitMessageToolAvailable: Boolean(childBridge?.launch.toolNames.includes("set_commit_message")),
        appTools: appToolsPromptState(childBridge?.launch.toolNames),
        run: activeProject?.overrides?.run ?? null,
      };
      const checkButton = {
        toolAvailable: Boolean(childBridge?.launch.toolNames.includes(CHECK_COMMAND_TOOL)),
        check: activeProject?.overrides?.check ?? null,
      };
      // Theme guidance follows the tools this turn's bridge really carries.
      // "Design a theme with AI" threads (or the draft that button opened)
      // carry the designer brief every turn; Settings records the purpose.
      const themeDesigner = !childThread && !ctx.scheduledDelivery && !ctx.remoteDelivery && Boolean(
        activeThread ? themeDesignerPurpose(activeThread.id) : designerDraft,
      );
      const themePrompt = {
        toolsAvailable: Boolean(childBridge?.launch.toolNames.includes("create_custom_theme")),
        designer: themeDesigner,
      };
      const codexVersion = ctx.runtimeStatus?.runningVersion ?? ctx.runtimeStatus?.version ?? null;
      // Workflows own their thread and never come through this path as a
      // parent run; a workflow-owned thread keeps its older semantics.
      parentRunReady = !childThread && !nativeDelegation
        && Boolean(childBridge?.launch.toolNames.includes("spawn_mythra_agent"))
        && !parentRunRetiredDuringStart()
        && !(activeThread && useTaskStore.getState().workflowOwners[activeThread.id]);
      if (activeThread) {
        // A typed message kept this paused run on the promise that its turn
        // would recapture it. Without a crew there is nothing to recapture, so
        // automatic work stays off and the user keeps the pause they saw.
        const keptRun = !coordinationResume && parentRunBefore?.phase === "paused" ? parentRunBefore : undefined;
        if (keptRun && !(parentRunReady && childBridge?.policy)) {
          useTaskStore.getState().updateParentRun(activeThread.id, (run) => run?.id === keptRun.id && run.ownerRunId === startedAgentRunId ? keptRun : run);
        } else { const opened = openParentRun(activeThread, executionPath); if (opened) await opened; }
      }
      timing.mark("parent_run_ready");
      if (remotePreparation) {
        ownedCheckpointId = await remotePreparation.checkpointBefore(activeThread?.id, checkpointPrompt);
        assertCanStart();
      }
      if (effectiveSettings.provider === "claude") {
        if (skillsFolder && !skillRuntimeRootRef.current) await refreshLocalSkills();
        timing.mark("skills_refreshed");
        assertCanStart();
        return await runLocalTurn("claude", executionPath, {
          prepareTurn: (thread, updatedThread) => saveClaudeTranscript({ thread: updatedThread, messages: useTaskStore.getState().tasks[thread.id]?.messages ?? [], activities: useTaskStore.getState().tasks[thread.id]?.activities ?? [] }),
          startTurn: async (thread) => {
            // Appending the optimistic user message cannot flip assistant
            // presence, so resume detection is unaffected by running after it.
            const canResumeClaude = Boolean(activeThread && useTaskStore.getState().tasks[thread.id]?.messages.some((message) => message.role === "assistant"));
            const result = await startClaudeTurn({ ...(ctx.remoteDelivery ? { remoteDelivery: ctx.remoteDelivery.metadata() } : ctx.localOwnerHandle ? { localOwnerHandle: ctx.localOwnerHandle } : {}), threadId: thread.id, startRequestId: localStartRequestId, shownAccountEmail: claudeStatus?.billing === "apiKey" ? undefined : claudeStatus?.email ?? undefined, cwd: executionPath, prompt: providerText, model: effectiveSettings.model || DEFAULT_CLAUDE_MODEL, effort: effectiveSettings.ultra ? "ultra" : effectiveSettings.reasoningEffort, permission: effectiveSettings.permission, systemPrompt: withMythraCodeCompletionInstructions(resolvedSystemPrompt, Boolean(childBridge?.launch.toolNames.includes("spawn_mythra_agent")), Boolean(childBridge?.launch.toolNames.includes("propose_agent_settings")), runButton, checkButton, nativeDelegation, collaborationV2, parentRunReady, themePrompt), resume: canResumeClaude, attachments: sentAttachments.map((attachment) => ({ path: attachment.path, kind: attachment.kind === "image" ? "image" : "file" })), subagentMax: runtimeSubagentMax, nativeSubagents: nativeDelegation, nativeSubagentMax: sanitizeNativeSubagentMax(effectiveSettings.nativeSubagentMax), autoCompactTokens: effectiveSettings.autoCompactTokens, ...(nativeDelegation ? { nativeSubagentModel: effectiveSettings.nativeSubagentOptions?.claude?.model?.trim() || undefined, nativeAutoCompactTokens: effectiveSettings.nativeSubagentOptions?.claude?.autoCompactTokens } : {}), customAgents, skillsPluginPath: skillRuntimeRootRef.current || undefined, childAgentBridgeConfig: childBridge?.launch.configPath, ttftAttempt: timing.attempt });
            if (typeof result?.turnId !== "string" || !result.turnId.trim()) {
              throw new Error("MYTHRA_DELIVERY_UNCERTAIN: Claude accepted the start without returning its turn identifier.");
            }
            return { turnId: result.turnId };
          },
          afterStart: (threadId) => scheduleClaudeThreadSave(threadId),
          hardStop: (threadId, turnId) => killClaudeTurn(threadId, { turnId, startRequestId: localStartRequestId }),
        });
      }

      if (effectiveSettings.provider === "cursor") {
        const priorThreadId = activeThread?.id;
        if (priorThreadId && !cursorSessionIdsRef.current[priorThreadId]) {
          const native = await ports.host.invoke<{ cursorSessionId?: string } | null>("cursor_turn_state", { threadId: priorThreadId });
          assertCanStart();
          if (native?.cursorSessionId?.trim()) cursorSessionIdsRef.current[priorThreadId] = native.cursorSessionId;
          else {
            const saved = await loadCursorTranscript(priorThreadId);
            assertCanStart();
            if (saved && (saved.thread.id !== priorThreadId || saved.thread.modelProvider !== "cursor"
              || !saved.thread.cwd?.trim() || normalizedProjectPath(saved.thread.cwd) !== normalizedProjectPath(executionPath))) {
              throw new Error("The saved Cursor conversation no longer matches this thread's execution folder.");
            }
            if (saved?.cursorSessionId?.trim()) {
              cursorSessionIdsRef.current[priorThreadId] = saved.cursorSessionId;
              const resident = useTaskStore.getState().tasks[priorThreadId];
              useTaskStore.getState().hydrateTask(priorThreadId, saved.messages, saved.activities, executionPath, resident?.history, undefined, { source: "local", ...(ctx.remoteDelivery ? { preserveUnread: true } : {}) });
            } else if (saved?.messages.some((message) => message.role === "assistant")
              || useTaskStore.getState().tasks[priorThreadId]?.messages.some((message) => message.role === "assistant")) {
              throw new Error("This Cursor conversation's resume identity is unavailable. Its saved history was retained; a replacement conversation was not started.");
            }
          }
        }
        return await runLocalTurn("cursor", executionPath, {
          prepareTurn: (thread, updatedThread) => saveCursorTranscript({ thread: updatedThread, cursorSessionId: cursorSessionIdsRef.current[thread.id] ?? "", messages: useTaskStore.getState().tasks[thread.id]?.messages ?? [], activities: useTaskStore.getState().tasks[thread.id]?.activities ?? [] }),
          startTurn: async (thread) => {
            const priorSessionId = cursorSessionIdsRef.current[thread.id];
            const result = await startCursorTurn({
              ...(ctx.remoteDelivery ? { remoteDelivery: ctx.remoteDelivery.metadata() } : ctx.localOwnerHandle ? { localOwnerHandle: ctx.localOwnerHandle } : {}),
              threadId: thread.id,
              startRequestId: cursorAttempt?.owner.startRequestId,
              cwd: executionPath,
              prompt: providerText,
              model: effectiveSettings.model || DEFAULT_CURSOR_MODEL,
              effort: effectiveSettings.ultra ? "ultra" : effectiveSettings.reasoningEffort,
              permission: effectiveSettings.permission,
              systemPrompt: withMythraCodeCompletionInstructions(resolvedSystemPrompt, Boolean(childBridge?.launch.toolNames.includes("spawn_mythra_agent")), Boolean(childBridge?.launch.toolNames.includes("propose_agent_settings")), runButton, checkButton, nativeDelegation, collaborationV2, parentRunReady, themePrompt),
              resumeSessionId: priorSessionId || undefined,
              attachments: sentAttachments.map((attachment) => ({ path: attachment.path, kind: attachment.kind === "image" ? "image" : "file" })),
              childAgentBridge: childBridge
                ? { name: childBridge.launch.name, command: childBridge.launch.command, args: childBridge.launch.args }
                : undefined,
            });
            if (typeof result?.turnId !== "string" || !result.turnId.trim()) {
              throw new Error("MYTHRA_DELIVERY_UNCERTAIN: Cursor accepted the start without returning its turn identifier.");
            }
            if (!result.superseded && (!cursorAttempt || isCurrentCursorTurnStart(thread.id, cursorAttempt))) cursorSessionIdsRef.current[thread.id] = result.cursorSessionId;
            return { turnId: result.turnId, superseded: result.superseded, stopped: result.stopped };
          },
          afterStart: (threadId) => scheduleCursorThreadSave(threadId),
          hardStop: (threadId, turnId) => killCursorTurn(threadId, { turnId, startRequestId: cursorAttempt?.owner.startRequestId }),
        });
      }

      await ensureSkillRoots();
      timing.mark("skill_roots_ready");
      assertCanStart();
      const input = buildTurnInput(providerText, sentAttachments);
      // The Codex app server keeps one thread alive across turns and only reads
      // this config when a thread is started or resumed, so the capabilities it
      // is holding have to be compared against the ones this turn wants — and
      // against the app-server identity that was told about them, because a
      // runtime that has since restarted holds nothing at all.
      const currentRuntime = activeThread
        ? await runtimeThreadState(activeThread.id)
        : { instance: await runtimeInstanceId(), loaded: false };
      timing.mark("runtime_state_read");
      assertCanStart();
      let runtimeInstance = currentRuntime.instance;
      const capabilities = subagentCapabilitySignature({
        subagentsEnabled: nativeDelegation || Boolean(childBridge?.launch.toolNames.includes("spawn_mythra_agent")),
        subagentEngine: effectiveSettings.subagentEngine,
        nativeSubagentMax: effectiveSettings.nativeSubagentMax,
        nativeSubagentOptions: effectiveSettings.nativeSubagentOptions,
        autoCompactTokens: effectiveSettings.autoCompactTokens,
        subagentMax: runtimeSubagentMax,
        // The same policy receives a new token/config path whenever its bridge
        // is rebuilt. App-server must be refreshed so it starts that process,
        // rather than retaining an MCP process holding the revoked old token.
        bridgeInstanceId: childBridge?.launch.configPath,
      }, { provider: runtimeSettings.provider, lmStudioBaseUrl: runtimeSettings.lmStudioBaseUrl, modelContextWindow });
      let threadId = activeThread?.id;
      let parentRunThread: Thread | null = activeThread;
      let runtimeTurnModel: unknown;
      startedThreadId = threadId;
      if (!threadId) {
        const startParams = threadStartParams(runtimeSettings, executionPath, { serviceName: activeWorkspace.isChat ? "Mythra Code Chat" : "Mythra Code", customAgents, modelContextWindow, interactive: true, perTurnSystemPrompt: true, additionalWorkspaceRoots, childAgentBridge: childBridge?.launch, projectRunCommand: runButton.run, projectCheckCommand: checkButton.check, codexVersion, themeDesigner });
        const result = await rpc<{ thread: Thread; model?: unknown; runtimeInstance: string }>("thread/start", ctx.remoteDelivery ? { ...startParams, remoteDelivery: ctx.remoteDelivery.metadata() } : ctx.localOwnerHandle ? { ...startParams, localOwnerHandle: ctx.localOwnerHandle } : startParams);
        if (localDeferred) {
          const issue = localWorkspaceIssue(ctx);
          if (issue) throw new Error(issue);
        }
        runtimeInstance = result.runtimeInstance;
        timing.mark("thread_started");
        const startedThread = optimisticStartedThread(result.thread, text);
        assertTurnDispatchAvailable(startedThread.id);
        parentRunThread = startedThread;
        runtimeTurnModel = result.model;
        threadId = startedThread.id;
        startedThreadId = threadId;
        bindPendingFirstPrompt(ctx.firstPromptAttemptId, threadId);
        if (remotePreparation?.ownsNativeBinding) await remotePreparation.bind(startedThread.id);
        else bindThreadToProject(startedThread.id, activeWorkspace.path);
        if (provisionalWorktree && activeProject) {
          const record = threadWorktreeRecord(startedThread.id, activeProject, provisionalWorktree);
          if (!remotePreparation) persistThreadWorktrees((current) => ({ ...current, [startedThread.id]: record }));
          provisionalPersisted = true;
          setDraftThreadIsolated(false);
        }
        rememberThread(startedThread);
        currentContext().onThreadTitlePending?.(startedThread.id, text);
        if (designerDraft) setThemeDesignerForThread(startedThread.id, designerDraft.purpose);
        onThreadCreated(startedThread.id, { deferred: Boolean(deferredDelivery), subagentsEnabled: effectiveSettings.subagentsEnabled, subagentEngine: effectiveSettings.subagentEngine, nativeSubagentMax: effectiveSettings.nativeSubagentMax, subagentMax: ctx.threadSubagentMax, nativeSubagentOptions: effectiveSettings.nativeSubagentOptions, autoCompactTokens: effectiveSettings.autoCompactTokens });
        persistThreadModel(startedThread.id, effectiveSettings.model.trim() || (typeof runtimeTurnModel === "string" ? runtimeTurnModel.trim() : ""));
        persistThreadReasoning(startedThread.id, { reasoningEffort: effectiveSettings.reasoningEffort, ultra: effectiveSettings.ultra });
        recordSubagentCapabilities(startedThread.id, runtimeInstance, capabilities);
        useTaskStore.getState().ensureTask(startedThread.id, executionPath);
        createdLocalThread = startedThread;
        if (!workspaceChangedMidSend()) {
          setThreads((current) => upsertThread(current, startedThread));
          if (!deferredDelivery && !threadSelectionChangedMidSend()) {
            activatedCreatedThreadId = startedThread.id;
            setActiveThread(startedThread);
            useTaskStore.getState().setActiveThread(startedThread.id);
          }
        }
      } else {
        // Startup-only config overrides are intentionally ignored by Codex
        // when thread/resume rejoins a thread already loaded in app-server.
        // Refresh the managed runtime between turns before resuming whenever
        // that runtime is holding this thread with different capabilities.
        // This keeps the same durable thread/history while making the visible
        // switch real; a runtime that restarted since then has nothing loaded
        // and takes the new config from the resume alone.
        const plan = planSubagentCapabilities(threadId, runtimeInstance, capabilities, currentRuntime.loaded);
        if (plan.restartRuntime) runtimeInstance = await currentContext().restartRuntimeForCapabilities(threadId, true);
        assertCanStart();
        if (isRoutedProvider(effectiveSettings.provider) || plan.resume) {
          const resume = threadResumeParams(runtimeSettings, threadId, executionPath, { customAgents, modelContextWindow, excludeTurns: true, perTurnSystemPrompt: true, additionalWorkspaceRoots, childAgentBridge: childBridge?.launch, refreshRuntimeConfig: true, projectRunCommand: runButton.run, projectCheckCommand: checkButton.check, codexVersion, themeDesigner });
          const resumeParams = isRoutedProvider(effectiveSettings.provider) ? { ...resume, model: effectiveSettings.model } : resume;
          const resumed = await rpc<{ model?: unknown; runtimeInstance: string }>("thread/resume", ctx.remoteDelivery ? { ...resumeParams, remoteDelivery: ctx.remoteDelivery.metadata() } : ctx.localOwnerHandle ? { ...resumeParams, localOwnerHandle: ctx.localOwnerHandle } : resumeParams);
          timing.mark("thread_resumed");
          runtimeInstance = resumed.runtimeInstance;
          runtimeTurnModel = resumed?.model;
          recordSubagentCapabilities(threadId, runtimeInstance, capabilities);
        }
      }

      assertCanStart();
      // The roots set above went to whichever process served that request; a
      // crash or capability restart since then may have replaced it. Confirm
      // them on the process this turn is dispatched to, fenced to it exactly
      // like turn/start below, so neither can reach a process without them.
      await ensureSkillRoots(runtimeInstance);
      assertCanStart();

      if (activeThread?.id === threadId) {
        const updatedThread = { ...activeThread, updatedAt: Math.floor(Date.now() / 1000) };
        rememberThread(updatedThread);
        if (!workspaceChangedMidSend()) {
          setThreads((current) => upsertThread(current, updatedThread));
          if (!threadSelectionChangedMidSend()) setActiveThread(updatedThread);
        }
      }
      if (ctx.remoteDelivery) await ctx.remoteDelivery.bindThread(threadId);
      rememberChildAgentPolicy(threadId);
      // See runLocalTurn: a draft stopped before its turn started keeps its text.
      if (!activeThread && draftCancelled()) {
        currentContext().onThreadTitleCancelled?.(threadId);
        useTaskStore.getState().setTaskStatus(threadId, "interrupted");
        setStartingDraftTurn(false);
        setTransientStatus("Stopped");
        return false;
      }
      useTaskStore.getState().ensureTask(threadId, executionPath);
      if (!activeThread) {
        useTaskStore.getState().beginAgentRun(threadId);
        guardedRunStartedAt = useTaskStore.getState().tasks[threadId]?.agentRunStartedAt;
        startedAgentRunId = useTaskStore.getState().tasks[threadId]?.agentRunId;
        if (parentRunThread) { const opened = openParentRun(parentRunThread, executionPath); if (opened) await opened; }
      }
      timing.bind(threadId);
      if (!pendingStart) pendingStart = pendingTurnStartsRef.current.begin(threadId);
      useTaskStore.getState().setTaskStatus(threadId, "starting");
      if (!activeThread && !deferredDelivery) showPendingPrompt(threadId);
      if (!initializeNewThreadGit) await joinRunCheckpoint(threadId, executionPath);
      assertCanStart();
      if (initializeNewThreadGit) {
        await ctx.prepareNewThreadGit?.(threadId, activeWorkspace, true);
        assertCanStart();
        await joinRunCheckpoint(threadId, executionPath);
        assertCanStart();
      }
      // A re-resolution may follow a new runtime root: confirm the roots on
      // this turn's process again (a no-op when they are unchanged).
      if (await confirmSkillsCurrent()) {
        await ensureSkillRoots(runtimeInstance);
        assertCanStart();
      }
      // The real message and its skill provenance enter the task only once
      // every asynchronous preparation step has completed.
      sentMessageId = submissionMessageId;
      receiptAttempt = beginTurnContextReceipt(threadId, receiptGeneration);
      useTaskStore.getState().appendUserMessage(threadId, {
        id: sentMessageId,
        role: "user",
        text,
        ...noticeProvenance,
        ...userSkillMetadata,
        attachments: messageImageAttachments(sentAttachments),
        ...turnModelMetadata(effectiveSettings),
      });
      ctx.onCodexRuntimeOwned?.(threadId, runtimeInstance);
      const params = { ...turnStartParams(runtimeSettings, threadId, executionPath, input, additionalWorkspaceRoots, true, {
        systemPrompt: resolvedSystemPrompt,
        model: typeof runtimeTurnModel === "string" ? runtimeTurnModel : undefined,
        developerInstructions: mythraCodeDeveloperInstructions(
          Boolean(childBridge?.launch.toolNames.includes("spawn_mythra_agent")),
          Boolean(childBridge?.launch.toolNames.includes("propose_agent_settings")),
          runButton,
          checkButton,
          nativeDelegation,
          collaborationV2,
          parentRunReady,
          themePrompt,
        ),
      }), expectedRuntimeInstance: runtimeInstance, ...(ctx.remoteDelivery ? { remoteDelivery: ctx.remoteDelivery.metadata() } : ctx.localOwnerHandle ? { localOwnerHandle: ctx.localOwnerHandle } : {}) };
      const taskBeforeDispatch = useTaskStore.getState().tasks[threadId];
      activeTurnBeforeDispatch = taskBeforeDispatch?.activeTurnId;
      completedTurnBeforeDispatch = taskBeforeDispatch?.lastCompletedTurnId;
      assertCanStart();
      if (ctx.remoteDelivery) {
        localStartRequests.set(threadId, { startRequestId: localStartRequestId, runStartedAt: guardedRunStartedAt });
        await ctx.remoteDelivery.beforeDispatch({ threadId, messageId: sentMessageId, provider: effectiveSettings.provider,
          startRequestId: localStartRequestId, permission: effectiveSettings.permission });
        assertCanStart();
      }
      assertSkillsStillCurrent();
      assertTurnDispatchAvailable(threadId);
      admitBudgetTurn(threadId, effectiveSettings.provider, budgetAdmission, budgetParent);
      explicitDispatched = true;
      timing.mark("frontend_prepared");
      const result = await startCodexTurn<{ turn: Turn }>({ ...params, ttftAttempt: timing.attempt });
      // Bound before `native_returned`: `turn/started` and the thread's idle
      // report can both arrive before the start's response.
      if (typeof result?.turn?.id === "string") timing.turn(result.turn.id);
      timing.mark("native_returned");
      if (typeof result?.turn?.id !== "string" || !result.turn.id.trim()) {
        throw new Error("MYTHRA_DELIVERY_UNCERTAIN: The runtime accepted the start without returning its turn identifier.");
      }
      providerAccepted = true;
      publishRetainedCheckpoint();
      if (ctx.remoteDelivery) {
        await ctx.remoteDelivery.accepted({ threadId, turnId: result.turn.id, messageId: sentMessageId });
      }
      trackNativeStartOwner(ctx, threadId);
      reportSkippedInstructionFiles(threadId, skippedInstructionFiles, result.turn.id);
      // Retain the last confirmed receipt through rejected/cancelled starts.
      // An older response must not replace a newer turn's confirmed context.
      if (contextReceipt && explicitAttemptCurrent()
        && useTaskStore.getState().tasks[threadId]?.agentRunStartedAt === guardedRunStartedAt) {
        receiptAttempt.confirm({
          ...contextReceipt,
          model: typeof runtimeTurnModel === "string" ? runtimeTurnModel : contextReceipt.model,
        });
      }
      if (!activeThread) currentContext().onThreadTitleRequested?.(threadId, text);
      recordAuthoredPrompt(threadId, sentMessageId);
      const resultTurnId = result.turn?.id;
      const completedBeforeStartReturned = Boolean(
        resultTurnId
        && useTaskStore.getState().tasks[threadId]?.lastCompletedTurnId === resultTurnId,
      );
      if (explicitAttemptCurrent() && useTaskStore.getState().tasks[threadId]?.agentRunStartedAt === guardedRunStartedAt
        && resultTurnId && !completedBeforeStartReturned) {
        useTaskStore.getState().setActiveTurn(threadId, resultTurnId);
      }
      setStartingDraftTurn(false);
      setAttachments((current) => withoutSentAttachments(current, sentAttachments));
      if (pendingTurnStartsRef.current.finish(threadId, pendingStart) && !completedBeforeStartReturned) {
        // The user pressed stop while the turn was still starting.
        await rpc("turn/interrupt", { threadId, turnId: resultTurnId });
        if (sealStoppedTurn(threadId, resultTurnId)) setTransientStatus("Stopped");
      }
      return true;
    } catch (reason) {
      // A competing dispatch can also win at the final provider boundary.
      // Its live events never prove acceptance of this attempt.
      if (reason instanceof TurnDispatchConflict && !providerAccepted) explicitDispatched = false;
      if (!providerAccepted) timing.fail(reason, reason instanceof CancelledTurnStart);
      // A snapshot still in flight belongs to this failed start; settle it
      // so the cleanup below can discard it.
      if (runCheckpoint && ownedCheckpointId === undefined) ownedCheckpointId = await runCheckpoint.result.catch(() => undefined);
      if (ctx.remoteDelivery) {
        if (!providerAccepted && !explicitDispatched) {
          // A budget or dispatch guard can refuse a start after its remote
          // receipt has been saved. No provider call followed that receipt.
          ctx.remoteDelivery.refusedBeforeProvider?.();
          try { await remotePreparation?.discard(); }
          catch { if (startedThreadId ?? startingThreadId) noteCheckpointSkipped((startedThreadId ?? startingThreadId)!); }
        }
        await ctx.remoteDelivery.failure(reason);
      }
      const cancelled = reason instanceof CancelledTurnStart || reason instanceof HostReadError && reason.code === "cancelled";
      setStartingDraftTurn(false);
      // Use the locally captured thread ids: for a brand-new thread the
      // activeThread closure is still null here (which used to leave the
      // thread stuck in "starting" forever), and a failure before the send
      // resolved its thread must still clear the "starting" mark applied at
      // the top of this function.
      const failedThreadId = startedThreadId ?? startingThreadId;
      const ownsAttemptNow = () => explicitAttemptCurrent()
        && (!failedThreadId || guardedRunStartedAt === undefined
          || useTaskStore.getState().tasks[failedThreadId]?.agentRunStartedAt === guardedRunStartedAt)
        && (!failedThreadId || !startedAgentRunId || useTaskStore.getState().tasks[failedThreadId]?.agentRunId === startedAgentRunId)
        && (!cursorAttempt || !failedThreadId || isCurrentCursorTurnStart(failedThreadId, cursorAttempt));
      const ownsAttempt = ownsAttemptNow();
      const failedTask = failedThreadId ? useTaskStore.getState().tasks[failedThreadId] : undefined;
      const runtimeObserved = ownsAttempt && Boolean(
        failedTask?.activeTurnId && failedTask.activeTurnId !== activeTurnBeforeDispatch
        || failedTask?.lastCompletedTurnId && failedTask.lastCompletedTurnId !== completedTurnBeforeDispatch,
      );
      if (!providerAccepted && explicitDispatched && (deliveryIsUncertain(reason) || runtimeObserved || ctx.remoteDelivery?.result().state === "uncertain") && failedThreadId) {
        if (!activeThread) currentContext().onThreadTitleCancelled?.(failedThreadId);
        const stopRequested = pendingStart ? pendingTurnStartsRef.current.finish(failedThreadId, pendingStart) : false;
        setAttachments((current) => withoutSentAttachments(current, sentAttachments));
        if (ownsAttempt) {
          if (coordinationResume && !runtimeObserved) {
            useTaskStore.getState().updateParentRun(failedThreadId, (run) => run?.dispatchId === coordinationResume.dispatchId && run.phase === "continuing"
              ? pausedParentRun(run, "start_uncertain") : run);
          }
          useTaskStore.getState().upsertActivity(failedThreadId, {
            id: `start-uncertain-${explicitAttemptId ?? sentMessageId ?? failedThreadId}`,
            kind: "warning", title: "Provider start could not be confirmed",
            detail: "The provider may have received this prompt. Its conversation and checkpoint remain owned; this prompt was not automatically resent. Inspect or stop this work before retrying it.",
          });
          if (effectiveSettings.provider === "claude") scheduleClaudeThreadSave(failedThreadId);
          else if (effectiveSettings.provider === "cursor") scheduleCursorThreadSave(failedThreadId);
        }
        if (ownsAttempt) setError(stopRequested
          ? "The provider start and Stop cutoff could not be confirmed. The prompt and checkpoint were retained; inspect or stop this work before retrying it."
          : "The provider start could not be confirmed. The prompt and checkpoint were retained; inspect or stop this work before retrying it.");
        return true;
      }
      // A failed interruption or post-start callback is not a failed send.
      // Keep the accepted prompt/checkpoint and live turn; restoring its draft
      // would invite a duplicate send while the provider is still working.
      if (providerAccepted && failedThreadId) {
        if (pendingStart) pendingTurnStartsRef.current.finish(failedThreadId, pendingStart);
        setAttachments((current) => withoutSentAttachments(current, sentAttachments));
        if (ownsAttempt) setError(friendlyError(reason));
        return true;
      }
      if (!activeThread && failedThreadId) currentContext().onThreadTitleCancelled?.(failedThreadId);
      // `captured` is cleared the moment the policy is bound to a thread and
      // persisted. Anything still flagged as captured was registered with the
      // backend for a turn that never started. A new session is ended; an
      // existing thread's session moved onto a new crew or limit is kept with
      // its children's accounting and returned to its durable policy.
      if (childBridge?.captured) {
        await releaseUnusedChildAgentBridge(childBridge);
      }
      if (!ctx.remoteDelivery && provisionalWorktree && activeProject && !provisionalPersisted) {
        void removeThreadWorktree(
          undefined,
          activeProject.path,
          provisionalWorktree.path,
          provisionalWorktree.branch,
          true,
          true,
        ).catch(() => undefined);
      }
      if (failedThreadId) {
        // Re-evaluate after cleanup awaits: a newer turn may now own the task.
        const ownsFailure = ownsAttemptNow();
        // A snapshot for a prompt that was never dispatched is this attempt's
        // alone, even when a newer turn owns the task: the discard removes it
        // by its id and clears the thread's active pointer only if it is ours.
        // That includes a start that reached the native call and was refused
        // there before any prompt was written (the native disposition says
        // so); an uncertain or accepted start returned above.
        const neverDispatched = !explicitDispatched || definitelyNotDispatched(reason);
        if ((ownsFailure || neverDispatched) && ownedCheckpointId) discardRunCheckpoint(failedThreadId, ownedCheckpointId);
        if (pendingStart) pendingTurnStartsRef.current.finish(failedThreadId, pendingStart);
        if (ownsFailure && sentMessageId) useTaskStore.getState().removeMessage(failedThreadId, sentMessageId);
        if (ownsFailure && coordinationResume) {
          // Nothing ran. The thread returns to how it was, so a refused
          // continuation can neither mark good work as failed nor hold the
          // user's queue, which only proceeds from a finished state.
          // Stop retires the dispatch synchronously, before its provider cutoff
          // awaits. Never turn that stop into completion or restart its FIFO.
          if (parentRunStopEpoch(failedThreadId) === parentStopEpochBefore) {
            useTaskStore.getState().updateParentRun(failedThreadId, (run) => {
              if (run?.dispatchId !== coordinationResume.dispatchId) return run;
              // The provider did not receive this notice. Its newly claimed
              // items must still be eligible after the user resumes the run.
              const refused = { ...run, wokenQuestions: coordinationResume.priorWokenQuestions };
              return reason instanceof ParentExecutionChanged ? pausedParentRun(refused, "execution_changed", reason.difference)
                : pausedParentRun(refused, "delivery_failed", friendlyError(reason));
            });
            useTaskStore.getState().setTaskStatus(failedThreadId, coordinationResume.priorStatus, coordinationResume.priorError);
          } else if (useTaskStore.getState().tasks[failedThreadId]?.status === "starting") {
            useTaskStore.getState().setTaskStatus(failedThreadId, "interrupted");
          }
        } else if (ownsFailure) {
          if (parentRunStopEpoch(failedThreadId) === parentStopEpochBefore) {
            useTaskStore.getState().updateParentRun(failedThreadId, () => parentRunBefore);
            if (parentDeliveryBefore) parentRunDeliveries.set(failedThreadId, parentDeliveryBefore);
            else parentRunDeliveries.delete(failedThreadId);
          }
          useTaskStore.getState().setTaskStatus(failedThreadId, cancelled ? "interrupted" : "error", cancelled ? undefined : friendlyError(reason));
        }
        if (!ctx.remoteDelivery && ownsFailure && !(reason instanceof TurnDispatchConflict) && isClaudeThreadBusyError(reason)) {
          // The backend slot is held by a Claude process the UI no longer
          // tracks (e.g. after an event loss). Free it so a retry succeeds
          // instead of failing until Mythra Code restarts.
          await killClaudeTurn(failedThreadId, { startRequestId: localStartRequestId }).catch(() => undefined);
        } else if (!ctx.remoteDelivery && ownsFailure && !(reason instanceof TurnDispatchConflict) && effectiveSettings.provider === "cursor" && /already working/i.test(friendlyError(reason))) {
          void killCursorTurn(failedThreadId, { startRequestId: cursorAttempt?.owner.startRequestId }).catch(() => undefined);
        }
        if (cursorAttempt) {
          rejectCursorTurnStart(failedThreadId, cursorAttempt);
          if (!ownsFailure) return false;
        }
        if (!ownsFailure) return false;
      }
      setStatus("Ready");
      if (cancelled && !(reason instanceof ParentExecutionChanged)) setTransientStatus("Stopped");
      else setError(friendlyError(reason));
      return false;
    } finally {
      receiptAttempt?.finish();
      if (sharedDraftStart) {
        pendingSharedDraftStarts.delete(sharedDraftStart);
        ordinarySharedDraftStarts.delete(sharedDraftStart);
      }
    }
    } finally {
      setPendingThreadPrompts((current) => {
        // A late failure must never remove a newer send's acknowledgement.
        const entry = Object.entries(current).find(([, message]) => message.id === submissionMessageId);
        if (!entry) return current;
        const next = { ...current };
        delete next[entry[0]];
        return next;
      });
      if (ctx.remoteDelivery) settleRemotePromptPreparation(ctx.remoteDelivery);
      remotePreparation?.release();
      if (!explicitThreadId && ctx.remoteDelivery?.result().state === "rejected") void remotePreparation?.finishRejectedDraft();
      finishRemoteStartAdmission?.();
      finishProviderPreparation?.();
      if (subagentPreparation) {
        subagentPreparations.delete(subagentPreparation);
        notifySubagentPreparationChanged();
      }
      if (explicitThreadId && explicitAttemptId) ctx.onExplicitChildStartSettled?.(explicitThreadId, explicitAttemptId, explicitDispatched);
    }
  };

  const pumpQueuedThread = async (threadId: string, force = false): Promise<void> => {
    const owner = attached;
    if (!owner || activeQueuedDeliveries.has(threadId)) return;
    const stopEpoch = parentRunStopEpoch(threadId);
    const before = eligibleQueueHead(useTaskStore.getState().tasks[threadId]?.queuedTurns ?? []);
    if (!before || before.status !== "queued" || before.editing) return;
    const wait = ports.waitForRecovery;
    if (wait) {
      // An explicit retry can recheck a start that had no identity on reload.
      if (force) owner.recovery.delete(threadId);
      let recovery = owner.recovery.get(threadId);
      if (!recovery) {
        // Reserve before invoking recovery. Replaying a terminal event can
        // synchronously wake this same queue through the task subscription.
        recovery = Promise.resolve().then(async () => {
          if (attached !== owner) return false;
          try { await wait(threadId); return true; }
          catch (reason) {
            if (attached === owner) currentContext().setError(`Queued messages are paused until this conversation recovers. ${friendlyError(reason)}`);
            return false;
          }
        });
        owner.recovery.set(threadId, recovery);
      }
      if (!await recovery || attached !== owner || activeQueuedDeliveries.has(threadId)
        || parentRunStopEpoch(threadId) !== stopEpoch) return;
    }
    const state = useTaskStore.getState();
    if (state.workflowOwners[threadId]) return;
    const task = state.tasks[threadId];
    if (!task || task.status === "starting" || task.status === "running") return;
    // An idle status can also follow a provider failure. Keep the explicit
    // terminal outcome when deciding whether to advance a restored queue.
    if (!force && task.status !== "completed" && (task.status !== "idle"
      || task.lastCompletedTurnStatus === "error" || task.lastCompletedTurnStatus === "interrupted")) return;
    // Strictly FIFO: only ever start the head. A head left "failed" (or being
    // steered) holds the queue until the user retries or removes it, so
    // follow-ups can never silently run out of the order they were written in.
    // Pending timed prompts are not in this FIFO at all, so a regular entry is
    // never held behind one and a timed entry can never start early.
    const queuedTurn = eligibleQueueHead(task.queuedTurns);
    if (!queuedTurn || queuedTurn.id !== before.id || queuedTurn.status !== "queued" || queuedTurn.editing) return;
    if (queuedTurn.remoteDelivery) {
      if (queuedTurn.remoteDelivery.disposition !== "queued") return;
      const resolve = currentContext().resolveRemoteQueuedDelivery;
      if (!resolve || currentContext().remoteQueuesReady?.() === false) return; // No guessed selection/provider/authority after reload.
      activeQueuedDeliveries.add(threadId);
      let delivery: TurnRunnerContext | undefined;
      try {
        delivery = await resolve(queuedTurn);
        const latest = useTaskStore.getState().tasks[threadId]?.queuedTurns.find((row) => row.id === queuedTurn.id);
        if (!latest || latest.editing || latest.status !== "queued" || latest.remoteDelivery?.disposition !== "queued") return;
        if (!delivery.remoteDelivery || delivery.activeThread?.id !== threadId) throw new HostReadError("stale_target", "The remote queue target changed.");
        useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurn.id, "sending");
        await flushPendingStateWrites();
        const sent = await deliverMessage({ ...delivery, scheduledDelivery: queuedTurn.deliverAt !== undefined }, queuedTurn.text, "turn");
        if (!sent) await delivery.remoteDelivery.rejected("internal");
        const result = delivery.remoteDelivery.result();
        if (result.state === "accepted" || result.state === "rejected") {
          useTaskStore.getState().removeQueuedTurn(threadId, queuedTurn.id);
          await flushPendingStateWrites();
        }
      } catch (reason) {
        if (delivery?.remoteDelivery) await delivery.remoteDelivery.failure(reason);
        else useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurn.id, "failed", "Remote delivery is held until its authority and receipt can be confirmed.");
      } finally { activeQueuedDeliveries.delete(threadId); }
      if (useTaskStore.getState().tasks[threadId]?.status === "completed") queueMicrotask(() => { void pumpQueuedThread(threadId); });
      return;
    }
    const capture = queuedDeliveries.get(queuedTurn.id);
    // A durable queue can outlive the renderer. Once the user opens that task,
    // update() reattaches a fresh delivery context and pumping
    // resumes; guessing provider/workspace settings before then is unsafe.
    if (!capture) return;
    const queuedContext = capture.context;
    // Archive ownership can begin after a completion scheduled this pump. Keep
    // the durable entry queued so releasing the archive lock can retry it.
    if (archiveOwnsThread(threadId)) return;
    activeQueuedDeliveries.add(threadId);
    let delivered = false;
    let deliveryError: string | null = null;
    let retryBusySlot = false;
    try {
      const issue = capture.threadId !== threadId ? unavailableTarget : queuedTargetIssue(queuedTurn, queuedContext, capture.retryCheckout);
      if (issue) {
        state.setQueuedTurnStatus(threadId, queuedTurn.id, "failed", issue);
        return;
      }
      // Commit the claim before any provider side effect. A crash after
      // acceptance must restore an unconfirmed row, never an automatic retry.
      useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurn.id, "sending");
      await flushPendingStateWrites();
      const current = useTaskStore.getState();
      const live = current.tasks[threadId];
      const row = live?.queuedTurns.find((entry) => entry.id === queuedTurn.id);
      if (!live || row?.status !== "sending") return;
      if (row.remoteDelivery || queuedDeliveries.get(row.id) !== capture) throw new Error(unavailableTarget);
      const changed = queuedTargetIssue(row, queuedContext, capture.retryCheckout);
      if (changed) throw new Error(changed);
      if (eligibleQueueHead(live.queuedTurns)?.id !== queuedTurn.id) {
        current.setQueuedTurnStatus(threadId, queuedTurn.id, "queued");
        queueMicrotask(() => { void pumpQueuedThread(threadId); });
        return;
      }
      if (attached !== owner || parentRunStopEpoch(threadId) !== stopEpoch || current.workflowOwners[threadId]
        || live.status === "starting" || live.status === "running" || live.agentRunId !== task.agentRunId
        || live.agentRunStartedAt !== task.agentRunStartedAt || archiveOwnsThread(threadId)) {
        throw new Error("The conversation changed while saving this queued message. Open it and retry when ready.");
      }
      // The captured provider context is stable, but an inline edit may have
      // changed the entry's skill source since it was first queued.
      delivered = await deliverMessage(
        {
          ...withLiveDeliveryReadiness(queuedContext, currentContext(), ports.getAppSettings()),
          deliveryGuard: queuedClaimGuard(threadId, row, owner),
          scheduledDelivery: queuedTurn.deliverAt !== undefined,
          skillInvocationText: queuedTurn.skillInvocationText,
          setError: (error) => { deliveryError = error; queuedContext.setError(error); },
        },
        queuedTurn.text,
        "turn",
      );
      if (delivered) {
        useTaskStore.getState().removeQueuedTurn(threadId, queuedTurn.id);
        queuedDeliveries.delete(queuedTurn.id);
        queuedBusyRetries.delete(queuedTurn.id);
      } else {
        const error = deliveryError ?? useTaskStore.getState().tasks[threadId]?.error ?? "The queued turn could not be started.";
        // The Claude result event and Windows process-tree teardown used to
        // cross in flight. Even with the backend ordering fixed, retain one
        // bounded recovery for older runtimes or an unusually slow cleanup:
        // the user's message stays queued and is retried after the stale slot
        // has been force-released instead of being painted as a failed turn.
        if (isClaudeThreadBusyError(error) && !queuedBusyRetries.has(queuedTurn.id)) {
          queuedBusyRetries.add(queuedTurn.id);
          retryBusySlot = true;
          useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurn.id, "queued");
        } else {
          useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurn.id, "failed", error);
        }
      }
    } catch (reason) {
      // A concurrent remote state commit can also block the claim itself.
      // Never turn a refused queue write into an unhandled pump rejection.
      const live = useTaskStore.getState();
      const error = friendlyError(reason);
      if (live.tasks[threadId]?.queuedTurns.find((entry) => entry.id === queuedTurn.id)?.status === "sending") {
        try { live.setQueuedTurnStatus(threadId, queuedTurn.id, "failed", error); }
        catch (writeError) { queuedContext.setError(friendlyError(writeError)); }
      } else queuedContext.setError(error);
    } finally {
      activeQueuedDeliveries.delete(threadId);
    }

    if (retryBusySlot) {
      queueMicrotask(() => { void pumpQueuedThread(threadId, true); });
      return;
    }

    // A very fast provider can finish before its start call resolves. If that
    // happened, there was no later status transition to wake the next item.
    if (delivered && useTaskStore.getState().tasks[threadId]?.status === "completed") {
      queueMicrotask(() => { void pumpQueuedThread(threadId); });
    }
  };

  let attached: { stop: () => void; open: () => void; recovery: Map<string, Promise<boolean>>; restoring: Set<string> } | undefined;

  // Recovery does not select a conversation. It waits for native ownership
  // first, then proves the predecessor and installs the existing thread's
  // own settings. The ordinary claim, flush, spend and dispatch gates follow.
  function wakeRestoredQueues() {
    const owner = attached;
    const wait = ports.waitForRecovery;
    if (!owner || !wait || !restoredQueues.size) return;
    for (const [id, rows] of restoredQueues) {
      if (owner.restoring.has(id)) continue;
      const head = eligibleQueueHead(storedQueuedTurnsForThread(id));
      if (!head || !rows.includes(head) || queuedDeliveries.has(head.id)) {
        restoredQueues.delete(id);
        continue;
      }
      if (!queueProviderReady(head, currentContext())
        || head.localTarget?.workspaceId === "openkiwi-normal-chats" && !ports.getChatWorkspace()) continue;
      const state = useTaskStore.getState();
      if (state.tasks[id]?.activeTurnId === head.localRecovery!.afterTurnId && state.tasks[id]?.status === "running") continue;
      const epoch = parentRunStopEpoch(id);
      const current = () => attached === owner && restoredQueues.get(id) === rows
        && parentRunStopEpoch(id) === epoch && !activeQueuedDeliveries.has(id)
        && !useTaskStore.getState().workflowOwners[id] && !useTaskStore.getState().parentRuns[id]
        && eligibleQueueHead(storedQueuedTurnsForThread(id)) === head && !queuedDeliveries.has(head.id);
      owner.restoring.add(id);
      void (async () => {
        let waiting = false;
        try {
          await wait(id);
          if (!current()) return;
          const task = useTaskStore.getState().tasks[id];
          if (task?.status === "running" && task.activeTurnId === head.localRecovery!.afterTurnId) {
            waiting = true;
            return;
          }
          const context = await recoverQueuedContext(head, ports, currentContext);
          if (!context || !current()) return;
          const contexts: Array<[QueuedTurn, TurnRunnerContext]> = [[head, context]];
          for (const row of rows) {
            if (!current()) return;
            if (row === head || row.localRecovery?.afterTurnId !== head.localRecovery!.afterTurnId
              || !storedQueuedTurnsForThread(id).includes(row)) continue;
            const next = await recoverQueuedContext(row, ports, currentContext);
            if (next) contexts.push([row, next]);
          }
          if (!current() || !await recoverQueueHistory(head, context, current, ports.host) || !current()) return;
          for (const [row, captured] of contexts) {
            if (!storedQueuedTurnsForThread(id).includes(row) || !captured.deliveryGuard?.()
              || queuedTargetIssue(row, captured)) continue;
            queuedDeliveries.set(row.id, { threadId: id, context: captured });
          }
        } catch {
          // A missing account or uncertain native read never authorizes a send.
        } finally {
          owner.restoring.delete(id);
          if (!waiting && attached === owner && restoredQueues.get(id) === rows) {
            restoredQueues.delete(id);
            const held = rows.filter((row) => !queuedDeliveries.has(row.id));
            try { pauseLocalQueueRecovery(id, held, queueReviewRequired); }
            catch { /* Keep the saved rows undelivered if the durable store is unavailable. */ }
            if (queuedDeliveries.has(head.id)) void pumpQueuedThread(id);
          }
        }
      })();
    }
  }
  let activeThreadId: string | null = null;
  let scheduledWorkspacePath: string | null = null;
  function update(context: TurnRunnerContext) {
    latestContext = context;
    const nextThread = context.activeThread?.id ?? null;
    const nextPath = context.activeWorkspace ? normalizedProjectPath(context.activeWorkspace.path) : null;
    const selectionChanged = nextThread !== activeThreadId || nextPath !== scheduledWorkspacePath;
    activeThreadId = nextThread;
    scheduledWorkspacePath = nextPath;
    let attachedQueue = false;

    // Reattach durable queue entries to the live provider/workspace context
    // whenever their task is open. Entries created during this app session keep
    // their original captured context and therefore continue in the background.
    if (activeThreadId && useTaskStore.getState().activeThreadId === activeThreadId
      && context.activeWorkspacePathRef.current === nextPath) {
      const queuedTurns = useTaskStore.getState().tasks[activeThreadId]?.queuedTurns ?? [];
      for (const queuedTurn of queuedTurns) {
        if (queuedTurn.remoteDelivery || queuedTurn.threadId !== activeThreadId || queuedDeliveries.has(queuedTurn.id)
          || restoredQueues.get(activeThreadId)?.includes(queuedTurn)) continue;
        const captured = queuedDeliveryContext(context, activeThreadId, queuedTurn.attachments, queuedTurn.resolveSkillMentions, queuedTurn.skillInvocationText);
        // The render between a workspace switch and its thread selection
        // catching up has no authority to supply the old task's settings.
        if (localDeliveryIssue(captured)) continue;
        queuedDeliveries.set(queuedTurn.id, {
          threadId: activeThreadId,
          context: captured,
        });
        attachedQueue = true;
      }
    }

    // New-thread prompts belong to a logical workspace, not the visible thread.
    // App supplies workspaceGitInfo for activeProject.path (the project root),
    // even while an existing isolated/child thread is open. The deferred context
    // clears activeThread, so its start never inherits that thread's worktree.
    if (scheduledWorkspacePath && context.activeWorkspacePathRef.current === scheduledWorkspacePath) {
      for (const [workspacePath, prompts] of Object.entries(useNewThreadTimedPrompts.getState().prompts)) {
        if (normalizedProjectPath(workspacePath) !== scheduledWorkspacePath) continue;
        for (const prompt of prompts) {
          if (newThreadDeliveriesInFlight.has(prompt.id) || scheduledWorkspaceIssue(prompt, context)) continue;
          const captured = newThreadDeliveries.get(prompt.id);
          if (!captured) newThreadDeliveries.set(prompt.id, newThreadDeliveryContext(context, prompt));
          else if (sameWorkspace(captured.activeWorkspace, context.activeWorkspace) && captured.workspaceGitInfo !== context.workspaceGitInfo) {
            newThreadDeliveries.set(prompt.id, { ...captured, workspaceGitInfo: context.workspaceGitInfo });
          }
        }
      }
    }

    wakeRestoredQueues();
    if (selectionChanged || attachedQueue) attached?.open();
  }

  const startNewThreadPrompt = (id: string): boolean => {
    const owner = attached;
    if (!owner) return false;
    const prompt = findNewThreadTimedPrompt(id);
    if (!prompt || prompt.status !== "queued" || prompt.editing || newThreadDeliveriesInFlight.has(id) || !newThreadDeliveries.has(id)) return false;
    newThreadDeliveriesInFlight.add(id);
    useNewThreadTimedPrompts.getState().setStatus(id, "sending");
    newThreadDeliveryChain = newThreadDeliveryChain.then(async () => {
      try {
        try { await flushPendingStateWrites(); }
        catch (reason) {
          useNewThreadTimedPrompts.getState().setStatus(id, "failed", friendlyError(reason));
          return;
        }
        const latest = findNewThreadTimedPrompt(id);
        const ctx = newThreadDeliveries.get(id);
        if (!latest || latest.status !== "sending") return;
        // A previous start can hold this chain across a session change.
        // Retain the prompt for manual retry instead of sending it late.
        if (attached !== owner || !ctx) {
          useNewThreadTimedPrompts.getState().setStatus(id, "failed", "The session changed before this prompt could start. Open its workspace and try again.");
          return;
        }
        newThreadDeliveryErrors.delete(id);
        let delivered = false;
        try {
          const issue = scheduledWorkspaceIssue(latest, ctx);
          if (issue) throw new Error(issue);
          delivered = await deliverMessage({
            ...withLiveDeliveryReadiness(ctx, currentContext(), ports.getAppSettings()),
            skillInvocationText: latest.skillInvocationText,
            deliveryGuard: () => attached === owner && newThreadDeliveries.get(id) === ctx
              && findNewThreadTimedPrompt(id)?.status === "sending",
          }, latest.text, "turn");
        } catch (reason) {
          newThreadDeliveryErrors.set(id, friendlyError(reason));
        }
        if (delivered) {
          useNewThreadTimedPrompts.getState().remove(id);
          newThreadDeliveries.delete(id);
        } else {
          useNewThreadTimedPrompts.getState().setStatus(id, "failed", newThreadDeliveryErrors.get(id) ?? "The scheduled prompt could not be started.");
        }
      } finally {
        newThreadDeliveryErrors.delete(id);
        newThreadDeliveriesInFlight.delete(id);
      }
    });
    return true;
  };

  /**
   * One clock check. A timed prompt is released only when this session saw
   * its time pass within timer jitter with no detected suspension, and a delivery context exists
   * at that moment. Everything else that is due — first check after launch or
   * reload, a suspended gap (sleep), or no context — is persisted as missed and
   * waits for the user: a prompt written for 9:00 must never run at 18:00, or
   * even at 9:00:20 after reopening, without being asked.
   */
  const releaseDueTimedPrompts = () => {
    const now = Date.now();
    const performanceNow = performance.now();
    const previousCheckAt = lastTimedClockCheckAt;
    const elapsedAwakeMs = lastTimedPerformanceCheckAt === null ? undefined : performanceNow - lastTimedPerformanceCheckAt;
    lastTimedClockCheckAt = now;
    lastTimedPerformanceCheckAt = performanceNow;
    const releasable = new Map<string, string[]>();
    const missed = new Map<string, string[]>();
    const add = (target: Map<string, string[]>, threadId: string, id: string) => target.set(threadId, [...(target.get(threadId) ?? []), id]);
    for (const entry of storedPendingTimedTurns()) {
      if (entry.missedAt !== undefined || entry.editing || entry.status === "sending") continue;
      const decision = timedClockDecision(entry.deliverAt!, now, previousCheckAt, undefined, elapsedAwakeMs);
      if (decision === "wait") continue;
      const deliverable = (entry.remoteDelivery
        ? entry.remoteDelivery.disposition === "queued" && !entry.remoteDelivery.needsRecovery && currentContext().remoteQueuesReady?.() === true
        : queuedDeliveries.get(entry.id)?.threadId === entry.threadId) && Boolean(useTaskStore.getState().tasks[entry.threadId]);
      add(decision === "release" && deliverable ? releasable : missed, entry.threadId, entry.id);
    }
    for (const [threadId, ids] of missed) useTaskStore.getState().markTimedTurnsMissed(threadId, ids, now);
    for (const [threadId, ids] of releasable) {
      useTaskStore.getState().releaseTimedTurns(threadId, ids);
      const task = useTaskStore.getState().tasks[threadId];
      const head = task ? eligibleQueueHead(task.queuedTurns) : undefined;
      // An earlier Stop or failure holds ordinary follow-ups for the user.
      // A prompt deliberately scheduled for now is a fresh intent, so it may
      // start a stopped thread — but only when nothing held is ahead of it.
      const stoppedBefore = task?.status === "interrupted" || task?.status === "error";
      void pumpQueuedThread(threadId, Boolean(stoppedBefore && head && ids.includes(head.id)));
    }
    const missedNewThread: string[] = [];
    for (const prompts of Object.values(useNewThreadTimedPrompts.getState().prompts)) {
      for (const prompt of prompts) {
        if (prompt.status !== "queued" || prompt.editing || prompt.missedAt !== undefined) continue;
        const decision = timedClockDecision(prompt.deliverAt, now, previousCheckAt, undefined, elapsedAwakeMs);
        if (decision === "wait") continue;
        if (decision !== "release" || !startNewThreadPrompt(prompt.id)) missedNewThread.push(prompt.id);
      }
    }
    if (missedNewThread.length) useNewThreadTimedPrompts.getState().markMissed(missedNewThread, now);
  };

  // One timer for the nearest future delivery, re-armed only when a queue
  // changes, plus focus/visibility/wake checks. With no timed prompts there is
  // no timer at all, and streamed deltas never reach this code.
  function observeDeadlines() {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let checkPending = false;
    let disposed = false;
    const arm = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      const now = Date.now();
      let next = Number.POSITIVE_INFINITY;
      for (const entry of storedPendingTimedTurns()) if (entry.deliverAt! > now) next = Math.min(next, entry.deliverAt!);
      for (const prompts of Object.values(useNewThreadTimedPrompts.getState().prompts)) {
        for (const prompt of prompts) if (prompt.status === "queued" && prompt.deliverAt > now) next = Math.min(next, prompt.deliverAt);
      }
      if (Number.isFinite(next)) timer = setTimeout(check, Math.min(TIMED_PROMPT_MAX_TIMER_MS, next - now + 5));
    };
    const check = () => {
      if (disposed) return;
      checkPending = false;
      releaseDueTimedPrompts();
      arm();
    };
    const scheduleCheck = () => {
      if (disposed || checkPending) return;
      checkPending = true;
      queueMicrotask(check);
    };
    const unsubscribeQueue = useTaskStore.subscribe((state, previous) => {
      if (state.queueRevision !== previous.queueRevision) scheduleCheck();
    });
    const unsubscribeNewThread = useNewThreadTimedPrompts.subscribe((state, previous) => {
      if (state.prompts !== previous.prompts) scheduleCheck();
    });
    const unsubscribeWake = ports.subscribeWake(scheduleCheck);
    function stop() {
      // A queued microtask cannot be cancelled. Retire it before it can run
      // a stale clock check and re-arm a timeout after the runner detaches.
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribeQueue();
      unsubscribeNewThread();
      unsubscribeWake();
    }
    return { scheduleCheck, stop };
  }

  /**
   * Claimed before any provider work and reserved with the status every other
   * sender already respects, so a user send in this window queues losslessly.
   * The promise never records success: a fast provider can finish the turn
   * first, and the turn's own end decides the run. It handles only refusal, and
   * only while this exact dispatch still owns the run.
   */
  const resumeParentTurn = async ({ threadId, notice, progress, wokenQuestions, explicit, deliveryContext }: ParentResumeRequest): Promise<void> => {
    const store = useTaskStore.getState();
    const run = store.parentRuns[threadId];
    const task = store.tasks[threadId];
    const current = currentContext();
    if (!run || !task || (explicit ? run.phase !== "paused" : run.phase !== "waiting" || !run.autoResume)
      || activeQueuedDeliveries.has(threadId) || task.status === "starting" || task.status === "running"
      || hasEligibleQueuedTurns(task.queuedTurns)
      || store.workflowOwners[threadId] || current.isThreadArchiving?.(threadId) || current.isThreadUnavailable?.(threadId)) return;
    const captured = explicit
      ? deliveryContext ?? (current.activeThread?.id === threadId ? queuedDeliveryContext(current, threadId, [], false) : undefined)
      : parentRunDeliveries.get(threadId);
    const liveThread = captured?.currentThread?.(threadId);
    const delivery = liveThread?.id === threadId && captured?.activeThread?.id === threadId ? { ...captured, activeThread: liveThread } : captured;
    if (!explicit && delivery?.remoteEngineOwner && !delivery.remoteNextDelivery) {
      // Until the engine owns per-step durable admissions, the accepted first
      // prompt is not authority to send another provider instruction locally.
      store.updateParentRun(threadId, (latest) => latest && pausedParentRun(latest, "execution_changed", "This remote parent needs a new confirmed execution step. Continue it on the host."));
      return;
    }
    // A context without this exact thread would start a new conversation.
    if (delivery?.activeThread?.id !== threadId) {
      store.updateParentRun(threadId, (latest) => latest && pausedParentRun(latest, "execution_changed"));
      return;
    }
    if (!delivery.remoteDelivery && !delivery.remoteNextDelivery) {
      const issue = localDeliveryIssue(delivery);
      if (issue) {
        store.updateParentRun(threadId, (latest) => latest?.id === run.id ? pausedParentRun(latest, "execution_changed", issue) : latest);
        return;
      }
    }
    try { assertTurnDispatchAvailable(threadId); }
    catch (reason) {
      if (!(reason instanceof TurnDispatchConflict)) throw reason;
      store.updateParentRun(threadId, (latest) => latest?.id === run.id
        ? pausedParentRun(latest, "delivery_failed", friendlyError(reason)) : latest);
      delivery.remoteDelivery?.refusedBeforeProvider?.();
      await delivery.remoteDelivery?.rejected("busy");
      return;
    }
    const dispatchId = crypto.randomUUID();
    const priorStatus = task.status;
    const reservedRunId = task.agentRunId;
    const reservationStopEpoch = parentRunStopEpoch(threadId);
    const baseTurnId = task.lastCompletedTurnId;
    activeQueuedDeliveries.add(threadId);
    store.updateParentRun(threadId, (latest) => latest && claimParentRun(latest, {
      dispatchId, ...(baseTurnId ? { dispatchBaseTurnId: baseTurnId } : {}), progress, wokenQuestions, explicit,
    }));
    store.setTaskStatus(threadId, "starting");
    let delivered = false;
    let deliveryError: string | null = null;
    try {
      // Each automatic remote continuation is a NEW durable native child step.
      // The accepted root identity never authorizes this extra provider input.
      const remoteDelivery = !explicit && delivery.remoteNextDelivery ? await delivery.remoteNextDelivery(`continuation-${dispatchId}`) : undefined;
      delivered = await deliverMessage({
        ...withLiveDeliveryReadiness(delivery, currentContext(), ports.getAppSettings()),
        ...(remoteDelivery ? { remoteDelivery } : {}),
        coordinationResume: { dispatchId, priorStatus, priorError: task.error, priorWokenQuestions: run.wokenQuestions, ...(!explicit ? { execution: run } : {}) },
        deliveryGuard: () => useTaskStore.getState().parentRuns[threadId]?.dispatchId === dispatchId,
        setError: (error) => { deliveryError = error; },
      }, notice, "turn");
    } catch (reason) {
      deliveryError = friendlyError(reason);
    } finally {
      activeQueuedDeliveries.delete(threadId);
    }
    const latest = useTaskStore.getState();
    const settled = latest.tasks[threadId];
    const owned = latest.parentRuns[threadId]?.dispatchId === dispatchId && latest.parentRuns[threadId]?.phase === "continuing";
    if (owned && !delivered) {
      latest.updateParentRun(threadId, (entry) => entry?.dispatchId === dispatchId
        ? pausedParentRun({ ...entry, wokenQuestions: run.wokenQuestions }, "delivery_failed", deliveryError ?? undefined) : entry);
    } else if (owned && settled?.status !== "starting" && settled?.status !== "running" && settled?.lastCompletedTurnId === baseTurnId) {
      latest.updateParentRun(threadId, (entry) => entry && pausedParentRun(entry, "start_uncertain"));
    }
    // A refusal before the run began leaves only the reservation to release.
    if (settled?.status === "starting" && settled.agentRunId === reservedRunId && !settled.activeTurnId) {
      if (parentRunStopEpoch(threadId) === reservationStopEpoch) latest.setTaskStatus(threadId, priorStatus, task.error);
      else latest.setTaskStatus(threadId, "interrupted");
    }
    // The pump returned early while this reservation held the thread, so a
    // prompt released in that window has no later event to start it.
    void pumpQueuedThread(threadId);
  };
  const hasParentRunDelivery = (threadId: string) => parentRunDeliveries.has(threadId);
  /** A folder conflict ends by itself, so it holds a continuation instead of refusing it. */
  const parentRunFolderBusy = (threadId: string): boolean => {
    const delivery = parentRunDeliveries.get(threadId);
    const workspace = delivery?.activeWorkspace;
    if (!delivery || !workspace || workspace.isChat || delivery.threadWorktreesRef.current[threadId]) return false;
    const sharedPath = normalizedProjectPath(workspace.path);
    if ([...pendingSharedDraftStarts.values()].includes(sharedPath)) return true;
    const links = currentContext().childAgentLinks;
    return sharedFolderRunActive(delivery, sharedPath, threadId, (id) => links[id]?.rootThreadId === threadId);
  };

  function observeTasks() {
    return useTaskStore.subscribe((state, previous) => {
      // Follow-ups can be typed while a start is still preparing. Bind only
      // once this same attempt is acknowledged, never to the next run.
      if (awaitingTurnId.size && state.tasks !== previous.tasks) {
        for (const [key, { row, runId, epoch }] of awaitingTurnId) {
          const task = state.tasks[row.threadId];
          if (task === previous.tasks[row.threadId]) continue;
          if (task?.agentRunId !== runId || parentRunStopEpoch(row.threadId) !== epoch
            || !task.queuedTurns.includes(row) || task.status !== "starting" && task.status !== "running") {
            awaitingTurnId.delete(key);
          } else if (task.status === "running" && task.activeTurnId) {
            awaitingTurnId.delete(key);
            const capture = queuedDeliveries.get(key);
            if (capture) void rememberQueueRecovery(row, capture.context).catch(() => undefined);
          }
        }
      }
      if (state.parentRuns !== previous.parentRuns) {
        for (const threadId of parentRunDeliveries.keys()) if (!state.parentRuns[threadId]) {
          parentRunDeliveries.delete(threadId);
          const priorRun = previous.parentRuns[threadId];
          const owner = remoteEngineOwner(threadId, priorRun?.id);
          const epoch = parentRunStopEpoch(threadId);
          const intentional = owner?.stopEpoch !== undefined && owner.stopEpoch !== epoch;
          const finishing = finishRemoteThreadOwner(threadId, false, state.workflowOwners[threadId]?.runId);
          if (finishing && priorRun && owner && !intentional) void finishing.then((confirmed) => {
            const live = useTaskStore.getState(), task = live.tasks[threadId];
            if (confirmed || epoch !== parentRunStopEpoch(threadId) || !isLiveRemoteEngineOwner(owner.ownerHandle) || live.parentRuns[threadId] || task?.status === "starting" || task?.status === "running") return;
            live.updateParentRun(threadId, () => ({ ...priorRun, autoResume: undefined, phase: "paused", pause: { reason: "start_uncertain", detail: "The native engine has not confirmed completion. Inspect or Stop this run on the host." } }));
          });
        }
      }
      if (state.tasks !== previous.tasks && hasRemoteEngineOwners()) {
        for (const threadId of remoteEngineOwnerThreads()) {
          const task = state.tasks[threadId];
          if (task !== previous.tasks[threadId] && task?.status !== "starting" && task?.status !== "running") finishRemoteThreadOwner(threadId, Boolean(state.parentRuns[threadId]), state.workflowOwners[threadId]?.runId);
        }
      }
      if (state.workflowOwners !== previous.workflowOwners) {
        for (const threadId in previous.workflowOwners) {
          if (!state.workflowOwners[threadId] && state.tasks[threadId]?.queuedTurns.some((entry) => entry.status === "queued")) {
            void pumpQueuedThread(threadId);
          }
        }
      }
      // This fires for every store write, which during a turn means every
      // streamed delta flush. A task's status only ever changes together with
      // its `statuses` entry, so an unchanged statuses map means no completion
      // to react to — and scanning every task's queue per animation frame is
      // pure waste.
      if (state.statuses === previous.statuses) return;
      wakeRestoredQueues();
      for (const threadId in state.statuses) {
        if (state.statuses[threadId] !== "completed" || previous.statuses[threadId] === "completed") continue;
        if (state.tasks[threadId]?.queuedTurns.some((entry) => entry.status === "queued")) {
          // Fresh completion can resolve an unidentified start at reconnect.
          attached?.recovery.delete(threadId);
          void pumpQueuedThread(threadId);
        }
      }
    });
  }

  function start() {
    currentContext();
    attached?.stop();
    const stopTasks = observeTasks();
    const deadlines = observeDeadlines();
    let openPending = false;
    function open() {
      if (openPending) return;
      openPending = true;
      deadlines.scheduleCheck();
      queueMicrotask(() => {
        openPending = false;
        if (attached?.stop !== stop) return;
        // A restored queue becomes startable only after update() captures
        // this workspace's real settings and delivery authority.
        if (activeThreadId) void pumpQueuedThread(activeThreadId);
      });
    }
    function stop() {
      if (attached?.stop !== stop) return;
      attached = undefined;
      deadlines.stop();
      stopTasks();
      // An unattended gap is never evidence that a timed prompt was due.
      lastTimedClockCheckAt = null;
      lastTimedPerformanceCheckAt = null;
    }
    attached = { stop, open, recovery: new Map(), restoring: new Set() };
    wakeRestoredQueues();
    open();
    return stop;
  }

  const queueFollowUp = (ctx: TurnRunnerContext, text: string): boolean => {
    const thread = ctx.activeThread;
    if (!thread) return false;
    if (archiveOwnsThread(thread.id)) return false;
    const sentAttachments = [...ctx.attachments];
    const context = queuedDeliveryContext(ctx, thread.id, sentAttachments, ctx.resolveSkillMentions, ctx.skillInvocationText);
    const issue = localDeliveryIssue(context);
    if (issue) { ctx.setError(issue); return false; }
    const queuedTurn = useTaskStore.getState().enqueueTurn(thread.id, text, sentAttachments, {
      localTarget: context.deferredTarget,
      ...(ctx.resolveSkillMentions === false ? { resolveSkillMentions: false } : {}),
      ...(ctx.skillInvocationText !== undefined ? { skillInvocationText: ctx.skillInvocationText } : {}),
    });
    queuedDeliveries.set(queuedTurn.id, {
      threadId: thread.id,
      context,
    });
    // The durable row exists first. If hashing is unavailable or the claim
    // wins this race, it simply retains the normal reopen-to-continue behavior.
    const task = useTaskStore.getState().tasks[thread.id];
    if (task?.agentRunId && (task.status === "starting" || task.status === "running" && !task.activeTurnId)) {
      awaitingTurnId.set(queuedTurn.id, { row: queuedTurn, runId: task.agentRunId, epoch: parentRunStopEpoch(thread.id) });
    } else void rememberQueueRecovery(queuedTurn, context).catch(() => undefined);
    ctx.setAttachments((current) => withoutSentAttachments(current, sentAttachments));
    ctx.setError(null);
    ctx.setTransientStatus("Message queued for the next turn");

    // Completion may have landed immediately before this enqueue, after the
    // status subscriber already had its chance to pump. Re-check after the
    // durable entry exists so this race cannot strand the follow-up.
    const status = useTaskStore.getState().tasks[thread.id]?.status;
    if (status !== "starting" && status !== "running") {
      queueMicrotask(() => { void pumpQueuedThread(thread.id); });
    }
    return true;
  };

  const queuePromptTo = async (ctx: TurnRunnerContext, text: string, delivery: RemoteQueuedDelivery): Promise<RemoteWorkResult> => {
    const remote = ctx.remoteDelivery;
    const thread = ctx.activeThread;
    if (!remote || !thread) throw new HostReadError("unsupported", "Remote queueing requires an existing conversation.");
    remote.assertAllowed();
    if (archiveOwnsThread(thread.id)) throw new HostReadError("thread_unavailable", "This conversation is unavailable.");
    const existing = useTaskStore.getState().tasks[thread.id]?.queuedTurns.find((entry) => entry.remoteDelivery?.device === delivery.device && entry.remoteDelivery.opId === delivery.opId);
    if (existing) return { opId: delivery.opId, state: existing.remoteDelivery?.disposition === "queued" ? "queued" : "uncertain", threadId: thread.id, queuedTurnId: existing.id };
    const queued = useTaskStore.getState().enqueueTurn(thread.id, text, ctx.attachments, { remoteDelivery: { ...delivery, disposition: "uncertain" },
      ...(ctx.resolveSkillMentions === false ? { resolveSkillMentions: false } : {}),
      ...(ctx.skillInvocationText !== undefined ? { skillInvocationText: ctx.skillInvocationText } : {}) });
    try {
      await remote.queued(thread.id, queued.id);
      queueMicrotask(() => { void pumpQueuedThread(thread.id); });
    } catch (reason) { await remote.failure(reason); }
    return remote.result();
  };

  const sendPromptTo = async (ctx: TurnRunnerContext, text: string): Promise<RemoteWorkResult> => {
    const remote = ctx.remoteDelivery;
    if (!remote) throw new HostReadError("unsupported", "Remote delivery ownership is required.");
    const task = ctx.activeThread ? useTaskStore.getState().tasks[ctx.activeThread.id] : undefined;
    if (ctx.activeThread && (task?.status === "running" || task?.status === "starting" || hasEligibleQueuedTurns(task?.queuedTurns)
      || useTaskStore.getState().workflowOwners[ctx.activeThread.id])) {
      if (ctx.remoteRequireIdle) { await remote.rejected("busy"); return remote.result(); }
      return queuePromptTo(ctx, text, { ...remote.identity, workspaceId: ctx.activeWorkspace!.id,
        attemptId: remote.attemptId, messageId: remote.messageId, disposition: "uncertain", attachmentIds: ctx.remoteAttachmentIds });
    }
    try {
      if (!await deliverMessage(ctx, text, "turn", undefined, undefined, true)) await remote.rejected("internal");
    } catch (reason) { await remote.failure(reason); }
    return remote.result();
  };

  const steerThread = async (ctx: TurnRunnerContext, text: string, expected: RemoteStopSnapshot): Promise<RemoteWorkResult> => {
    const remote = ctx.remoteDelivery;
    if (!remote || ctx.activeThread?.id !== expected.threadId) throw new HostReadError("stale_target", "This steering target changed.");
    const matches = () => {
      const task = useTaskStore.getState().tasks[expected.threadId];
      return task?.status === "running" && task.activeTurnId === expected.turnId && task.agentRunId === expected.agentRunId;
    };
    try {
      if (!expected.turnId || !matches()) throw new HostReadError("stale_target", "The observed turn has ended.");
      // A steered turn may start children, whoever started the turn itself.
      noteRemoteWork(expected.threadId);
      const guard = ctx.deliveryGuard;
      const delivery = { ...ctx, running: true, deliveryGuard: () => matches() && (!guard || guard()) };
      if (!await deliverMessage(delivery, text, "steer")) await remote.rejected("stale_target");
    } catch (reason) { await remote.failure(reason); }
    return remote.result();
  };

  const answerQuestions = async (threadId: string, text: string, submission?: AgentQuestionSubmission): Promise<boolean> => {
    const current = currentContext();
    if (archiveOwnsThread(threadId)) return false;
    if (submission && (pairedAnswerPending(threadId, submission.message.id) || savedQuestionAnswers(threadId, submission.message.id))) {
      throw new Error("An answer has already been submitted for this question.");
    }
    const requestId = submission?.message.questionRequestId;
    const pending = submission && requestId !== undefined ? useTaskStore.getState().tasks[threadId]?.approvals.find((entry) => entry.id === requestId
      && entry.method === "item/tool/requestUserInput"
      && typeof submission.message.turnId === "string" && entry.params.turnId === submission.message.turnId
      && typeof submission.message.questionRequestItemId === "string" && entry.params.itemId === submission.message.questionRequestItemId) : undefined;
    if (submission && pending) {
      // The live request owns the answer once selected. An uncertain write or
      // a racing response must never also send it as an ordinary follow-up.
      await current.answerLiveQuestion(pending, submission.answers);
      return true;
    }
    if (submission?.message.questions?.some((question) => question.secret)) {
      throw new Error("This private question has expired. Ask the agent to request it again.");
    }
    if (current.activeThread?.id !== threadId) throw new Error("Open the conversation that asked these questions before answering.");
    const status = useTaskStore.getState().tasks[threadId]?.status;
    // Answers belong to this request, not the composer's unrelated draft or
    // attachments. Treat any @ words in answers literally.
    const ctx = { ...current, attachments: [], running: status === "running" || status === "starting", resolveSkillMentions: false as const, resolveSkillPrompt: async (message: string) => message };
    if (useTaskStore.getState().workflowOwners[threadId]) return queueFollowUp(ctx, text);
    if (status === "starting" || (!ctx.running && hasEligibleQueuedTurns(useTaskStore.getState().tasks[threadId]?.queuedTurns))) return queueFollowUp(ctx, text);
    let unavailable = false;
    // Answering the parent's question is the user acting here, like typing.
    const delivered = await deliverMessage(ctx, text, ctx.running ? "steer" : "turn", () => { unavailable = true; }, undefined, !ctx.running);
    return !delivered && unavailable ? queueFollowUp(ctx, text) : delivered;
  };

  const sendMessage = async (text: string, options?: SendMessageOptions): Promise<boolean> => {
    const current = currentContext();
    const acknowledgedAttempt = options?.firstPromptAttemptId ? firstPromptAttempts.get(options.firstPromptAttemptId) : undefined;
    if (options?.firstPromptAttemptId && (!acknowledgedAttempt || acknowledgedAttempt.status !== "starting"
      || acknowledgedAttempt.text !== text || deliveringFirstPromptIds.has(acknowledgedAttempt.id))) return false;
    const captured = acknowledgedAttempt ? firstPromptContexts.get(acknowledgedAttempt.id) : current;
    if (!captured) return false;
    const ctx = {
      ...captured,
      attachments: options?.attachments ?? captured.attachments,
      ...(options?.useComposerAttachments === false ? { attachments: [], setAttachments: () => undefined } : {}),
      ...(options?.resolveSkillMentions === false ? { resolveSkillMentions: false as const, resolveSkillPrompt: async (message: string) => message } : {}),
      ...(options?.skillInvocationText !== undefined ? { skillInvocationText: options.skillInvocationText } : {}),
      ...(options?.prepareAttachments ? { prepareAttachments: options.prepareAttachments } : {}),
    };
    if (!text || !ctx.activeWorkspace) return false;
    if (!ctx.activeThread && ctx.draftHandoff && !options?.typedFollowUp) {
      ctx.setError("Send this handoff or open a different thread before starting another action.");
      return false;
    }
    const workspacePath = normalizedProjectPath(ctx.activeWorkspace.path);
    // A caller that expected an immediate turn may still land in the queue.
    // The durable entry must hold the finished image copies, not the draft.
    const queueAfterAttachments = async (): Promise<boolean> => {
      if (!ctx.prepareAttachments) return queueFollowUp(ctx, text);
      const threadId = ctx.activeThread?.id;
      if (!threadId || archiveOwnsThread(threadId)) return false;
      const hadTask = Boolean(useTaskStore.getState().tasks[threadId]);
      const originalBinding = ctx.threadProjectBindingsRef.current?.[threadId];
      const binding = originalBinding === undefined ? undefined : normalizedProjectPath(originalBinding);
      const executionPath = normalizedProjectPath(ctx.executionPathFor(threadId, ctx.activeWorkspace!.path));
      try {
        const prepared = await ctx.prepareAttachments();
        if (!prepared || (ctx.deliveryGuard && !ctx.deliveryGuard())) return false;
        if (archiveOwnsThread(threadId)) return false;
        const liveBinding = ctx.threadProjectBindingsRef.current?.[threadId];
        const isolation = ctx.threadWorktreesRef.current[threadId];
        // Navigation is allowed: this entry belongs to the captured thread.
        // Removal or execution-folder changes cannot retarget that ownership.
        if ((ctx.currentThread && !ctx.currentThread(threadId))
          || (hadTask && !useTaskStore.getState().tasks[threadId])
          || binding !== (liveBinding === undefined ? undefined : normalizedProjectPath(liveBinding))
          || executionPath !== normalizedProjectPath(ctx.executionPathFor(threadId, ctx.activeWorkspace!.path))
          || isolation?.status === "missing" || isolation?.status === "removed") {
          ctx.setError("The conversation or its execution folder changed while attachments were prepared. Open it again before sending this message.");
          return false;
        }
        return queueFollowUp({ ...ctx, attachments: prepared, prepareAttachments: undefined }, text);
      } catch (reason) {
        ctx.setError(friendlyError(reason));
        return false;
      }
    };
    if (ctx.activeThread && useTaskStore.getState().workflowOwners[ctx.activeThread.id]) return queueAfterAttachments();
    if (ctx.running && !ctx.activeThread && !acknowledgedAttempt) return false;
    const task = ctx.activeThread ? useTaskStore.getState().tasks[ctx.activeThread.id] : undefined;
    // Starting is registered synchronously, before attachment preparation can
    // yield. A second send must observe that owner even before React renders.
    if (ctx.activeThread && (ctx.running || task?.status === "starting" || task?.status === "running"
      || hasEligibleQueuedTurns(task?.queuedTurns))) return queueAfterAttachments();
    if (ctx.activeThread || ctx.deferredDelivery) return deliverMessage(ctx, text, "turn", undefined, undefined, options?.typedFollowUp === true);
    const id = acknowledgedAttempt?.id ?? beginFirstPrompt(text);
    if (!id) return false;
    deliveringFirstPromptIds.add(id);
    let delivered = false;
    try {
      delivered = await deliverMessage({ ...ctx, firstPromptAttemptId: id }, text, "turn");
      if (delivered && ctx.draftThemeDesigner) setPendingThemeDesigner(ctx.draftThemeDesigner.key, null);
      return delivered;
    } finally {
      const createdThreadId = createdFirstPromptThreads.get(id);
      // Composer restores a rejected first prompt to its original draft key.
      // Return there only while this attempt still owns the visible selection.
      if (!delivered && createdThreadId && useTaskStore.getState().activeThreadId === createdThreadId
        && ctx.activeWorkspacePathRef.current === workspacePath) {
        ctx.setActiveThread(null);
        useTaskStore.getState().setActiveThread(null);
      }
      createdFirstPromptThreads.delete(id);
      deliveringFirstPromptIds.delete(id);
      finishFirstPrompt(id);
    }
  };

  const steerMessage = async (text: string, options?: SteerMessageOptions): Promise<boolean> => {
    const current = currentContext();
    const deliveryGuard = options?.expectedThreadId ? (ownedRunStartedAt?: number) => {
      const state = useTaskStore.getState();
      const task = state.tasks[options.expectedThreadId!];
      return (!options.deliveryGuard || options.deliveryGuard()) && currentContext().activeThread?.id === options.expectedThreadId
        && state.activeThreadId === options.expectedThreadId
        && task?.activeTurnId === options.expectedTurnId
        && task?.agentRunStartedAt === (ownedRunStartedAt ?? options.expectedRunStartedAt);
    } : undefined;
    if (deliveryGuard && !deliveryGuard()) return false;
    const ctx = {
      ...current,
      attachments: options?.attachments ?? current.attachments,
      ...(deliveryGuard ? { deliveryGuard } : {}),
      ...(options?.resolveSkillMentions === false ? { resolveSkillMentions: false as const, resolveSkillPrompt: async (message: string) => message } : {}),
      ...(options?.skillInvocationText !== undefined ? { skillInvocationText: options.skillInvocationText } : {}),
    };
    if (ctx.activeThread && useTaskStore.getState().workflowOwners[ctx.activeThread.id]) return queueFollowUp(ctx, text);
    if (ctx.running && !ctx.activeThread) return false;
    const task = ctx.activeThread ? useTaskStore.getState().tasks[ctx.activeThread.id] : undefined;
    if (ctx.activeThread && task?.status === "starting") return queueFollowUp(ctx, text);
    let resolutionFailed = false;
    const resolutionFailure = () => { resolutionFailed = true; };
    if (ctx.activeThread && task?.status === "running") {
      const delivered = await deliverMessage(
        { ...ctx, running: true },
        text,
        "steer",
        undefined,
        resolutionFailure,
      );
      // Steering is an intent, not a lossy transport operation. If the runtime
      // crosses a lifecycle boundary or rejects the transport insertion,
      // retain the instruction as the next turn. A failed dependency preflight
      // remains blocked so it cannot be hidden by this fallback.
      if (!delivered && !resolutionFailed && (!deliveryGuard || deliveryGuard())) return queueFollowUp(ctx, text);
      return delivered;
    }
    if (ctx.activeThread && ctx.running && !task) {
      const delivered = await deliverMessage(ctx, text, "steer", undefined, resolutionFailure);
      return delivered || (!resolutionFailed && (!deliveryGuard || deliveryGuard()) && queueFollowUp(ctx, text));
    }
    if (hasEligibleQueuedTurns(task?.queuedTurns)) return queueFollowUp({ ...ctx, running: false }, text);
    // The turn ended before this steer arrived, so it is the next typed message.
    return deliverMessage({ ...ctx, running: false }, text, "turn", undefined, undefined, options?.typedFollowUp === true);
  };

  const steerQueuedMessage = async (queuedTurnId: string): Promise<void> => {
    const ctx = currentContext();
    const threadId = ctx.activeThread?.id;
    if (!threadId) return;
    if (useTaskStore.getState().workflowOwners[threadId]) return;
    const task = useTaskStore.getState().tasks[threadId];
    if (task?.status !== "running") return;
    const queuedTurn = task.queuedTurns.find((entry) => entry.id === queuedTurnId);
    if (!queuedTurn || queuedTurn.status === "sending" || queuedTurn.editing) return;
    if (queuedTurn.remoteDelivery) return;
    // A timed prompt waiting for its time can never be pushed into a turn.
    if (queuedTurn.deliverAt !== undefined && queuedTurn.releasedAt === undefined) return;
    const capture = queuedDeliveries.get(queuedTurn.id);
    const issue = capture?.threadId === threadId ? queuedTargetIssue(queuedTurn, capture.context, capture.retryCheckout) : unavailableTarget;
    if (!capture || issue) {
      useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurn.id, "failed", issue ?? unavailableTarget);
      return;
    }
    useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurn.id, "sending");
    const owner = attached;
    try { await flushPendingStateWrites(); }
    catch (reason) {
      useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurn.id, "failed", friendlyError(reason));
      return;
    }
    const current = useTaskStore.getState();
    const live = current.tasks[threadId];
    const row = live?.queuedTurns.find((row) => row.id === queuedTurn.id);
    if (!live || row?.status !== "sending") return;
    const changed = row.remoteDelivery || queuedDeliveries.get(row.id) !== capture ? unavailableTarget
      : queuedTargetIssue(row, capture.context, capture.retryCheckout);
    if (changed) {
      current.setQueuedTurnStatus(threadId, queuedTurn.id, "failed", changed);
      return;
    }
    if (attached !== owner || current.workflowOwners[threadId] || live.status !== "running"
      || live.activeTurnId !== task.activeTurnId || live.agentRunId !== task.agentRunId || live.agentRunStartedAt !== task.agentRunStartedAt) {
      useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurn.id, "queued");
      void pumpQueuedThread(threadId);
      return;
    }
    let steerUnavailable = false;
    let resolutionFailure: { reason: unknown } | undefined;
    const delivered = await deliverMessage(
      { ...withLiveDeliveryReadiness(capture.context, currentContext(), ports.getAppSettings()),
        deliveryGuard: queuedClaimGuard(threadId, row, owner), running: true, skillInvocationText: queuedTurn.skillInvocationText },
      queuedTurn.text,
      "steer",
      () => { steerUnavailable = true; },
      (reason) => { resolutionFailure = { reason }; },
    );
    if (delivered) {
      useTaskStore.getState().removeQueuedTurn(threadId, queuedTurn.id);
      queuedDeliveries.delete(queuedTurn.id);
      queuedBusyRetries.delete(queuedTurn.id);
    } else if (resolutionFailure) {
      // A broken dependency is configuration failure, not a provider lifecycle
      // boundary. Keep the source entry for correction and preserve its banner.
      useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurn.id, "failed", friendlyError(resolutionFailure.reason));
    } else {
      // Whether the provider crossed a lifecycle boundary or rejected the
      // insertion, the user's queued instruction remains durable and will run
      // next. A steering attempt must never turn a valid queued message red or
      // require the user to retype it.
      useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurn.id, "queued");
      capture.context.setError(null);
      capture.context.setTransientStatus(steerUnavailable
        ? "Steering was unavailable; message kept for the next turn"
        : "Steer could not be inserted; message kept for the next turn");
      const status = useTaskStore.getState().tasks[threadId]?.status;
      if (status !== "starting" && status !== "running") {
        queueMicrotask(() => { void pumpQueuedThread(threadId); });
      }
    }
  };

  const retryQueuedMessage = (queuedTurnId: string) => {
    const current = currentContext();
    const threadId = current.activeThread?.id;
    if (!threadId) return;
    const head = eligibleQueueHead(useTaskStore.getState().tasks[threadId]?.queuedTurns ?? []);
    if (head?.id !== queuedTurnId || head.status === "sending" || head.editing) return;
    if (!head.remoteDelivery) {
      if (useTaskStore.getState().activeThreadId !== threadId || archiveOwnsThread(threadId)) return;
      // Only an explicit retry can accept repaired settings or a deliberate
      // move between isolated and shared checkouts of the same project.
      const prior = queuedDeliveries.get(head.id);
      const context = prior && head.status !== "failed" ? prior.context
        : queuedDeliveryContext(current, threadId, head.attachments, head.resolveSkillMentions, head.skillInvocationText);
      const sameOwner = !prior || Boolean(head.localTarget) || (prior.threadId === threadId && sameWorkspace(prior.context.activeWorkspace, current.activeWorkspace)
        && prior.context.effectiveSettings.provider === current.effectiveSettings.provider);
      const retryCheckout = head.status === "failed" || prior?.retryCheckout;
      const issue = sameOwner ? queuedTargetIssue(head, context, retryCheckout) : unavailableTarget;
      if (issue) {
        useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurnId, "failed", issue);
        return;
      }
      queuedDeliveries.set(head.id, { threadId, context, retryCheckout });
    }
    queuedBusyRetries.delete(queuedTurnId);
    useTaskStore.getState().setQueuedTurnStatus(threadId, queuedTurnId, "queued");
    void pumpQueuedThread(threadId, true);
  };

  const beginEditQueuedMessage = (queuedTurnId: string): boolean => {
    const threadId = currentContext().activeThread?.id;
    if (!threadId || archiveOwnsThread(threadId)) return false;
    return useTaskStore.getState().beginQueuedTurnEdit(threadId, queuedTurnId);
  };

  const finishEditQueuedMessage = (queuedTurnId: string, text?: string): boolean => {
    const threadId = currentContext().activeThread?.id;
    if (!threadId || !useTaskStore.getState().finishQueuedTurnEdit(threadId, queuedTurnId, text)) return false;
    // A completed turn may have tried to pump while the editor held the head.
    // Preserve stopped/failed queues: saving an edit is not an explicit retry.
    void pumpQueuedThread(threadId);
    return true;
  };

  const removeQueuedMessage = (queuedTurnId: string) => {
    const threadId = currentContext().activeThread?.id;
    if (!threadId) return;
    const entries = useTaskStore.getState().tasks[threadId]?.queuedTurns;
    if (entries?.find((entry) => entry.id === queuedTurnId)?.status === "sending") return;
    const wasHead = eligibleQueueHead(entries ?? [])?.id === queuedTurnId;
    useTaskStore.getState().removeQueuedTurn(threadId, queuedTurnId);
    queuedDeliveries.delete(queuedTurnId);
    queuedBusyRetries.delete(queuedTurnId);
    if (wasHead) void pumpQueuedThread(threadId);
  };

  const scheduleMessage = async (text: string, deliverAt: number, options?: { useComposerAttachments?: boolean; skillInvocationText?: string }): Promise<boolean> => {
    const current = currentContext();
    const ctx: TurnRunnerContext = {
      ...current,
      ...(options?.useComposerAttachments === false ? { attachments: [], setAttachments: () => undefined } : {}),
      ...(options?.skillInvocationText !== undefined ? { skillInvocationText: options.skillInvocationText } : {}),
    };
    if (!text.trim() || !ctx.activeWorkspace) return false;
    const workspaceIssue = localWorkspaceIssue(ctx);
    if (workspaceIssue) { ctx.setError(workspaceIssue); return false; }
    if (!Number.isFinite(deliverAt) || deliverAt <= Date.now()) {
      ctx.setError("Choose a delivery time in the future.");
      return false;
    }
    for (const attachment of ctx.attachments) {
      const reason = attachment.kind === "image" ? unsupportedImageReason(attachment.path) : undefined;
      if (reason) {
        ctx.setError(reason);
        return false;
      }
    }
    const sentAttachments = [...ctx.attachments];
    if (ctx.activeThread) {
      const thread = ctx.activeThread;
      if (archiveOwnsThread(thread.id)) return false;
      const context = queuedDeliveryContext(ctx, thread.id, sentAttachments, undefined, ctx.skillInvocationText);
      const issue = localDeliveryIssue(context);
      if (issue) { ctx.setError(issue); return false; }
      const queuedTurn = useTaskStore.getState().enqueueTurn(thread.id, text, sentAttachments, {
        localTarget: context.deferredTarget,
        ...(ctx.skillInvocationText !== undefined ? { skillInvocationText: ctx.skillInvocationText } : {}),
        deliverAt,
      });
      queuedDeliveries.set(queuedTurn.id, {
        threadId: thread.id,
        context,
      });
    } else {
      if (ctx.draftThreadIsolated && (!ctx.workspaceGitInfo?.isRepo || !ctx.workspaceGitInfo.isRoot || !ctx.workspaceGitInfo.hasCommit)) {
        ctx.setError("Isolated threads require a Git repository root with at least one commit.");
        return false;
      }
      const prompt = useNewThreadTimedPrompts.getState().add({
        workspaceId: ctx.activeWorkspace.id,
        workspacePath: ctx.activeWorkspace.path,
        workspaceName: ctx.activeWorkspace.name,
        text,
        attachments: sentAttachments,
        deliverAt,
        snapshot: newThreadSnapshot(ctx.effectiveSettings, ctx.draftThreadIsolated, ctx.threadSubagentMax),
        skillInvocationText: ctx.skillInvocationText,
      });
      newThreadDeliveries.set(prompt.id, newThreadDeliveryContext(ctx, prompt));
    }
    ctx.setAttachments((existing) => withoutSentAttachments(existing, sentAttachments));
    ctx.setError(null);
    ctx.setTransientStatus(`Scheduled for ${formatDeliveryTime(deliverAt)}`);
    return true;
  };

  const rescheduleQueuedMessage = (queuedTurnId: string, deliverAt: number): boolean => {
    const threadId = currentContext().activeThread?.id;
    if (!threadId || archiveOwnsThread(threadId)) return false;
    if (!useTaskStore.getState().rescheduleQueuedTurn(threadId, queuedTurnId, deliverAt)) return false;
    queuedBusyRetries.delete(queuedTurnId);
    currentContext().setTransientStatus(`Rescheduled for ${formatDeliveryTime(deliverAt)}`);
    // A released head may have just left the FIFO; let the next entry move.
    void pumpQueuedThread(threadId);
    return true;
  };

  const queueTimedMessageNow = (queuedTurnId: string): boolean => {
    const threadId = currentContext().activeThread?.id;
    if (!threadId || archiveOwnsThread(threadId)) return false;
    if (!useTaskStore.getState().releaseTimedTurnNow(threadId, queuedTurnId)) return false;
    const task = useTaskStore.getState().tasks[threadId];
    const isHead = eligibleQueueHead(task?.queuedTurns ?? [])?.id === queuedTurnId;
    // An explicit "queue now" is the user's go-ahead for this entry, like Start.
    void pumpQueuedThread(threadId, isHead);
    return true;
  };

  const beginEditNewThreadPrompt = (id: string) => useNewThreadTimedPrompts.getState().beginEdit(id);
  const finishEditNewThreadPrompt = (id: string, text?: string) => useNewThreadTimedPrompts.getState().finishEdit(id, text);
  const rescheduleNewThreadPrompt = (id: string, deliverAt: number): boolean => {
    if (!useNewThreadTimedPrompts.getState().reschedule(id, deliverAt)) return false;
    currentContext().setTransientStatus(`Rescheduled for ${formatDeliveryTime(deliverAt)}`);
    return true;
  };
  const sendNewThreadPromptNow = (id: string): boolean => {
    const prompt = findNewThreadTimedPrompt(id);
    if (!prompt || prompt.status === "sending" || prompt.editing) return false;
    const current = currentContext();
    const prior = newThreadDeliveries.get(id);
    const issue = scheduledWorkspaceIssue(prompt, current);
    if (issue || (prior && !sameWorkspace(prior.activeWorkspace, current.activeWorkspace))) {
      useNewThreadTimedPrompts.getState().setStatus(id, "failed", issue ?? "Open the original workspace before retrying this prompt.");
      return false;
    }
    newThreadDeliveries.set(id, newThreadDeliveryContext(current, prompt));
    // Clearing the missed mark and starting happen in one tick, so no clock
    // check can observe the overdue entry in between and re-mark it.
    if (!useNewThreadTimedPrompts.getState().prepareManualStart(id)) return false;
    if (startNewThreadPrompt(id)) return true;
    useNewThreadTimedPrompts.getState().setStatus(id, "failed", "The scheduled prompt could not be prepared. Open its workspace and try again.");
    return false;
  };
  const removeNewThreadPrompt = (id: string) => {
    if (findNewThreadTimedPrompt(id)?.status === "sending") return;
    useNewThreadTimedPrompts.getState().remove(id);
    newThreadDeliveries.delete(id);
  };

  const stopTurnForContext = async (ctx: TurnRunnerContext, expected?: RemoteStopSnapshot) => {
    const { activeThread, running, pendingTurnStartsRef, setError, setStatus, setStartingDraftTurn, setTransientStatus } = ctx;
    if (expected) {
      const task = useTaskStore.getState().tasks[expected.threadId];
      const start = localStartRequests.get(expected.threadId);
      if (activeThread?.id !== expected.threadId || task?.agentRunId !== expected.agentRunId
        || expected.ownerHandle && (remoteThreadOwner(expected.threadId)?.ownerHandle !== expected.ownerHandle || task?.agentRunStartedAt !== expected.runStartedAt)
        || !expected.ownerHandle && expected.turnId && task?.activeTurnId !== expected.turnId
        || !expected.ownerHandle && expected.startRequestId && start?.startRequestId !== expected.startRequestId) {
        throw new HostReadError("stale_target", "The observed turn or startup attempt changed.");
      }
    }
    // A new conversation may already be bound to its draft while opening
    // the parent run, before the provider preparation has a start ticket.
    const boundDraft = activeThread && snapshot.pendingFirstPrompts.some((prompt) => prompt.threadId === activeThread.id);
    if (!running && !boundDraft) return;
    if (expected && ctx.remoteStop && activeThread) {
      // Claim/owner checks happened before the outer orchestration retired the
      // parent. Cancel the exact renderer preparation synchronously as well:
      // a start that has not reached native dispatch must never escape Stop.
      pendingTurnStartsRef.current.requestCancel(activeThread.id);
      await ctx.remoteStop({ threadId: activeThread.id, turnId: expected.turnId,
        startRequestId: expected.startRequestId, agentRunId: expected.agentRunId });
      const task = useTaskStore.getState().tasks[activeThread.id];
      const stoppedTurnId = expected.ownerHandle && task?.agentRunId === expected.agentRunId && task.agentRunStartedAt === expected.runStartedAt
        ? task.activeTurnId : expected.turnId;
      if (task?.agentRunId === expected.agentRunId && stoppedTurnId && task.activeTurnId === stoppedTurnId) {
        sealStoppedTurn(activeThread.id, stoppedTurnId);
        if (isClaudeThread(activeThread)) ctx.scheduleClaudeThreadSave(activeThread.id);
        if (isCursorThread(activeThread)) ctx.scheduleCursorThreadSave(activeThread.id);
      }
      else if (expected.ownerHandle && !task?.activeTurnId
        && task?.agentRunId === expected.agentRunId && task.agentRunStartedAt === expected.runStartedAt
        && (task.status === "starting" || task.status === "running")) {
        // Native retired this whole owner, including in-flight start tickets.
        // Do not wait for an unrelated slow skill scan to paint its cutoff.
        useTaskStore.getState().completeTurn(activeThread.id, undefined, "interrupted");
      }
      return;
    }
    const selectedAttemptId = ctx.activeFirstPromptIdRef?.current;
    const ownsPrompt = (id: string, prompt: PendingFirstPrompt) => activeThread
      ? prompt.threadId === activeThread.id
      : !prompt.threadId && (ctx.activeFirstPromptIdRef ? id === selectedAttemptId
        : prompt.workspacePath === normalizedProjectPath(ctx.activeWorkspace?.path ?? ""));
    for (const [id, prompt] of firstPromptAttempts) {
      if (ownsPrompt(id, prompt)) {
        firstPromptAttempts.set(id, { ...prompt, status: "stopping" });
      }
    }
    if (boundDraft || !activeThread) {
      setPendingFirstPrompts((current) => current.map((prompt) => ownsPrompt(prompt.id, prompt)
        ? { ...prompt, status: "stopping" } : prompt));
    }
    if (!running) return;
    // A draft send has no thread to interrupt yet, and its runtime call may not
    // even have been made. Advancing the generation is the cutoff: whichever
    // point the send has reached, it aborts as soon as it learns its thread id.
    if (!activeThread) {
      draftStartGeneration += 1;
      // A stopped draft cannot dispatch after its preparation resumes. Release
      // its folder now even if a skill scan remains pending; scheduled starts
      // have separate ownership and are unaffected by the visible draft Stop.
      for (const [token, id] of ordinarySharedDraftStarts) {
        if (ctx.activeFirstPromptIdRef && id !== selectedAttemptId) continue;
        pendingSharedDraftStarts.delete(token);
        ordinarySharedDraftStarts.delete(token);
      }
      setStartingDraftTurn(false);
      setTransientStatus("Stopped");
      return;
    }
    const turnId = useTaskStore.getState().tasks[activeThread.id]?.activeTurnId;
    if (!turnId) {
      // If this thread's turn/start RPC is still in flight, flag that exact
      // pending start so sendMessage interrupts the turn the moment its id is
      // known. When this thread has no start in flight (e.g. the user
      // navigated here while another thread was starting), there is nothing
      // to stop and no intent must be recorded.
      const pendingCancelled = pendingTurnStartsRef.current.requestCancel(activeThread.id);
      const nativeStart = localStartRequests.get(activeThread.id);
      const task = useTaskStore.getState().tasks[activeThread.id];
      if ((isClaudeThread(activeThread) || isCursorThread(activeThread)) && nativeStart
        && nativeStart.runStartedAt === task?.agentRunStartedAt) {
        setStatus("Stopping");
        const announcedTurnId = nativeStart.turnId ?? cursorTurnOwner(activeThread.id)?.turnId;
        if (announcedTurnId) markProviderStopIntent(activeThread.id, announcedTurnId);
        try {
          if (isClaudeThread(activeThread)) await killClaudeTurn(activeThread.id, { startRequestId: nativeStart.startRequestId });
          else await killCursorTurn(activeThread.id, { startRequestId: nativeStart.startRequestId });
          if (localStartRequests.get(activeThread.id) === nativeStart
            && useTaskStore.getState().tasks[activeThread.id]?.agentRunStartedAt === nativeStart.runStartedAt) {
            const latest = useTaskStore.getState().tasks[activeThread.id];
            const stoppedTurnId = latest?.activeTurnId ?? nativeStart.turnId;
            if (stoppedTurnId) sealStoppedTurn(activeThread.id, stoppedTurnId);
            else if (latest?.status === "starting" || latest?.status === "running") {
              useTaskStore.getState().setTaskStatus(activeThread.id, "interrupted");
            }
            if (isClaudeThread(activeThread)) ctx.scheduleClaudeThreadSave(activeThread.id);
            else ctx.scheduleCursorThreadSave(activeThread.id);
            setTransientStatus("Stopped");
          }
        } catch (reason) {
          setError(friendlyError(reason));
          throw reason;
        } finally {
          if (announcedTurnId) clearProviderStopIntent(activeThread.id, announcedTurnId);
        }
      } else if (pendingCancelled) {
        setStatus("Stopping");
      } else {
        const message = "This provider start has no confirmed turn or owned startup identity. Its cutoff could not be confirmed; reopen its current conversation before retrying Stop.";
        setError(message);
        throw new Error(message);
      }
      return;
    }
    const localProvider = isClaudeThread(activeThread) || isCursorThread(activeThread);
    const cursorStopOwner = isCursorThread(activeThread) ? cursorTurnOwner(activeThread.id, turnId) : undefined;
    if (localProvider) markProviderStopIntent(activeThread.id, turnId);
    try {
      if (isClaudeThread(activeThread)) await killClaudeTurn(activeThread.id, { turnId });
      else if (isCursorThread(activeThread)) await killCursorTurn(activeThread.id, { turnId, startRequestId: cursorStopOwner?.startRequestId });
      else await rpc("turn/interrupt", { threadId: activeThread.id, turnId });
      const stopped = sealStoppedTurn(activeThread.id, turnId);
      if (isClaudeThread(activeThread)) ctx.scheduleClaudeThreadSave(activeThread.id);
      else if (isCursorThread(activeThread)) ctx.scheduleCursorThreadSave(activeThread.id);
      if (localProvider) clearProviderStopIntent(activeThread.id, turnId);
      if (stopped && currentContext().activeThread?.id === activeThread.id) {
        setStartingDraftTurn(false);
        setTransientStatus("Stopped");
      }
    } catch (reason) {
      if (localProvider) clearProviderStopIntent(activeThread.id, turnId);
      if (cursorStopOwner && cursorTurnOwner(activeThread.id) !== cursorStopOwner) return;
      setError(friendlyError(reason));
      throw reason;
    }
  };

  const stopTurn = async (draftAttemptId?: string) => {
    const ctx = currentContext();
    if (!draftAttemptId) return stopTurnForContext(ctx);
    if (ctx.activeThread || ctx.activeFirstPromptIdRef?.current !== draftAttemptId || !firstPromptAttempts.has(draftAttemptId)) {
      throw new HostReadError("stale_target", "The selected draft is no longer starting.");
    }
    // A synchronous claim can precede the first render of its Stop button.
    return stopTurnForContext({ ...ctx, running: true });
  };
  const stopThreadTurn = (ctx: TurnRunnerContext, expected: RemoteStopSnapshot) => stopTurnForContext(ctx, expected);
  const getThreadStopTarget = (threadId: string): RemoteStopSnapshot => {
    const store = useTaskStore.getState();
    const task = store.tasks[threadId];
    const start = localStartRequests.get(threadId);
    const workflow = store.workflowOwners[threadId];
    return { threadId, turnId: task?.activeTurnId,
      startRequestId: start?.runStartedAt === task?.agentRunStartedAt ? start?.startRequestId : undefined,
      agentRunId: task?.agentRunId, runStartedAt: task?.agentRunStartedAt,
      parentRunId: store.parentRuns[threadId]?.id, workflowId: workflow?.workflowId, workflowRunId: workflow?.runId,
      ...(() => { const owner = remoteEngineOwner(threadId, store.parentRuns[threadId]?.id, workflow?.runId) ?? remoteStartOwner(threadId); return owner ? { ownerHandle: owner.ownerHandle, ownerRunId: owner.runId } : {}; })() };
  };
  const waitForThreadStopTarget = async (threadId: string): Promise<void> => {
    // Join only owner admission, never provider preparation/input. Both success
    // and failure resolve this gate, without polling or an extra native call.
    await remoteStartAdmissions.get(threadId);
  };
  const continueParentTo = async (ctx: TurnRunnerContext, request: { parentRunId: string; notice: string; progress: string; wokenQuestions: string[] }): Promise<RemoteWorkResult> => {
    const id = ctx.activeThread?.id, delivery = ctx.remoteDelivery;
    if (!id || !delivery) throw new HostReadError("unsupported", "An explicit parent target is required.");
    const run = useTaskStore.getState().parentRuns[id];
    if (run?.id !== request.parentRunId || run.phase !== "paused") throw new HostReadError("stale_target", "This parent run is no longer paused.");
    await resumeParentTurn({ threadId: id, notice: request.notice, progress: request.progress, wokenQuestions: request.wokenQuestions, explicit: true, deliveryContext: ctx });
    return delivery.result();
  };
  const pumpRemoteQueue = (threadId: string) => { void pumpQueuedThread(threadId); };

  const commands: TurnRunnerCommands = {
    sendPromptTo, steerThread, queuePromptTo, stopThreadTurn, getThreadStopTarget, waitForThreadStopTarget, pumpRemoteQueue, continueParentTo,
    beginFirstPrompt, finishFirstPrompt,
    sendMessage, answerQuestions, steerMessage, steerQueuedMessage, retryQueuedMessage, removeQueuedMessage, beginEditQueuedMessage, finishEditQueuedMessage,
    scheduleMessage, rescheduleQueuedMessage, queueTimedMessageNow,
    beginEditNewThreadPrompt, finishEditNewThreadPrompt, rescheduleNewThreadPrompt, sendNewThreadPromptNow, removeNewThreadPrompt,
    stopTurn, resumeParentTurn, hasParentRunDelivery, parentRunFolderBusy, getSubagentPreparationLockedReason,
  };
  return { commands, subscribe, getSnapshot: () => snapshot, update, start, forgetQueuedDeliveries };
}
