import type { Account } from "../../types";
import { childAgentPolicyForThread } from "../childAgents";
import { childAgentPolicyForSession } from "../childAgentSessions";
import { getClaudeRuntimeStatus } from "../claude";
import { hasOpenAiCustomKey, hasOpenRouterKey, rpc } from "../codex";
import { getCursorRuntimeStatus } from "../cursor";
import { listLMStudioModels } from "../lmStudio";
import { parentAuthKey, parentExecutionDifference, type ParentExecution, type ParentRun } from "../parentRun";
import { normalizedProjectPath } from "../paths";
import { providerAuthGeneration } from "../providerAuth";
import { modelForProvider, providerFromThread } from "../threadProvider";
import { settingsForThreadSubagents, sanitizeSubagentEngine } from "../threadSubagentSettings";
import { resolveProjectSettings, resolveReasoningEffort } from "./providerSettings";
import type { ThreadRegistry } from "./threadRegistry";
import type { createWorkspaces } from "./workspaces";

export function createParentExecution(workspaces: ReturnType<typeof createWorkspaces>, threads: ThreadRegistry) {
  /** Resolve only this root's choices, including edits made during preparation. */
  const parentExecutionFor = (run: ParentRun, authKey = run.execution.authKey): ParentExecution | null => {
    const threadId = run.rootThreadId;
    const state = threads.getState();
    const prefs = workspaces.getSnapshot();
    const known = state.knownThreads[threadId];
    const logicalPath = state.threadProjects[threadId];
    if (!known || !logicalPath || state.archivedThreads.some((thread) => thread.id === threadId)) return null;
    const workspace = workspaces.workspaceForThread(threadId);
    if (!workspace) return null;
    const appSettings = prefs.settings;
    const projectResolved = resolveProjectSettings(appSettings, workspace);
    const threadSettings = settingsForThreadSubagents(projectResolved, threadId, prefs.threadSubagentSettings);
    const provider = providerFromThread(known, projectResolved.provider);
    const remembered = state.threadReasoning[threadId];
    const policies = prefs.childAgentPolicies;
    const storedPolicy = childAgentPolicyForThread(policies, threadId);
    const policy = storedPolicy && childAgentPolicyForSession(policies, storedPolicy.sessionId);
    // A staged crew edit belongs to an explicitly authorized next prompt.
    if (!policy || policy.rootThreadId !== threadId || storedPolicy?.pendingRecapture || policy.pendingRecapture) return null;
    const tree = state.threadWorktrees[threadId];
    if (tree && (tree.threadId !== threadId || tree.projectId !== workspace.id
      || normalizedProjectPath(tree.projectPath) !== normalizedProjectPath(logicalPath)
      || !tree.path.trim() || tree.status === "missing" || tree.status === "removed")) return null;
    const executionPath = tree?.path ?? logicalPath;
    return {
      provider,
      model: modelForProvider(provider, state.threadModels[threadId] ?? projectResolved.model),
      reasoningEffort: resolveReasoningEffort(provider, remembered?.reasoningEffort, projectResolved),
      // The composer normalizes stored ultra to max and disables the old flag.
      // A scheduled ultra capture therefore fails closed rather than changing it.
      ultra: false,
      serviceTier: projectResolved.serviceTier,
      permission: projectResolved.permission,
      engine: sanitizeSubagentEngine(threadSettings.subagentEngine),
      subagentsEnabled: threadSettings.subagentsEnabled,
      executionPath: normalizedProjectPath(executionPath) === normalizedProjectPath(run.execution.executionPath) ? run.execution.executionPath : executionPath,
      sessionId: policy.sessionId,
      policyCapturedAt: policy.capturedAt,
      endpoint: provider === "lmstudio" ? appSettings.lmStudioBaseUrl : provider === "openai_custom" ? appSettings.openaiCustomBaseUrl : "",
      authKey,
      authGeneration: providerAuthGeneration(provider),
    };
  };
  // Fresh account identity is probed before reservation. This synchronous part
  // runs again at preparation boundaries, including immediately before dispatch.
  const parentExecutionCurrent = (run: ParentRun): string | null => parentExecutionDifference(run.execution, parentExecutionFor(run));

  /**
   * Compare a run's captured identity against this root's own current state,
   * never the visible thread's, using a fresh provider read rather than a
   * cached status. Null means nothing changed that this app can observe.
   */
  const probeParentExecution = async (run: ParentRun): Promise<string | null> => {
    const difference = parentExecutionCurrent(run);
    if (difference) return difference;
    const captured = run.execution;
    const authKey = captured.provider === "claude" ? parentAuthKey({ provider: "claude", claude: await getClaudeRuntimeStatus() })
      : captured.provider === "cursor" ? parentAuthKey({ provider: "cursor", cursor: await getCursorRuntimeStatus() })
        : captured.provider === "openai" ? parentAuthKey({ provider: "openai", account: (await rpc<{ account?: Account | null }>("account/read", { refreshToken: false })).account })
          : captured.provider === "openrouter" ? parentAuthKey({ provider: "openrouter", ready: await hasOpenRouterKey() })
          : captured.provider === "openai_custom" ? parentAuthKey({ provider: "openai_custom", ready: await hasOpenAiCustomKey() })
            : parentAuthKey({ provider: "lmstudio", ready: (await listLMStudioModels(captured.endpoint)).some((model) => model.id === captured.model) });
    // Resolve after the status read: another thread's picker and any state
    // captured by the render that began the probe have no authority here.
    return parentExecutionDifference(captured, parentExecutionFor(run, authKey));
  };

  return { parentExecutionCurrent, probeParentExecution };
}
