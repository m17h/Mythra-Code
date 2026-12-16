import { runtimeThreadState } from "../codex";
import { getProviderBillingChoices } from "../providerAuth";
import { hasRemoteWork, remoteThreadOwner } from "../remote/host/engineOwners";
import { isRemoteStateFenced } from "../storage";
import { useTaskStore } from "../taskStore";
import { normalizeWorkflow, type WorkflowDefinition, type WorkflowRunRecord } from "../workflows";
import { sameAutomationPath, type AutomationRegistry } from "./automationDriver";
import { tauriEngineHost } from "./host";
import { getThreadRegistry } from "./threadRegistry";
import { turnDispatchPending } from "./turnDispatch";

const renderer = crypto.randomUUID();
export const WORKFLOW_RECOVERY_BLOCKED = "Mythra Code could not confirm a safe point to continue. Automatic runs are paused. Inspect the conversation and project before enabling this workflow again.";

/** Only a local chain of completed, first-attempt commands can cross a reload.
 * No model start, remote grant, retry, skipped step or manual input is replayed. */
export function atCommandBoundary(run: WorkflowRunRecord): boolean {
  return run.status === "running" && !run.remote && !run.stopRequestedAt && run.source !== "manual"
    && Boolean(run.threadId && run.variables) && run.currentStep > 0 && run.currentStep < run.stepCount
    && Array.isArray(run.steps) && run.steps.length === run.stepCount && run.steps.every((step, index) =>
      step.type === "command" && (index < run.currentStep
        ? step.status === "completed" && step.attempts === 1 && Boolean(step.finishedAt)
        : step.status === "pending" && step.attempts === 0));
}

export function eligibleForBoundary(workflow: WorkflowDefinition, run: WorkflowRunRecord): boolean {
  return atCommandBoundary(run) && workflow.enabled && workflow.id === run.workflowId
    && workflow.trigger.type === run.source && workflow.projectId === run.projectId && !workflow.unconfirmedThreadId
    && workflow.run.provider !== "claude" && workflow.run.provider !== "cursor"
    && Boolean(workflow.savedProjectPath && sameAutomationPath(run.variables?.projectPath, workflow.savedProjectPath))
    && workflow.steps.length === run.stepCount && workflow.steps.every((step, index) =>
      step.type === "command" && step.id === run.steps?.[index]?.stepId);
}

export function boundaryThreadAvailable(run: WorkflowRunRecord, registry?: AutomationRegistry): boolean {
  const id = run.threadId;
  const path = run.variables?.projectPath;
  if (!id || !path || !sameAutomationPath(registry?.getThreadProjectPath?.(id), path)
    || registry?.getThreadWorktree?.(id) || getThreadRegistry().getState().archivedThreads.some((thread) => thread.id === id)
    || hasRemoteWork(id) || remoteThreadOwner(id) || turnDispatchPending(id)
    || ["kiwi.workflows", "kiwi.workflowRuns", "kiwi.projects", "kiwi.threadProjects"]
      .some(isRemoteStateFenced)) return false;
  const store = useTaskStore.getState();
  const task = store.tasks[id];
  const owner = store.workflowOwners[id];
  return (!owner || owner.runId === run.id && owner.workflowId === run.workflowId)
    && !task?.activeTurnId && !task?.lastCompletedTurnId && !task?.queuedTurns?.length
    && task?.status !== "starting" && task?.status !== "running" && !task?.approvals.length
    && !store.parentRuns[id] && (!task?.workspacePath || sameAutomationPath(task.workspacePath, path));
}

/** Sort object keys so SQLite JSON round trips preserve the same fingerprint.
 * Only the digest leaves the renderer. This is an equality check, not a grant. */
export async function boundaryDigest(workflow: WorkflowDefinition, run: WorkflowRunRecord): Promise<string | undefined> {
  if (!run.threadId) return;
  const [runtime, billing] = await Promise.all([
    runtimeThreadState(run.threadId), getProviderBillingChoices(),
  ]);
  if (!runtime.loaded || runtime.busy !== false || !runtime.instance
    || billing.openaiChanging !== false || billing.claudeChanging !== false || billing.openrouterChanging !== false || billing.openaiCustomChanging !== false
    || ![billing.openaiGeneration, billing.claudeGeneration, billing.openrouterGeneration, billing.openaiCustomGeneration].every(Number.isSafeInteger)) return;
  const serialized = JSON.stringify({ workflow: normalizeWorkflow(workflow), run, runtime: runtime.instance, billing }, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])) : value);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function workflowBoundary(action: "offer" | "advance" | "resume" | "cancel" | "pending", run: WorkflowRunRecord, digest = "") {
  return tauriEngineHost.invoke<boolean>("workflow_step_boundary", {
    action, runId: run.id, step: run.currentStep, renderer, digest,
  });
}
