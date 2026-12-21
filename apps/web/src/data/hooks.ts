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
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";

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
  const turns = useSelector((s) => s.entities.turn);
  const deliveryUnknown =
    thread?.hold?.reason === "deliveryUnknown" ||
    [...turns.values()].some(
      (t) => t.threadId === threadId && t.delivery === "unknown" && t.status !== "abandoned",
    );
  return { status, thread, deliveryUnknown };
}

export function useTranscript(threadId: ThreadId) {
  const client = useClient();
  const status = useThreadStatus(threadId);
  const page = useSelector((s) => selectThreadItems(s, threadId));
  return { ...page, status, loadOlder: () => client.loadOlderItems(threadId) };
}

export function usePendingRequests(threadId: ThreadId) {
  const status = useThreadStatus(threadId);
  const requests = useSelector((s) => selectRequests(s, threadId));
  return { status, requests };
}

// threads.list is a cursor query, not a topic. Overlay only a newer live revision.
export function useLiveThreads(projectId: ProjectId, listed: readonly EntityOf<"thread">[]) {
  const live = useSelector((s) => s.entities.thread);
  return useMemo(
    () =>
      listed
        .map((thread) => {
          const row = live.get(thread.id);
          return row && row.rev >= thread.rev ? row : thread;
        })
        .filter((t) => t.projectId === projectId && t.state !== "archived"),
    [listed, live, projectId],
  );
}
