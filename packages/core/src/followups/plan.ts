// What a launch or `mythra_followup_create` asks for, resolved against the project's policy
// (followups.md §2, §6), and the follow-up row it becomes.
import type {
  FollowUpId,
  FollowUpPolicy,
  FollowUpWhen,
  LaunchId,
  Project,
  Thread,
} from "@mythra/protocol";
import { followUpWhenFromMcp } from "@mythra/protocol/mcp";
import { type AgentCaller, ToolError } from "../delegation/context.ts";
import { defaultCondition } from "../lifecycle/follow-up.ts";
import { CHECKS_CONDITION_SUPPORTED } from "./host.ts";
import type { FollowUpRecord } from "./records.ts";

export const launchIdFor = (commandId: string) => `lch_${commandId.slice(0, 26)}` as LaunchId;
export const followUpIdFor = (commandId: string) => `fup_${commandId.slice(0, 26)}` as FollowUpId;

export interface FollowUpPlan {
  when: FollowUpWhen;
  delayMinutes: number;
  note?: string;
}

/** Resolves the follow-up a launch or `mythra_followup_create` asks for, against the policy. */
export function planFollowUp(
  asked: { when: string; delayMinutes?: number | undefined; note?: string | undefined } | undefined,
  policy: FollowUpPolicy,
): { plan: FollowUpPlan | null; notes: string[] } {
  if (asked?.when === "none") return { plan: null, notes: [] };
  const notes: string[] = [];
  let when: FollowUpWhen;
  if (asked) {
    when = followUpWhenFromMcp(asked.when as "finished" | "after_delay" | "checks_passed");
    if (when === "checksPassed" && !CHECKS_CONDITION_SUPPORTED) {
      throw new ToolError(
        "unsupported",
        "This engine build can't follow up when checks pass yet.",
        "Use when:'finished' and run the checks yourself once it wakes you.",
      );
    }
  } else {
    const d = defaultCondition(policy.defaultWhen, CHECKS_CONDITION_SUPPORTED);
    when = d.when;
    if (d.fellBack) {
      notes.push(
        "The project's default is checks_passed, which this build can't do yet; using finished.",
      );
    }
  }
  return {
    plan: {
      when,
      delayMinutes: asked?.delayMinutes ?? policy.delayMinutes,
      ...(asked?.note ? { note: asked.note } : {}),
    },
    notes,
  };
}

/** Builds the follow-up row for a watched thread (uncommitted). */
export function buildFollowUp(o: {
  id: FollowUpId;
  commandId: string;
  digest: string;
  project: Project;
  caller: AgentCaller;
  ownerTurnId: FollowUpRecord["ownerTurnId"];
  threadId: Thread["id"];
  launchId?: LaunchId;
  plan: FollowUpPlan;
  afterTurnSeq: number;
  nowMs: number;
}): FollowUpRecord {
  const at = new Date(o.nowMs).toISOString();
  return {
    id: o.id,
    rev: 0,
    projectId: o.project.id,
    ownerThreadId: o.caller.threadId,
    ownerTurnId: o.ownerTurnId,
    threadId: o.threadId,
    ...(o.launchId ? { launchId: o.launchId } : {}),
    when: o.plan.when,
    ...(o.plan.when === "finished" ? { afterTurnSeq: o.afterTurnSeq } : {}),
    ...(o.plan.when === "afterDelay"
      ? { dueAt: new Date(o.nowMs + o.plan.delayMinutes * 60_000).toISOString() }
      : {}),
    ...(o.plan.note ? { note: o.plan.note } : {}),
    status: "waiting",
    delivery: "none",
    createdAt: at,
    commandId: o.commandId,
    digest: o.digest,
    wakeId: null,
  };
}
