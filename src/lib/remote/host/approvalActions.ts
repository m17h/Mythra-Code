import type { PendingApproval } from "../../../types";
import type { JsonObject } from "../../codex";
import { HostReadError } from "./scope";
export { resolveExactApproval, answerApproval as respondToHostApproval } from "../../engine/approval";

export function isQuestion(approval: PendingApproval): boolean {
  return approval.method === "item/tool/requestUserInput" || approval.method === "cursor/ask_question"
    || approval.method === "claude/can_use_tool" && approval.params.tool_name === "AskUserQuestion";
}
function cursorOption(approval: PendingApproval, kind: string): string | number | undefined {
  const rows = Array.isArray(approval.params.options) ? approval.params.options : [];
  const row = rows.find((entry) => entry && typeof entry === "object" && (entry as JsonObject).kind === kind) as JsonObject | undefined;
  return typeof row?.optionId === "string" || typeof row?.optionId === "number" ? row.optionId : undefined;
}
export function approvalPolicy(approval: PendingApproval): { canAllowOnce: boolean; canDeny: boolean; summary: string } | null {
  if (isQuestion(approval)) return null;
  switch (approval.method) {
    case "execCommandApproval": case "item/commandExecution/requestApproval":
      return { canAllowOnce: true, canDeny: true, summary: "The agent requests permission to run a command." };
    case "applyPatchApproval": case "item/fileChange/requestApproval":
      return { canAllowOnce: true, canDeny: true, summary: "The agent requests permission to change files." };
    case "claude/can_use_tool": return { canAllowOnce: true, canDeny: true, summary: "Claude requests permission to use a tool." };
    case "item/permissions/requestApproval": return { canAllowOnce: false, canDeny: true, summary: "Additional permissions can only be allowed on the other device." };
    case "cursor/request_permission": return { canAllowOnce: cursorOption(approval, "allow_once") !== undefined,
      canDeny: cursorOption(approval, "reject_once") !== undefined, summary: "Cursor requests permission to continue." };
    default: return null;
  }
}
/** Explicit method adapters; never choose allowAlways/session or permission updates. */
export function remoteApprovalResponse(approval: PendingApproval, decision: "allowOnce" | "deny"): JsonObject {
  const policy = approvalPolicy(approval);
  if (!policy || !(decision === "allowOnce" ? policy.canAllowOnce : policy.canDeny)) {
    throw new HostReadError("unsupported", "This decision must be made on the other device.");
  }
  if (approval.method === "cursor/request_permission") {
    return { outcome: { outcome: "selected", optionId: cursorOption(approval, decision === "allowOnce" ? "allow_once" : "reject_once") } };
  }
  if (approval.method === "claude/can_use_tool") {
    return decision === "deny" ? { behavior: "deny", message: "The user denied this action." }
      : { behavior: "allow", ...(approval.params.input === undefined ? {} : { updatedInput: approval.params.input }) };
  }
  if (approval.method === "item/permissions/requestApproval") {
    return { permissions: { network: { enabled: false }, fileSystem: { read: [], write: [], entries: [] } }, scope: "turn" };
  }
  const legacy = approval.method === "execCommandApproval" || approval.method === "applyPatchApproval";
  return { decision: legacy ? decision === "allowOnce" ? "approved" : "denied" : decision === "allowOnce" ? "accept" : "decline" };
}
