import { type EntityOf, selectConnection } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { useEffect, useState } from "react";
import { useClient, useLiveThreads, useSelector } from "./hooks.ts";

interface List {
  projectId: ProjectId;
  threads: EntityOf<"thread">[];
  cursor: string | undefined;
  error?: string;
}

const empty: EntityOf<"thread">[] = [];

export function useThreads(projectId: ProjectId) {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const [list, setList] = useState<List>();
  const [query, setQuery] = useState<{
    page?: { projectId: ProjectId; cursor: string; connection: typeof connection };
  }>({});
  const [loading, setLoading] = useState(false);
  const current = list?.projectId === projectId ? list : undefined;
  const threads = useLiveThreads(projectId, current?.threads ?? empty);

  useEffect(() => {
    if (connection.phase !== "ready") return;
    let active = true;
    setLoading(true);
    const cursor =
      query.page?.projectId === projectId && query.page.connection === connection
        ? query.page.cursor
        : undefined;
    void client
      .call("threads.list", {
        projectId,
        archived: false,
        limit: 100,
        ...(cursor ? { cursor } : {}),
      })
      .then(
        (page) => {
          if (!active) return;
          if (!Array.isArray(page?.threads)) {
            setList({ projectId, threads: [], cursor: undefined, error: "Unreadable thread list" });
            setLoading(false);
            return;
          }
          setList((previous) => {
            const merged = new Map<string, EntityOf<"thread">>();
            if (cursor && previous?.projectId === projectId) {
              for (const t of previous.threads) merged.set(t.id, t);
            }
            for (const t of page.threads) merged.set(t.id, t);
            return { projectId, threads: [...merged.values()], cursor: page.cursor };
          });
          setLoading(false);
        },
        (err) => {
          if (!active) return;
          setList({ projectId, threads: [], cursor: undefined, error: String(err) });
          setLoading(false);
        },
      );
    return () => {
      active = false;
    };
  }, [client, connection, projectId, query]);

  const cursor = current?.cursor;
  return {
    threads,
    loading,
    error: current?.error,
    refresh: () => setQuery({}),
    loadMore: cursor ? () => setQuery({ page: { cursor, projectId, connection } }) : undefined,
  };
}
