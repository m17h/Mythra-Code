import { type EntityOf, selectDesk, selectUsage } from "@mythra/client";
import { useEffect, useMemo } from "react";
import { useClient, useDesk, useSelector } from "./hooks.ts";

/** The frame's live facts: the Inbox count, agents at work, usage today. */

type DeskEntry = EntityOf<"deskEntry">;

/**
 * What waits on you: the Desk's "needs you" bucket. Only a thread's own agent can be here; a
 * sub-agent's requests go to its parent agent (decisions/0006), so entries carrying a parent are
 * left out even if an engine sent one.
 */
export function needsYou(entries: readonly DeskEntry[]): DeskEntry[] {
  return entries.filter((e) => e.bucket === 1 && !e.parentThreadId);
}

export function useInbox() {
  const { entries, status } = useDesk();
  const needs = useMemo(() => needsYou(entries), [entries]);
  return { entries, needs, status };
}

/** Desk entries by thread, for the sidebar's glyphs. */
export function useDeskByThread(): ReadonlyMap<string, DeskEntry[]> {
  const entries = useSelector(selectDesk);
  return useMemo(() => {
    const by = new Map<string, DeskEntry[]>();
    for (const e of entries) {
      if (!e.threadId || e.parentThreadId) continue;
      const list = by.get(e.threadId);
      if (list) list.push(e);
      else by.set(e.threadId, [e]);
    }
    return by;
  }, [entries]);
}

const AT_WORK = new Set([
  "awaitingLaunchApproval",
  "queued",
  "starting",
  "running",
  "waitingChildren",
  "blocked",
]);

/** Sub-agents working, waiting or queued, as far as this client has them (the Agents count). */
export function useAgentsAtWork(): number {
  const tasks = useSelector((s) => s.entities.childTask);
  return useMemo(() => [...tasks.values()].filter((t) => AT_WORK.has(t.status)).length, [tasks]);
}

/** Today's estimated spend, or null while unknown. */
export function useUsageToday(): number | null {
  const client = useClient();
  useEffect(() => client.subscribe("usage").unsubscribe, [client]);
  const usage = useSelector(selectUsage);
  return usage.summary?.today.estimatedCostUsd ?? null;
}
