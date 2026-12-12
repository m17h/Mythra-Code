import { unansweredQuestionThreadIds } from "./agentQuestionRecords";
import { useTaskStore, type ThreadTaskState } from "./taskStore";
import type { ParentRun } from "./parentRun";
import type { ActivityKind } from "./activityKinds";

/** Shared ordering and status semantics for this computer and the LAN host.
 * No history hydration, provider inspection, read receipts or selection. */
function kindFor(task: ThreadTaskState | undefined, parent: ParentRun | undefined,
  workflow: boolean, hasQuestion: boolean): ActivityKind | null {
  if (task?.approvals.length) {
    const approval = task.approvals[0];
    return approval.method === "item/tool/requestUserInput" || approval.method === "cursor/ask_question"
      || approval.method === "claude/can_use_tool" && approval.params.tool_name === "AskUserQuestion"
      || approval.method === "mcpServer/elicitation/request" ? "question" : "approval";
  }
  if (parent?.pause?.reason === "start_uncertain") return "unknown";
  if (task?.status === "error") return "failed";
  if (task?.queuedTurns.some((turn) => turn.status === "failed")) return "delivery";
  if (hasQuestion) return "question";
  if (task?.status === "starting") return "starting";
  if (task?.status === "running") return "working";
  if (parent?.phase === "paused") return "paused";
  if (parent?.phase === "waiting") return "waiting";
  if (workflow || parent) return "working";
  if (task?.status === "interrupted") return "stopped";
  if (task?.status === "completed") return task.unread ? "review" : "completed";
  return null;
}

export function activitySignals(): { threadId: string; kind: ActivityKind }[] {
  const { tasks, parentRuns, workflowOwners } = useTaskStore.getState();
  const questions = unansweredQuestionThreadIds();
  const ids = new Set([...Object.keys(tasks), ...Object.keys(parentRuns), ...Object.keys(workflowOwners), ...questions]);
  const rows: { threadId: string; kind: ActivityKind }[] = [];
  for (const threadId of ids) {
    const kind = kindFor(tasks[threadId], parentRuns[threadId], Boolean(workflowOwners[threadId]), questions.has(threadId));
    if (kind) rows.push({ threadId, kind });
  }
  return rows;
}
