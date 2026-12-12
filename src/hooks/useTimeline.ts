import { useMemo, useSyncExternalStore } from "react";
import { createTimelineClient } from "../lib/engine/timelineClient";

export function useTimeline(threadId: string) {
  const client = useMemo(() => createTimelineClient(threadId), [threadId]);
  const { history: page, ...timeline } = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot);
  const history = useMemo(() => page.paginated === undefined ? undefined : {
    paginated: page.paginated, loading: Boolean(page.loading), hasMore: page.hasMore, nextCursor: page.cursor ?? null,
  }, [page]);
  return { ...timeline, history };
}
