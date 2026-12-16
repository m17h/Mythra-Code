import type { ApprovalPorts } from "./approval";
import type { RendererBindings } from "../../App";
import type { Thread } from "../../types";
import type { HostContextSources, HostParityActions, HostRowActions, StopActionSources, ThreadLifecycleSources } from "../remote/host";
import { HostReadError } from "../remote/host/scope";
import { hostProviderCatalog, hostWorkspaceGit, refreshHostWorkspaceGit, selectedHostWorkspaceGit, synthesizedArchivedThread } from "../remote/hostSources";
import { createHostParity } from "../remote/hostParity";
import { useRemoteDevices } from "../remote/devices";
import { normalizedProjectPath } from "../paths";
import { useTaskStore } from "../taskStore";
import { readWorkspaceGitInfo } from "../worktrees";
import { childAgentPolicyForThread } from "../childAgents";
import { isActiveAgentRecord } from "../subAgentActivity";
import { loadClaudeTranscript } from "../claude";
import { loadCursorTranscript } from "../cursor";
import { isClaudeThread, isCursorThread, providerFromThread } from "../threadProvider";
import { releaseChildAgentSessions } from "../childAgentSessions";
import { cancelQueuedForChild, forgetChildMailbox } from "../childAgentMailbox";
import { forgetSubagentCapabilities } from "../threadCapabilities";
import { forgetRuntimePerformanceProvider, registerRuntimePerformanceProvider } from "../runtimePerformanceBridge";
import { forgetTurnContext } from "../turnContextReceipts";
import { forgetAttachmentDraft } from "../attachmentDrafts";
import { forgetQuestionRecords } from "../agentQuestionRecords";
import { sidebarThread } from "../threadList";
import { rpc } from "../codex";
import { searchLocalTranscripts, threadSearchParams, threadsForWorkspace, type ThreadSearchResponse } from "../threadSearch";

/** One set of live workspace ports, regardless of whether LAN sharing is on.
 * Only startHosting loads the bridge and acquires a native device lease. */
