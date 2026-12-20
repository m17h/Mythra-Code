// What the Inbox reads besides the Desk: the threads of entries that need you (for the request
// itself and the agent's name), kept open only while those entries are on screen.
import type { ProviderId } from "@mythra/protocol";
import { useEffect, useMemo } from "react";
import { agentName } from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { useClient, useSelector } from "../data/hooks.ts";

/** Opens the thread topic of each id (shared with any other view that has it open). */
export function useThreadTopics(threadIds: readonly string[]) {
  const client = useClient();
  const key = [...new Set(threadIds)].sort().join(",");
  useEffect(() => {
    if (!key) return;
    const subs = key.split(",").map((threadId) => client.subscribe("thread", { threadId }));
    return () => {
      for (const s of subs) s.unsubscribe();
    };
  }, [client, key]);
}

/** "Opus 5.5" for each open thread's model, by thread id; absent until the engine says. */
export function useAgentNames(threadIds: readonly string[]): ReadonlyMap<string, string> {
  const threads = useSelector((s) => s.entities.thread);
  const providers = useMemo(() => {
    const ids = new Set<string>();
    for (const id of threadIds) {
      const p = threads.get(id)?.binding.provider;
      if (p) ids.add(p);
    }
    return [...ids].sort() as ProviderId[];
  }, [threads, threadIds]);
  const models = useModels(providers);
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const id of threadIds) {
      const b = threads.get(id)?.binding;
      if (b) names.set(id, agentName(models.get(b.provider), b.model));
    }
    return names;
  }, [threads, threadIds, models]);
}
