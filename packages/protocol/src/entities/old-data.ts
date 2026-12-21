// The 1.x import (PLAN M7.1, decisions/0010): what came over from Mythra Code 1.x, what didn't and
// why. One per host, on the `oldData` topic (protocol.md §5.3c).
import { z } from "zod";
import { HostId } from "../ids.ts";
import { Count, Iso } from "../primitives.ts";

/** Why something in 1.x didn't come over. */
export const OldDataSkipReason = z.enum([
  /** A sub-agent's thread; 1.x showed it inside its parent. */
  "subagent",
  /** It ran in a folder that isn't one of 1.x's projects. */
  "noProject",
  /** 1.x's record of it couldn't be read. */
  "unreadable",
  /** The user removed it from Mythra after an earlier import (§5.3b): it never comes back. */
  "removed",
  /** Its project was removed from Mythra. */
  "projectRemoved",
]);
export type OldDataSkipReason = z.infer<typeof OldDataSkipReason>;

/** What 1.x had that never comes over (PLAN.md §4), counted where 1.x kept a list. */
export const OldDataLeftBehind = z.enum([
  "schedules",
  "workflows",
  "checkpoints",
  "worktrees",
  "runCommands",
  "customAgents",
  "queuedMessages",
  "drafts",
]);
export type OldDataLeftBehind = z.infer<typeof OldDataLeftBehind>;

export const OldDataCounts = z.object({ projects: Count, chats: Count, threads: Count });
export type OldDataCounts = z.infer<typeof OldDataCounts>;

export const OldDataRun = z.object({
  startedAt: Iso,
  endedAt: Iso.nullable(),
  /** `interrupted`: the engine stopped during it; what it wrote stays, the rest waits for a run. */
  outcome: z.enum(["running", "done", "failed", "interrupted"]),
  /** Why it failed, in words. */
  error: z.string().nullable(),
  /** What this run brought in. */
  added: OldDataCounts,
  skipped: z.array(
    z.object({
      kind: z.enum(["project", "chat", "thread"]),
      reason: OldDataSkipReason,
      count: Count,
    }),
  ),
  /** Threads that came over without their messages: 1.x left that history with Codex. */
  withoutHistory: Count,
  /** Threads whose 1.x history couldn't be read; they came over with a note saying so. */
  historyUnreadable: Count,
  leftBehind: z.array(z.object({ what: OldDataLeftBehind, count: Count })),
});
export type OldDataRun = z.infer<typeof OldDataRun>;

export const OldDataStatus = z.object({
  hostId: HostId,
  /** Where 1.x keeps its data on this computer. */
  folder: z.string(),
  /** 1.x's database is there. */
  found: z.boolean(),
  /** An import is going on now. */
  running: z.boolean(),
  /** Everything imported so far that is still in Mythra (removed items aren't counted). */
  imported: OldDataCounts,
  /** The last import, or null before the first. */
  lastRun: OldDataRun.nullable(),
});
export type OldDataStatus = z.infer<typeof OldDataStatus>;