export function createRendererPorts(bindings: RendererBindings) {
  const {
    remoteHostLive: live,
    codexRuntime, workspaceRegistry, archivedThreadsRef, archivingThreadIdsRef,
    childAgentLinksRef, childAgentPoliciesRef, childThreadLinksRef,
    cursorSessionIdsRef, deletedThreadIdsRef, hostGitCacheRef, hostRowReservationsRef,
    knownThreadsRef, nativeAgentLinksRef,
    remoteHostRef, rootCutoffIntentRef, threadModelsRef,
    threadProjectBindingsRef, threadReasoningRef, threadRenameWritesRef, threadSubagentSettingsRef,
    threadWorktreesRef, turnRunnerContextRef, turnRunnerRef, workflowsRef,
    hostLeaseGeneration, reportHostReadiness, watchThreadNameSaves, executionPathFor,
    setThreadAvailabilityRevision, invalidatePendingThreadSelection,
    waitForThreadPreparation, setThreads, setActiveThread, setAttachmentDrafts,
    markThreadNameSaved, forgetQueuedDeliveries,
  } = bindings;
  const getRunner = () => {
    const runner = turnRunnerRef.current;
    if (!runner) throw new HostReadError("host_unavailable", "Mythra Code is still starting.");
    return runner;
  };
  const archivedRecord = (threadId: string) => archivedThreadsRef.current.find((record) => record.id === threadId);
  const projectIdForPath = (path: string) => workspaceRegistry.workspaceForPath(path)?.id ?? null;
  // Live getters and bookkeeping only. Nothing here selects a thread or
  // changes what the user of this device is looking at.
  const sources: HostContextSources = {
    getWorkspaces: workspaceRegistry.getWorkspaces,
    getKnownThreads: () => knownThreadsRef.current ?? {},
    getBindings: () => threadProjectBindingsRef.current ?? {},
    getOwnershipLinks: () => childThreadLinksRef.current,
    getArchivedThreadIds: () => new Set(archivedThreadsRef.current.map((record) => record.id)),
    getArchivedThreads: () => archivedThreadsRef.current.map(synthesizedArchivedThread),
    getPinnedThreadIds: () => new Set(live.current.pinnedThreadIds),
    getUnavailableThreadIds: () => deletedThreadIdsRef.current,
    getRuntime: () => ({
      available: Boolean(live.current.runtimeStatus?.available),
      dataHome: live.current.runtimeStatus?.dataHome,
    }),
    getDefaultProvider: () => workspaceRegistry.getSettings().provider,
    watchThreadNames: () => watchThreadNameSaves(),
    getGrant: (device) => useRemoteDevices.getState().snapshot?.devices.find((entry) => entry.fingerprint === device)?.grant ?? null,
    executionPathFor,
    onCursorSession: (threadId, sessionId) => { cursorSessionIdsRef.current[threadId] = sessionId; },
    rememberThread: (thread) => live.current.rememberThread(thread),
    reconcile: async (isCurrent) => {
      const roots = new Set(Object.values(nativeAgentLinksRef.current).map((link) => link.rootThreadId));
      for (const threadId of roots) {
        if (!isCurrent()) return;
        await live.current.reconcileIdleClaudeNativeChildren(threadId);
      }
    },
    getSettings: () => workspaceRegistry.getSettings(),
    getThreadModels: () => threadModelsRef.current,
    getThreadReasoning: () => threadReasoningRef.current,
    getThreadSubagents: () => threadSubagentSettingsRef.current,
    getRuntimeModels: () => live.current.runtimeModels,
    getBaseContext: () => {
      const context = turnRunnerContextRef.current;
      if (!context) throw new HostReadError("host_unavailable", "Mythra Code is still starting.");
      return context;
    },
    getWorkspaceGitInfo: (workspaceId) => {
      if (live.current.activeProject?.id === workspaceId) return selectedHostWorkspaceGit(hostGitCacheRef.current, workspaceId, live.current.workspaceGitInfo);
      const path = workspaceRegistry.getProjects().find((project) => project.id === workspaceId)?.path;
      return path ? hostWorkspaceGit(hostGitCacheRef.current, workspaceId, () => readWorkspaceGitInfo(path)) : null;
    },
    refreshWorkspaceGitInfo: async (workspaceId) => {
      const path = workspaceRegistry.getProjects().find((project) => project.id === workspaceId)?.path;
      if (path) await refreshHostWorkspaceGit(hostGitCacheRef.current, workspaceId, () => readWorkspaceGitInfo(path),
        live.current.activeProject?.id === workspaceId ? live.current.workspaceGitInfo : undefined);
    },
    // The busy flag describes the worktree of the thread on screen.
    isWorktreeBusy: (threadId) => Boolean(threadId && threadId === live.current.activeThreadId && live.current.worktreeBusy),
    onRemoteCodexRuntimeOwned: (id, instance) => codexRuntime.own(id, instance, useTaskStore.getState().activeThreadId === id),
    getProviderCatalog: () => hostProviderCatalog({ ...live.current, ready: {
      openai: Boolean(live.current.childAgentReadiness.openAiSignedIn), claude: Boolean(live.current.childAgentReadiness.claudeReady), cursor: Boolean(live.current.childAgentReadiness.cursorReady),
      openrouter: Boolean(live.current.childAgentReadiness.openRouterReady), lmstudio: Boolean(live.current.childAgentReadiness.lmStudioReady),
      openai_custom: Boolean(live.current.childAgentReadiness.openAiCustomReady),
    } }),
    getHeaderAccountUsage: () => live.current.getHeaderAccountUsage(),
    getThreadCrew: (threadId) => {
      const policy = childAgentPolicyForThread(childAgentPoliciesRef.current, threadId);
      return policy ? { maxConcurrent: policy.pendingRecapture?.maxConcurrent ?? policy.maxConcurrent, targets: policy.pendingRecapture?.targets ?? policy.targets } : undefined;
    },
    isThreadSubagentSetupBusy: (threadId) => {
      const state = useTaskStore.getState();
      const task = state.tasks[threadId];
      if (task?.status === "starting" || task?.status === "running" || task?.queuedTurns.length
        || task?.agents.some((agent) => isActiveAgentRecord(agent.status))
        || state.parentRuns[threadId] || state.workflowOwners[threadId]) return true;
      return Object.values(childAgentLinksRef.current).some((link) => link.rootThreadId === threadId && link.childThreadId !== threadId
        && (link.activationPending === true || state.statuses[link.childThreadId] === "starting" || state.statuses[link.childThreadId] === "running"));
    },
    stageThreadCrew: (threadId) => {
      const policy = childAgentPolicyForThread(childAgentPoliciesRef.current, threadId);
      if (!policy) return "none";
      const task = useTaskStore.getState().tasks[threadId];
      if (task?.status === "starting" || task?.status === "running" || task?.queuedTurns.length || task?.agents.some((agent) => isActiveAgentRecord(agent.status))) return "busy";
      // Crews are automatic now: an older viewer's crew is never staged. The
      // switch and limit it sent are saved with the thread settings.
      return "none";
    },
    getParentObligations: (run) => live.current.parentRunObligations(run),
    getAutoPublish: (workspaceId) => {
      const config = live.current.autoPublish.configs[workspaceId];
      return { enabled: Boolean(config?.enabled), status: config?.status ?? "idle", message: config?.message ?? "Automatic publishing is off.",
        ...(config?.binding.repository ? { repository: config.binding.repository } : {}) };
    },
    getScheduledCounts: () => live.current.scheduledPromptCounts,
    getProjectActions: () => live.current.projectActions,
    getHostWorkflows: () => workflowsRef.current,
    getHostWorkflowRuns: () => live.current.workflowRuns,
    getThreadHandoffs: () => live.current.threadHandoffs,
    // Connected servers are only known for the project open on this machine.
    getHostTools: (workspaceId) => workspaceId === live.current.activeWorkspace?.id ? live.current.mcpServers : undefined,
    getAgentLifecycle: () => ({ beginAcceptance: (rootThreadId, worker) => {
      try { return live.current.beginRemoteAcceptance(rootThreadId, worker); }
      catch (reason) { throw new HostReadError("busy", reason instanceof Error ? reason.message : "This sub-agent can't be signed off right now."); }
    }, stopWorker: (rootThreadId, worker, cutoff, assertAllowed) => live.current.stopRemoteWorker(rootThreadId, worker, cutoff, assertAllowed) }),
    // The engine itself, not the screen's launch wrappers: a remote run must not navigate here.
    getWorkflowEngine: () => {
      const { runWorkflow, stopWorkflowRun } = live.current;
      if (!runWorkflow || !stopWorkflowRun) throw new HostReadError("host_unavailable", "Mythra Code is still starting.");
      return { runWorkflow, stopWorkflowRun };
    },
    getLocalSkills: () => live.current.skills,
    isLocalCommandRunning: (root, kind) => kind === "run" ? live.current.terminal.runningIn(root).running : live.current.checks.runningIn(root),
    refreshProviderCatalog: async (provider) => {
      const { refreshModels, refreshClaudeModels, refreshCursorModels, refreshOpenRouterModels, refreshOpenAiCustomModels } = live.current;
      if (provider === "claude") await refreshClaudeModels();
      else if (provider === "cursor") await refreshCursorModels();
      else if (provider === "openrouter") await refreshOpenRouterModels();
      else if (provider === "openai_custom") await refreshOpenAiCustomModels();
      else if (provider === "openai") await refreshModels();
    },
    settleRemoteCheckpoint: (id, error) => live.current.settleRemoteCheckpoint(id, error),
    getStudioReads: () => ({
      getCheckpoints: () => live.current.checkpoints,
      getCheckpointHead: (root) => live.current.checkpointHeads[normalizedProjectPath(root)],
      getThreadWorktree: (threadId) => threadWorktreesRef.current[threadId],
    }),
    getPublicSkills: () => live.current.skills.map((skill) => ({ name: skill.name, description: skill.description, enabled: skill.enabled })),
    getPublicWorkflows: (workspaceId) => live.current.workflows.filter((workflow) => workflow.enabled && (!workflow.projectId || workflow.projectId === workspaceId))
      .map((workflow) => ({ id: workflow.id, name: workflow.name, description: workflow.description })),
  };
  const stop: StopActionSources = {
    bumpRootCutoffIntent: (threadId) => { rootCutoffIntentRef.current.set(threadId, (rootCutoffIntentRef.current.get(threadId) ?? 0) + 1); },
    captureChildStopFrontier: (threadId) => live.current.captureChildStopFrontier(threadId),
    cancelChildAgentsFor: (threadId, frontier) => live.current.cancelChildAgentsFor(threadId, frontier as ReturnType<typeof live.current.captureChildStopFrontier>),
    stopWorkflow: (workflowId, runId, stopRoot) => live.current.stopWorkflowRun?.(workflowId, runId, stopRoot) ?? Promise.resolve(false),
  };
  const rows: HostRowActions = {
    archivedThread: (threadId) => {
      const record = archivedRecord(threadId);
      const workspaceId = record ? projectIdForPath(record.path) : null;
      if (!record || !workspaceId) return null;
      if (record.provider) return { thread: synthesizedArchivedThread(record), workspaceId };
      // An old record names no provider. The transcript says, exactly as local restore and delete find out.
      return (async () => {
        const local = (await loadClaudeTranscript(record.id)) ?? (await loadCursorTranscript(record.id));
        return { thread: local?.thread ?? synthesizedArchivedThread(record), workspaceId };
      })();
    },
    execute: async (op, args, operation) => {
      const workspaceId = typeof args.workspaceId === "string" ? args.workspaceId : "";
      switch (op) {
        case "projects.remove": {
          const project = workspaceRegistry.getProjects().find((entry) => entry.id === workspaceId);
          if (!project) throw new HostReadError("thread_unavailable", "This project is unavailable.");
          operation.assertAllowed();
          const issue = workspaceRegistry.removeProject(project, (id) => live.current.autoPublish.disable(id));
          if (issue) throw new HostReadError(issue.code, issue.message);
          return { state: "accepted", workspaceId };
        }
        default: throw new HostReadError("unsupported", "This action isn't available.");
      }
    },
  };
  /** Sidebar ownership for one remote row change. Native has done the provider
   * work and the saves, so `committed` only brings this device's memory and screen level. */
  const lifecycleSources: ThreadLifecycleSources = {
    evidence: (threadId) => ({
      deleted: deletedThreadIdsRef.current.has(threadId),
      archived: archivedThreadsRef.current.some((record) => record.id === threadId),
      worktree: threadWorktreesRef.current[threadId],
      worktreeBusy: live.current.activeThreadId === threadId && live.current.worktreeBusy,
      childLinks: childAgentLinksRef.current,
      nativeLinks: nativeAgentLinksRef.current,
      childStartInFlight: live.current.hasChildStartInFlight(threadId),
    }),
    reserve: (op, threadId) => {
      if (hostRowReservationsRef.current.has(threadId) || archivingThreadIdsRef.current.has(threadId)) throw new HostReadError("busy", "Another action is changing this conversation.");
      const token = Symbol(threadId);
      const removal = op === "thread.archive" || op === "thread.delete";
      hostRowReservationsRef.current.set(threadId, token);
      if (removal) {
        archivingThreadIdsRef.current.add(threadId);
        setThreadAvailabilityRevision((revision) => revision + 1);
        invalidatePendingThreadSelection(threadId);
      }
      return {
        assertOwned: () => {
          if (hostRowReservationsRef.current.get(threadId) !== token) throw new HostReadError("stale_target", "This conversation changed.");
          if (!removal && archivingThreadIdsRef.current.has(threadId)) throw new HostReadError("busy", "This conversation is being removed.");
        },
        release: () => {
          if (hostRowReservationsRef.current.get(threadId) === token) hostRowReservationsRef.current.delete(threadId);
          if (!removal) return;
          archivingThreadIdsRef.current.delete(threadId);
          setThreadAvailabilityRevision((revision) => revision + 1);
          live.current.retryChildAgentGuidance(threadId);
        },
      };
    },
    cancelTitle: (threadId) => live.current.automaticTitles.cancel(threadId),
    joinRenames: async (threadId) => { await threadRenameWritesRef.current.get(threadId)?.promise.catch(() => undefined); },
    waitPreparation: (threadId) => waitForThreadPreparation(threadId),
    flushTranscript: (threadId) => live.current.localTranscriptSaves.flush(threadId),
    cancelTranscriptSave: (threadId) => live.current.localTranscriptSaves.cancel(threadId),
    committed: async ({ op, previous, threadId, thread, history }) => {
      // The registry has already adopted all committed rows atomically
      // with the remote state fence. Keep side effects here.
      const id = previous.id, provider = providerFromThread(thread ?? previous, live.current.projectDefaultProvider);
      const releaseChildren = async (reason: string, deleted: boolean) => {
        live.current.invalidateChildAgentGuidance(id, reason);
        await live.current.cancelChildAgentsFor(id).catch(() => undefined);
        await releaseChildAgentSessions(live.current.childAgentPolicies, id, childAgentLinksRef.current, Boolean(nativeAgentLinksRef.current[id])).catch(() => undefined);
        cancelQueuedForChild(id, reason);
        if (deleted) { forgetChildMailbox(id); forgetSubagentCapabilities(id); }
      };
      const leaveThread = () => {
        if (useTaskStore.getState().activeThreadId === id) live.current.newThread();
        forgetRuntimePerformanceProvider(id);
        forgetTurnContext(id);
        forgetQueuedDeliveries(id);
        setThreads((current) => current.filter((entry) => entry.id !== id));
      };
      switch (op) {
        case "thread.rename": {
          markThreadNameSaved(id);
          const name = thread?.name ?? null;
          setThreads((entries) => entries.map((entry) => entry.id === id ? { ...entry, name } : entry));
          setActiveThread((entry) => entry?.id === id ? { ...entry, name } : entry);
          return;
        }
        case "thread.archive":
          await releaseChildren("The conversation was archived.", false);
          leaveThread();
          return;
        case "thread.delete":
          // Before any await: this ID is gone for everything from here on.
          deletedThreadIdsRef.current.add(id);
          delete cursorSessionIdsRef.current[id];
          await releaseChildren("The conversation was deleted.", true);
          leaveThread();
          forgetQuestionRecords(id);
          setAttachmentDrafts((current) => forgetAttachmentDraft(current, id));
          return;
        case "thread.restore":
          if (provider === "cursor") {
            const transcript = await loadCursorTranscript(id).catch(() => null);
            if (transcript?.cursorSessionId) cursorSessionIdsRef.current[id] = transcript.cursorSessionId;
          }
          void live.current.loadThreads(live.current.activeWorkspace);
          return;
        case "thread.fork":
          registerRuntimePerformanceProvider(threadId, provider);
          void live.current.loadThreads(live.current.activeWorkspace);
          return;
        case "thread.rollback":
          // The timeline was already replaced with the provider's history. This is the sidebar's copy.
          if (history) setActiveThread((entry) => entry?.id === id ? sidebarThread(history) : entry);
          return;
        default: return;
      }
    },
  };
  const parity: HostParityActions = createHostParity({
    getProject: (workspaceId) => workspaceRegistry.getProjects().find((project) => project.id === workspaceId) ?? null,
    updateProject: (workspaceId, change) => workspaceRegistry.setProjects((current) => current.map((project) => project.id === workspaceId ? change(project) : project)),
    getWorkflows: () => live.current.workflows,
    getPublicSkills: sources.getPublicSkills,
    stopAgent: (parent, agentId) => live.current.stopChildAgent(childAgentLinksRef.current[agentId]?.rootThreadId ?? nativeAgentLinksRef.current[agentId]?.rootThreadId ?? parent, agentId),
    getArchived: (workspaceId) => archivedThreadsRef.current.filter((record) => projectIdForPath(record.path) === workspaceId)
      .map((record) => ({ id: record.id, label: record.label, archivedAt: record.archivedAt, provider: record.provider, child: Boolean(childThreadLinksRef.current[record.id]) })),
    searchThreads: async (context, query) => {
      const workspacePath = normalizedProjectPath(context.activeWorkspace?.path ?? "");
      const bindings = threadProjectBindingsRef.current ?? {};
      const inWorkspace = (thread: Thread) => normalizedProjectPath(bindings[thread.id] || thread.cwd) === workspacePath;
      const known = Object.values(knownThreadsRef.current ?? {}).filter(inWorkspace);
      const words = query.toLowerCase();
      const found = new Map(known.filter((thread) => `${thread.name ?? ""} ${thread.preview}`.toLowerCase().includes(words)).map((thread) => [thread.id, thread]));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      try {
        if (live.current.runtimeStatus?.available) {
          const page = await rpc<ThreadSearchResponse>("thread/search", threadSearchParams(query, 50, undefined));
          for (const thread of threadsForWorkspace(page?.data ?? [], context.activeWorkspace?.path ?? "", bindings)) found.set(thread.id, thread);
        }
        const locals = known.flatMap((thread): { provider: "claude" | "cursor"; threadId: string }[] => isClaudeThread(thread) ? [{ provider: "claude", threadId: thread.id }]
          : isCursorThread(thread) ? [{ provider: "cursor", threadId: thread.id }] : []);
        const local = await searchLocalTranscripts(query, locals, controller.signal);
        for (const hit of local.hits) {
          const thread = knownThreadsRef.current?.[hit.threadId];
          if (thread) found.set(thread.id, thread);
        }
      } catch { /* Name and preview matches stand on their own. */ } finally { clearTimeout(timer); }
      return [...found.values()];
    },
    archiveThread: async (threadId) => {
      const thread = knownThreadsRef.current?.[threadId];
      if (!thread) throw new HostReadError("thread_unavailable", "A conversation is unavailable.");
      await live.current.archiveThreadRecord(thread, false, false, true);
    },
    deleteThread: async (threadId) => { await live.current.deleteThreadRecord(threadId, archivedRecord(threadId)?.label ?? "this conversation", false, true); },
    stopWorkflow: (workflowId, runId) => live.current.stopWorkflowRun?.(workflowId, runId) ?? Promise.resolve(false),
    pumpQueue: (threadId) => getRunner().pumpRemoteQueue(threadId),
    // The checks and the briefing a local handoff uses, for the thread that was asked about.
    handoffPrompt: async (context) => {
      const thread = context.activeThread;
      if (!thread) throw new HostReadError("thread_unavailable", "This conversation is unavailable.");
      const isolation = threadWorktreesRef.current[thread.id];
      if (isolation && (isolation.status === "missing" || isolation.status === "removed" || context.worktreeBusy || live.current.projectHasActiveTask(isolation.path))) {
        throw new HostReadError("busy", "The isolated worktree is busy or unavailable.");
      }
      const task = useTaskStore.getState().tasks[thread.id];
      if (task?.status === "starting" || task?.status === "running") throw new HostReadError("busy", "Stop the running task before starting a thread with another provider.");
      const { buildProviderHandoffPrompt } = await import("../providerHandoffPrompt");
      return buildProviderHandoffPrompt({
        title: thread.name || thread.preview || "Untitled task",
        sourceProvider: providerFromThread(thread, live.current.projectDefaultProvider),
        sourceModel: live.current.threadModels[thread.id] ?? context.effectiveSettings.model,
        workspaceName: context.activeWorkspace?.name ?? "Workspace",
        workspacePath: context.activeWorkspace?.path ?? thread.cwd,
        messages: task?.messages ?? [],
        activities: task?.activities,
        sourceBranch: isolation?.branch,
        sourcePath: isolation?.path,
      });
    },
  });

  function startHosting() {
    let disposed = false;
    let dispose: (() => void) | undefined;
    void import("../remote/host").then(({ createRemoteHost, createRemoteWork, createThreadRowLifecycle }) => {
      if (disposed) return;
      rows.threadLifecycle = createThreadRowLifecycle(lifecycleSources);
      sources.canArchiveThreads = () => Boolean(rows.threadLifecycle);
      sources.createWork = (lease) => { hostLeaseGeneration.current = lease.generation; reportHostReadiness(); return createRemoteWork({
        ...lease, sources, stop, rows, parity,
        getRunner,
        subscribeAuthority: (changed) => useRemoteDevices.subscribe(changed),
      }); };
      const host = createRemoteHost(sources);
      remoteHostRef.current = host;
      dispose = () => { if (remoteHostRef.current === host) remoteHostRef.current = null; host.dispose(); };
      void host.start();
    }).catch(() => {
      if (!disposed) live.current.setError("Could not connect the device host. Turn sharing off and on to try again.");
    });
    return () => {
      disposed = true;
      dispose?.();
      hostLeaseGeneration.current = null;
    };
  }

  const respondToSettingsProposal: ApprovalPorts["respondToSettingsProposal"] =
    (approval, result) => live.current.respondToSettingsProposal(approval, result);
  return {
    startHosting, getRunner, respondToSettingsProposal,
    getContext: sources.getBaseContext,
    stop,
    stopWorkflowRun: (workflowId: string, runId: string) => live.current.stopWorkflowRun?.(workflowId, runId) ?? Promise.resolve(false),
    childLink: (id: string) => childAgentLinksRef.current[id] ?? nativeAgentLinksRef.current[id],
    stopChildAgent: (root: string, id: string) => live.current.stopChildAgent(root, id),
    setError: (message: string) => live.current.setError(message),
    selectedThread: () => turnRunnerContextRef.current?.activeThread?.id,
  };
}
