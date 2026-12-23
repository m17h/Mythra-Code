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
            const known = previous?.projectId === projectId ? previous.threads : empty;
            const byId = new Map(known.map((t) => [t.id, t]));
            const merged = new Map(cursor ? byId : []);
            for (const t of page.threads) {
              // Unchanged threads keep their object, and an unchanged list stays the same list, so
              // reading it again draws nothing again.
              const old = byId.get(t.id);
              merged.set(t.id, old?.rev === t.rev ? old : t);
            }
            const threads = [...merged.values()];
            const same =
              previous?.projectId === projectId &&
              !previous.error &&
              previous.cursor === page.cursor &&
              threads.length === known.length &&
              threads.every((t, i) => t === known[i]);
            return same ? previous : { projectId, threads, cursor: page.cursor };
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
