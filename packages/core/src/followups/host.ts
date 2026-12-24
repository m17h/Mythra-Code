// What the follow-up pieces need from the engine's delegation service: the core, its global lane,
// and the wake planner. Every write to `follow_ups` and `thread_launches` runs on that lane, so the
// open-follow-up count and the launches-per-run count are checked and written atomically.
import type { FollowUpPolicy } from "@mythra/protocol";
import type { DelegationCtx } from "../delegation/context.ts";
import type { AgentConfigPort } from "../engine/ports.ts";

export interface FollowUpHost extends DelegationCtx {
  /** Runs `fn` on the global lane after the current task; failures are logged, never retried. */
  post(what: string, fn: () => Promise<unknown>): void;
  lane<T>(fn: () => Promise<T>): Promise<T>;
  /** Plans a wake on the owner thread (held while the engine recovers). */
  planWake(ownerThreadId: string, held: boolean): void;
  /** True until engine recovery is done: whatever fires now fires late (followups.md §4.4). */
  readonly recovering: boolean;
}

/** The built-in policy (project-config's defaults), used when no config port is wired (tests). */
const DEFAULT_FOLLOW_UP_POLICY: FollowUpPolicy = {
  agentsMayLaunch: true,
  defaultWhen: "finished",
  delayMinutes: 30,
  maxPending: 10,
};

/** A launched thread may launch threads too, up to this many hops from a thread Morgan started. */
export const MAX_LAUNCH_CHAIN = 3;

/** The most threads one run starts, whatever the project allows for sub-agents: nothing queues these. */
export const MAX_LAUNCHES_PER_RUN = 12;

/**
 * `checksPassed` is evaluated when the checks feature reports that a thread's checks settled
 * (`FollowUpService.checksSettled`, followups.md §4.3). A build without a checks runner sets this
 * false: the condition is then refused with `unsupported`.
 */
export const CHECKS_CONDITION_SUPPORTED = true;

export async function followUpPolicyFor(
  config: AgentConfigPort | undefined,
  projectId: string,
): Promise<FollowUpPolicy> {
  if (!config?.followUps) return DEFAULT_FOLLOW_UP_POLICY;
  try {
    return await config.followUps(projectId);
  } catch {
    // An unreadable config never widens anything: no launches until it reads again.
    return { ...DEFAULT_FOLLOW_UP_POLICY, agentsMayLaunch: false };
  }
}
