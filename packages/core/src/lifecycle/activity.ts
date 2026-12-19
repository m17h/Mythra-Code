// Thread activity, derived by the engine and never by clients (lifecycle.md §11). First match wins.
import type { ThreadActivity, TurnStatus } from "@mythra/protocol";

export interface ActivityInput {
  readonly activeTurn: TurnStatus | null;
  readonly openRequest: boolean;
  readonly childAwaitingLaunchApproval: boolean;
  readonly threadHold: boolean;
  readonly headQueueEntryHeld: boolean;
  readonly liveCheckRun: boolean;
  readonly activeChildren: boolean;
}

export function deriveActivity(i: ActivityInput): ThreadActivity {
  if (i.activeTurn === "unresolved") return "unresolved";
  if (i.openRequest || i.childAwaitingLaunchApproval) return "waitingOnYou";
  if (i.threadHold || i.headQueueEntryHeld) return "held";
  if (
    i.activeTurn === "stopping" ||
    i.activeTurn === "running" ||
    i.activeTurn === "starting" ||
    i.activeTurn === "queued"
  ) {
    return i.activeTurn;
  }
  if (i.liveCheckRun) return "checking";
  if (i.activeChildren) return "waitingChildren";
  return "idle";
}
