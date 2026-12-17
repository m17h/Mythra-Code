import { createContext } from "react";
import type { CheckpointRecord } from "../lib/checkpoints";
import type { ThreadUsageRecord } from "../lib/usageLedger";

/** Only the local conversation supplies these. A remote transcript must
 * never match a turn against this computer's checkpoints or billing. */
export const TimelineRunReview = createContext<{
  threadId: string;
  checkpoints: readonly CheckpointRecord[];
  estimates?: ThreadUsageRecord["recentTurnEstimates"];
  busy: boolean;
  review: (checkpoint: CheckpointRecord) => void;
  open: (target: "usage" | "commit" | "pulls") => void;
  /** Forks the thread at a turn's checkpoint ("Fork thread from here"). */
  fork?: (checkpoint: CheckpointRecord) => void;
} | null>(null);
