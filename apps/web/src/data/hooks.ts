import {
  type ClientState,
  type EntityOf,
  type MythraClient,
  selectConnection,
  selectDesk,
  selectEngineStatus,
  selectRequests,
  selectThread,
  selectThreadItems,
  selectTopic,
  topicKey,
} from "@mythra/client";
import type { ProjectId, ThreadId } from "@mythra/protocol";
import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

export const EngineContext = createContext<MythraClient | null>(null);

export function useClient() {
  const client = useContext(EngineContext);
  if (!client) throw new Error("Missing engine client");
  return client;
}

// Select immutable store values directly. @mythra/client owns subscription sharing,
// watermarks, ordered text appends, and replacement on resnapshot.
export function useSelector<T>(select: (state: ClientState) => T): T {
  const { store } = useClient();
  return useSyncExternalStore(store.subscribe, () => select(store.getSnapshot()));
}

function useTopic(topic: "engine" | "projects" | "desk" | "providers") {
  const client = useClient();
  useEffect(() => client.subscribe(topic).unsubscribe, [client, topic]);
  return useSelector((s) => selectTopic(s, topic));
}

export function useConnection() {
  const client = useClient();
  const status = useTopic("engine");
  const connection = useSelector(selectConnection);
  const engine = useSelector(selectEngineStatus);
  const notice = useSelector((s) => s.lastNotice);
  return { connection, status, engine, notice, reconnect: client.reconnect };
}

export function useProjects() {
  const status = useTopic("projects");
  const projects = useSelector((s) => s.entities.project);
  return { status, projects };
}

export function useDesk() {
  const status = useTopic("desk");
  const entries = useSelector(selectDesk);
  return { status, entries };
}

export function useProviders() {
  const status = useTopic("providers");
  const providers = useSelector((s) => s.entities.provider);
  return { status, providers };
}

export function useThreadStatus(threadId: ThreadId) {
  const client = useClient();
  const key = topicKey({ topic: "thread", threadId });
  useEffect(() => client.subscribe("thread", { threadId }).unsubscribe, [client, threadId]);
  return useSelector((s) => selectTopic(s, key));
}

/**
 * The engine said this thread can't be shown (not found, or its topic closed). Reads the thread
 * page's subscription and makes none, so the toolbar can drop the title and the thread's controls.
 */
export function useThreadUnavailable(threadId: string | undefined): boolean {
  return useSelector((s) => {
    if (!threadId) return false;
    // Bulk cleanup took it out of Mythra (protocol.md §5.3b), maybe from another window.
    if (selectThread(s, threadId as ThreadId)?.removedAt) return true;
    const phase = selectTopic(
      s,
      topicKey({ topic: "thread", threadId: threadId as ThreadId }),
    )?.phase;
    return phase === "error" || phase === "closed";
  });
}

export function useThread(threadId: ThreadId) {
  const status = useThreadStatus(threadId);
  const thread = useSelector((s) => selectThread(s, threadId));
  return { status, thread };
}

export function useTranscript(threadId: ThreadId) {
  const client = useClient();
  const status = useThreadStatus(threadId);
  const page = useSelector((s) => selectThreadItems(s, threadId));
  return {
    ...page,
    status,
    /** A page; with `downTo`, everything back to the message at that `seq`. */
    loadOlder: (downTo?: number) => client.loadOlderItems(threadId, undefined, downTo),
    /** Lets go of the older pages again, for a timeline that's back at the end. */
    trim: (keep: number) => client.trimItems(threadId, keep),
  };
}

export function usePendingRequests(threadId: ThreadId) {
  const status = useThreadStatus(threadId);
  const requests = useSelector((s) => selectRequests(s, threadId));
  return { status, requests };
}

// threads.list is a cursor query, not a topic. Overlay only a newer live revision. It's kept once the
// thread is closed and the store lets go of it: the list may not have been read since, and an older
// revision shows an old title and has the engine refuse what's asked of the row.
export function useLiveThreads(projectId: ProjectId, listed: readonly EntityOf<"thread">[]) {
  const live = useSelector((s) => s.entities.thread);
  const newest = useRef<ReadonlyMap<string, EntityOf<"thread">>>(new Map());
  return useMemo(() => {
    const rows = listed.map((thread) => {
      const known = newest.current.get(thread.id);
      const last = known && known.rev > thread.rev ? known : thread;
      const row = live.get(thread.id);
      return row && row.rev >= last.rev ? row : last;
    });
    newest.current = new Map(rows.map((t) => [t.id, t]));
    return rows.filter((t) => t.projectId === projectId && t.state !== "archived");
  }, [listed, live, projectId]);
}
