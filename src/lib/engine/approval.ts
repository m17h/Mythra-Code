import type { PendingApproval } from "../../types";
import { auditEvent, codexApprovalIdentity, respond, type JsonObject } from "../codex";
import { respondToClaudePermission } from "../claude";
import { respondToCursorPermission } from "../cursor";
import { friendlyError } from "../errors";
import { useTaskStore } from "../taskStore";
import { APP_TOOL_APPROVAL_METHOD, respondToAppToolApproval } from "../appTools/approval";

export interface ApprovalPorts {
  respondToSettingsProposal(approval: PendingApproval, result: JsonObject): Promise<void>;
  setError(message: string): void;
}

const answering = new WeakSet<PendingApproval>();

export function resolveExactApproval(approval: PendingApproval): void {
  const store = useTaskStore.getState();
  if (store.tasks[approval.threadId]?.approvals.includes(approval)) {
    store.resolveApproval(approval.threadId, approval.id);
  }
}

/** Reserve the exact live object before awaiting either local delivery or
 * a paired device's native receipt. An id can be reused after a restart. */
export function reserveAnswer(approval: PendingApproval): (() => void) | null {
  if (!useTaskStore.getState().tasks[approval.threadId]?.approvals.includes(approval) || answering.has(approval)) {
    return null;
  }
  answering.add(approval);
  return () => { answering.delete(approval); };
}

/** Paired clients share the reservation but still need their own grant and native write. */
export async function answerApproval(approval: PendingApproval, result: JsonObject, ports: ApprovalPorts): Promise<void> {
  const release = reserveAnswer(approval);
  if (!release) throw new Error("This request has expired or is already being answered.");
  try {
    switch (approval.method) {
      case "openkiwi/subagents/change":
        await ports.respondToSettingsProposal(approval, result);
        break;
      case APP_TOOL_APPROVAL_METHOD:
        respondToAppToolApproval(approval, result);
        break;
      case "claude/can_use_tool":
        await respondToClaudePermission(approval.threadId, String(approval.id), result);
        break;
      case "cursor/request_permission":
      case "cursor/ask_question":
        await respondToCursorPermission(approval.threadId, approval.id, result);
        break;
      default:
        await respond(approval.id, result, codexApprovalIdentity(approval));
    }
    void auditEvent("approval.resolved", { method: approval.method, responseRecorded: true }, approval.threadId).catch(() => {});
    resolveExactApproval(approval);
  } catch (reason) {
    const message = friendlyError(reason);
    if (approval.method.startsWith("openkiwi/") || /no longer|not currently running|unknown request|not found|closed/i.test(message)) {
      resolveExactApproval(approval);
    }
    ports.setError(message);
    // A retired request is gone, but its caller must never show a success receipt.
    throw new Error(message);
  } finally {
    release();
  }
}
