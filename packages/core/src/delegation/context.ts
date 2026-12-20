// What the delegation pieces share: the engine core, the agent caller, and tool errors.
// Every write to `delegated_tasks` and `parent_wakes` runs on the engine's global lane, so counts
// (fan-out, launches per run) and the one-open-wake rule are checked and written atomically.
import type { AccessLevel, ThreadId, Turn } from "@mythra/protocol";
import type { McpErrorCode } from "@mythra/protocol/mcp";
import type { EngineCore } from "../engine/core.ts";
import { LIVE_TURN_STATUSES, parseDoc } from "../engine/rows.ts";
import type { Tx } from "../engine/tx.ts";
import { commitWithDesk } from "./desk-refresh.ts";

/** The session a `/mcp` credential binds (subagents.md §2.1). */
export interface AgentCaller {
  threadId: ThreadId;
  generation: number;
  depth: number;
  maxDepth: number;
  ceiling: AccessLevel;
}

export class ToolError extends Error {
  override readonly name = "ToolError";
  readonly code: McpErrorCode;
  readonly next: string | undefined;
  readonly details: unknown;
  constructor(code: McpErrorCode, message: string, next?: string, details?: unknown) {
    super(message);
    this.code = code;
    this.next = next;
    this.details = details;
  }
}

export interface DelegationCtx {
  readonly core: EngineCore;
  /** Wakes blocking waits on these tasks (their rows just changed). */
  changed(taskIds: readonly string[]): void;
}

/**
 * Commits a lane transaction (publish after commit), refreshes the Desk entries of the threads whose
 * follow-ups or wakes it wrote, and wakes waiters on the tasks it wrote.
 */
export async function commit(ctx: DelegationCtx, tx: Tx): Promise<void> {
  if (tx.writes.length === 0 && tx.changes.length === 0) return;
  await commitWithDesk(ctx.core, tx);
  const ids = Object.keys(tx.revs)
    .filter((k) => k.startsWith("childTask:"))
    .map((k) => k.slice("childTask:".length));
  if (ids.length) ctx.changed(ids);
}

export async function activeTurn(ctx: DelegationCtx, threadId: string): Promise<Turn | null> {
  return parseDoc<Turn>(
    await ctx.core.store.get(
      `SELECT doc FROM turns WHERE thread_id = ? AND status IN ${LIVE_TURN_STATUSES}`,
      [threadId],
    ),
  );
}

/** F5: mutating tools need the thread's running turn, owned by the calling session. */
export async function requireRun(ctx: DelegationCtx, c: AgentCaller): Promise<Turn> {
  const t = await activeTurn(ctx, c.threadId);
  if (t?.status !== "running" || t.runtime.generation !== c.generation) {
    throw new ToolError(
      "parent_not_active",
      "This session has no running turn in Mythra right now.",
      "Only call this tool during your own turn.",
    );
  }
  return t;
}
