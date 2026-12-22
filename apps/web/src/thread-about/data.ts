// What a thread set and started, from the engine's thread and task topics: its follow-ups (owned
// by it), and the threads it launched and the one that launched it. Selected once per table, so a
// footnote re-renders only when they change. Its Done when is in ../done-when/data.ts.
import { type ClientState, type EntityOf, selectConnection, selectThread } from "@mythra/client";
import type { EngineCapability, TaskId, ThreadId } from "@mythra/protocol";
import { useEffect } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import type { FollowUp } from "./words.ts";

type Launch = EntityOf<"threadLaunch">;

/** Caches `compute` per table and id: the same answer, by identity, until the table changes. */
export function memoBy<T, K extends object>(compute: (table: K, id: string) => T) {
  const cache = new WeakMap<K, Map<string, T>>();
  return (table: K, id: string): T => {
    let byId = cache.get(table);
    if (!byId) {
      byId = new Map();
      cache.set(table, byId);
    }
    if (!byId.has(id)) byId.set(id, compute(table, id));
    return byId.get(id) as T;
  };
}

/** Follow-ups this thread owns, oldest first (the order they were set). */
const ownedFollowUps = memoBy((table: ClientState["entities"]["followUp"], threadId: string) =>
  [...table.values()]
    .filter((f) => f.ownerThreadId === threadId)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)),
);

const launchesOf = memoBy((table: ClientState["entities"]["threadLaunch"], threadId: string) =>
  [...table.values()]
    .filter((l) => l.launcherThreadId === threadId)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)),
);

const launchedBy = memoBy(
  (table: ClientState["entities"]["threadLaunch"], threadId: string) =>
    [...table.values()].find((l) => l.threadId === threadId) ?? null,
);

export function useFollowUps(threadId: string): readonly FollowUp[] {
  return useSelector((s) => ownedFollowUps(s.entities.followUp, threadId));
}

export function useLaunches(threadId: string): {
  launches: readonly Launch[];
  launchedBy: Launch | null;
} {
  const launches = useSelector((s) => launchesOf(s.entities.threadLaunch, threadId));
  const by = useSelector((s) => launchedBy(s.entities.threadLaunch, threadId));
  return { launches, launchedBy: by };
}

/** Subscribes the thread's task topic while mounted: its request and Done-when criteria. */
export function useTask(taskId: TaskId | undefined) {
  const client = useClient();
  useEffect(
    () => (taskId ? client.subscribe("task", { taskId }).unsubscribe : undefined),
    [client, taskId],
  );
  return useSelector((s) => (taskId ? s.entities.task.get(taskId) : undefined));
}

export function useThreadEntity(threadId: ThreadId | string) {
  return useSelector((s) => selectThread(s, threadId));
}

/** Whether the engine serves a feature (hello's capabilities). */
export function useCapability(capability: EngineCapability): boolean {
  const { hello } = useSelector(selectConnection);
  return hello?.capabilities.includes(capability) === true;
}
