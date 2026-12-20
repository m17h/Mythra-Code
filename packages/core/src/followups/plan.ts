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
import type { Store } from "../store/store.ts";
import { CHECKS_CONDITION_SUPPORTED } from "./host.ts";
import type { FollowUpRecord } from "./records.ts";

export const launchIdFor = (commandId: string) => `lch_${commandId.slice(0, 26)}` as LaunchId;
export const followUpIdFor = (commandId: string) => `fup_${commandId.slice(0, 26)}` as FollowUpId;

export interface FollowUpPlan {
  when: FollowUpWhen;
  delayMinutes: number;
  note?: string;
}

/**
 * Resolves the follow-up a launch or `mythra_followup_create` asks for, against the policy.
 * `checksAvailable`: the project has approved checks Mythra can run (`projectRunsChecks`); without
 * them `checks_passed`, asked for or the project's default, becomes `finished` with a note.
 */
export function planFollowUp(
  asked: { when: string; delayMinutes?: number | undefined; note?: string | undefined } | undefined,
  policy: FollowUpPolicy,
  checksAvailable: boolean,
): { plan: FollowUpPlan | null; notes: string[] } {
  if (asked?.when === "none") return { plan: null, notes: [] };
  const notes: string[] = [];
  const wanted = asked
    ? followUpWhenFromMcp(asked.when as "finished" | "after_delay" | "checks_passed")
    : policy.defaultWhen;
  if (wanted === "checksPassed" && !CHECKS_CONDITION_SUPPORTED) {
    throw new ToolError(
      "unsupported",
      "This engine build can't follow up when checks pass.",
      "Use when:'finished' and run the checks yourself once it wakes you.",
    );
  }
  const d = defaultCondition(wanted, checksAvailable);
  if (d.fellBack) {
    const who = asked ? "You asked for" : "The project's default is";
    notes.push(
      `${who} checks_passed, but this project has no checks Mythra can run (approved checks ` +
        "in a trusted Git project), so it follows up when the thread finishes instead.",
    );
  }
  return {
    plan: {
      when: d.when,
      delayMinutes: asked?.delayMinutes ?? policy.delayMinutes,
      ...(asked?.note ? { note: asked.note } : {}),
    },
    notes,
  };
}

/**
 * Whether the project can run checks at all: trusted, a Git repository, and at least one approved
 * candidate check (check-plan.ts K1's guards that don't depend on the moment).
 */
export async function projectRunsChecks(store: Store, project: Project): Promise<boolean> {
  if (!project.trusted || project.kind !== "git") return false;
  const r = await store.get(
    `SELECT 1 AS x FROM check_definitions WHERE project_id = ? AND state = 'approved'
       AND json_extract(doc, '$.kind') = 'candidate' LIMIT 1`,
    [project.id],
  );
  return r !== undefined;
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
