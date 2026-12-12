import { applySubscribeResult, applyThreadEvent, type ThreadReplica } from "./replica";
import { createThreadStreams, peekThreadTimeline, type ThreadStreams } from "./threadStream";

type TimelineSnapshot = Pick<ThreadReplica, "messages" | "activities" | "activeTurnId" | "history">;
interface TimelineSource {
  peek(threadId: string): TimelineSnapshot;
  subscribe: ThreadStreams["subscribe"];
}

// Empty until the first reader subscribes. Multiple views of one conversation
// share the producer, the transcript pin and the last envelope.
const desktop: TimelineSource = {
  peek: peekThreadTimeline,
  subscribe: createThreadStreams({ shareTranscript: true }).subscribe,
};

/** One focused, synchronous reader. Constructing or reading it never starts a
 * subscription, so abandoned renders cannot pin conversations. */
export function createTimelineClient(threadId: string, source: TimelineSource = desktop) {
  const stream = `thread:${threadId}` as const;
  const listeners = new Set<() => void>();
  let replica: ThreadReplica | null = null;
  let snapshot: TimelineSnapshot | undefined;
  let detach: (() => void) | undefined;
  let generation = 0;

  function select({ messages, activities, activeTurnId, history }: TimelineSnapshot): TimelineSnapshot {
    if (!snapshot || snapshot.messages !== messages || snapshot.activities !== activities || snapshot.activeTurnId !== activeTurnId || snapshot.history !== history) {
      snapshot = { messages, activities, activeTurnId, history };
    }
    return snapshot;
  }

  function getSnapshot() {
    // First render and any detached interval. The subscribe snapshot below
    // closes the race with hydration or a delta flush before commit.
    return select(replica ?? source.peek(threadId));
  }

  function publish(next: ThreadReplica) {
    replica = next;
    const previous = snapshot;
    if (select(next) !== previous) for (const listener of [...listeners]) listener();
  }

  function connect() {
    // A rejected envelope invalidates the cursor. Never resume from it.
    const owner = ++generation;
    detach?.();
    detach = undefined;
    const subscription = source.subscribe(threadId, undefined, (envelope) => {
      if (generation !== owner || !replica) return;
      const result = applyThreadEvent(replica, envelope);
      if (result.status === "rejected") connect();
      else if (result.status === "applied") publish(result.state);
    });
    if (generation !== owner) return subscription.unsubscribe();
    const seeded = applySubscribeResult(null, stream, subscription.result);
    if (seeded?.status !== "applied" || seeded.state.threadId !== threadId) {
      subscription.unsubscribe();
      throw new Error("Expected a snapshot of the selected conversation.");
    }
    detach = subscription.unsubscribe;
    publish(seeded.state);
  }

  function subscribe(listener: () => void) {
    const notify = () => listener();
    listeners.add(notify);
    function release() {
      if (!listeners.delete(notify) || listeners.size) return;
      generation++;
      detach?.();
      detach = undefined;
      replica = null;
      snapshot = undefined;
    }
    if (listeners.size === 1) {
      try { connect(); } catch (error) { release(); throw error; }
    }
    return release;
  }

  return { getSnapshot, subscribe };
}
