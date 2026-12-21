// Bulk cleanup (protocol.md §5.3b, decisions/0010): take projects, threads and chats out of Mythra
// in one command. Never deletes the user's folders or files; only folders Mythra made (a thread's
// worktree, a chat's folder) go, and only after the confirm step showed what wasn't kept in them.
import { z } from "zod";
import { ErrorCode } from "../errors.ts";
import { ProjectId, ThreadId } from "../ids.ts";
import { Count, Rev } from "../primitives.ts";
import { command, none, query } from "./define.ts";

/** At most this many items in one preview or removal. */
export const CLEANUP_MAX = 1000;

/**
 * Why a thread stays: work is still going on in it or one of its sub-agents (`waiting`: a turn
 * waits on the user's answer; a turn, checks, a Run session or terminal, its worktree's setup), or
 * its checkout is quarantined or held by Git work. Removal never stops anything; the user stops or
 * answers it, then removes the thread.
 */
export const CleanupBlocked = z.enum([
  "waiting",
  "running",
  "checks",
  "run",
  "setup",
  "quarantined",
  "busy",
]);
export type CleanupBlocked = z.infer<typeof CleanupBlocked>;

/** What removing a thread deletes that wasn't kept: changes in its worktree, files in a chat. */
export const CleanupLoss = z.object({ kind: z.enum(["changes", "files"]), count: Count });
export type CleanupLoss = z.infer<typeof CleanupLoss>;

export const CleanupThread = z.object({
  id: ThreadId,
  rev: Rev,
  projectId: ProjectId,
  title: z.string(),
  state: z.enum(["open", "handedOff", "archived"]),
  /** Its sub-agent threads, which go with it. */
  subagents: Count,
  blocked: CleanupBlocked.optional(),
  loses: CleanupLoss.optional(),
});
export type CleanupThread = z.infer<typeof CleanupThread>;

export const CleanupProject = z.object({
  id: ProjectId,
  rev: Rev,
  name: z.string(),
  /** Every thread in it that isn't removed yet, archived ones included: they go with it. */
  threads: z.array(CleanupThread),
});
export type CleanupProject = z.infer<typeof CleanupProject>;

export const CleanupTarget = z.discriminatedUnion("type", [
  z.object({ type: z.literal("project"), id: ProjectId, rev: Rev }),
  /** `discard`: the user saw what it loses (`loses`) and agreed; without it such a thread stays. */
  z.object({ type: z.literal("thread"), id: ThreadId, rev: Rev, discard: z.boolean().optional() }),
]);
export type CleanupTarget = z.infer<typeof CleanupTarget>;

export const CleanupResult = z.object({
  removed: z.object({ projects: Count, threads: Count }),
  /** Every target that stays, with why; never left out. */
  notRemoved: z.array(
    z.object({
      type: z.enum(["project", "thread"]),
      id: z.union([ProjectId, ThreadId]),
      code: ErrorCode,
      reason: z.string(),
    }),
  ),
  /** Branches of removed worktrees kept because they have commits merged nowhere else. */
  keptBranches: z.array(z.string()),
  freedBytes: Count,
});
export type CleanupResult = z.infer<typeof CleanupResult>;

export const cleanupCommands = {
  "cleanup.remove": command(
    "host",
    none,
    z.object({ targets: z.array(CleanupTarget).min(1).max(CLEANUP_MAX) }),
    CleanupResult,
  ),
} as const;

export const cleanupQueries = {
  "cleanup.preview": query(
    z.object({
      projects: z.array(ProjectId).max(CLEANUP_MAX),
      threads: z.array(ThreadId).max(CLEANUP_MAX),
    }),
    z.object({
      projects: z.array(CleanupProject),
      /** Selected threads outside the selected projects. Removed or unknown ids are left out. */
      threads: z.array(CleanupThread),
    }),
  ),
} as const;
