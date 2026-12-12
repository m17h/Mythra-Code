// Approval for a model that wants to start the project's Run command or
// Checks (Ask to act), or to create a pull request (Ask to act and Full
// access, because it publishes to GitHub). It is an app-owned approval card in the thread, the
// same machinery as a sub-agent settings proposal (method `openkiwi/...`),
// so it is answered only on this computer: remote viewers see it as
// host-only and cannot approve it.

import type { JsonObject } from "../codex";
import type { PendingApproval } from "../../types";
import { useTaskStore } from "../taskStore";
import { APP_TOOL_APPROVAL_METHOD } from "./tools";

export { APP_TOOL_APPROVAL_METHOD };

/** How long a start waits for the user before giving up (the relay allows 300 s). */
export const APP_TOOL_APPROVAL_TIMEOUT_MS = 240_000;

export type AppToolApprovalOutcome = "approved" | "declined" | "expired";

const waiters = new Map<string, (outcome: AppToolApprovalOutcome) => void>();
// Keep unshared screenshots out of the store, any saved records, activity and
// paired-device projections. Only the exact in-memory review card sees one.
const previewImages = new WeakMap<PendingApproval, string>();
export function approvalPreviewImage(approval: PendingApproval): string | undefined {
  return previewImages.get(approval);
}

/**
 * Show the approval card and wait for the user. Everything on the card is
 * written by Mythra Code from the saved command; the model supplies nothing.
 */
export function requestAppToolApproval(input: {
  id: string;
  threadId: string;
  title: string;
  reason: string;
  command: string;
  /** Button labels; the card defaults to Start / Don't start. */
  acceptLabel?: string;
  declineLabel?: string;
  /** What a viewer on another device is told (host-only card). */
  remoteSummary?: string;
  /** A second, separate desktop consent after the browser has closed. */
  previewPng?: string;
  /** True once the model turn that asked has ended or moved on. */
  stale?: () => boolean;
}, timeoutMs = APP_TOOL_APPROVAL_TIMEOUT_MS): Promise<AppToolApprovalOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const store = useTaskStore;
    const finish = (outcome: AppToolApprovalOutcome) => {
      if (settled) return;
      settled = true;
      previewImages.delete(approval);
      waiters.delete(input.id);
      window.clearTimeout(timer);
      unsubscribe();
      if (outcome === "expired") store.getState().resolveApproval(input.threadId, input.id);
      resolve(outcome);
    };
    waiters.set(input.id, finish);
    const approval: PendingApproval = {
      id: input.id,
      method: APP_TOOL_APPROVAL_METHOD,
      threadId: input.threadId,
      receivedAt: Date.now(),
      params: {
        title: input.title,
        reason: input.reason,
        command: input.command,
        ...(input.acceptLabel ? { acceptLabel: input.acceptLabel } : {}),
        ...(input.declineLabel ? { declineLabel: input.declineLabel } : {}),
        ...(input.remoteSummary ? { remoteSummary: input.remoteSummary } : {}),
        ...(input.previewPng ? { sharingPreview: true } : {}),
      },
    };
    if (input.previewPng) previewImages.set(approval, input.previewPng);
    store.getState().enqueueApproval(approval);
    // A stopped turn or cleared queue removes the card without an answer;
    // a card left over from a finished turn must not start anything later.
    const unsubscribe = store.subscribe((state) => {
      if (!state.tasks[input.threadId]?.approvals.some((entry) => entry.id === input.id) || input.stale?.()) finish("expired");
    });
    const timer = window.setTimeout(() => finish("expired"), timeoutMs);
  });
}

/** Route the user's answer from the approval card to the waiting tool call. */
export function respondToAppToolApproval(approval: PendingApproval, result: JsonObject): void {
  const decision = String(result.decision ?? "decline");
  waiters.get(String(approval.id))?.(decision === "accept" ? "approved" : "declined");
}
