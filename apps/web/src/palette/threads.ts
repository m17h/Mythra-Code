import { type EntityOf, type MythraClient, selectConnection } from "@mythra/client";
import { useEffect, useMemo, useState } from "react";
import { useClient, useSelector } from "../data/hooks.ts";

type Thread = EntityOf<"thread">;

/** Five pages of 200: every thread anyone keeps, with a bound on what one open can cost. */
const PAGE = 200;
const PAGES = 5;

interface Listed {
  threads: readonly Thread[];
  loading: boolean;
  /** They were read at least once, so an empty list means there are none. */
  read: boolean;
  error?: string;
}

/** The last list per engine connection, so the palette opens on it at once and refreshes behind. */
const lastListed = new WeakMap<MythraClient, readonly Thread[]>();

async function listAll(client: MythraClient): Promise<Thread[]> {
  const all = new Map<string, Thread>();
  let cursor: string | undefined;
  for (let page = 0; page < PAGES; page++) {
    const result = await client.call("threads.list", {
      archived: false,
      limit: PAGE,
      ...(cursor ? { cursor } : {}),
    });
    if (!Array.isArray(result?.threads)) throw new Error("Unreadable thread list");
    for (const t of result.threads) all.set(t.id, t);
    cursor = result.cursor;
    if (!cursor) break;
  }
  return [...all.values()];
}

/**
 * Every open thread in every project, newest activity first (`threads.list` without a project),
 * read each time the palette opens (and the Inbox does, which reads them again whenever `version`
 * changes). A newer live revision from the store wins over the listed one, so a title or state that
 * changed since shows as it is now.
 */
export function useAllThreads(active: boolean, version = 0) {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const [listed, setListed] = useState<Listed>(() => ({
    threads: lastListed.get(client) ?? [],
    loading: false,
    read: lastListed.has(client),
  }));

  useEffect(() => {
    void version;
    if (!active || connection.phase !== "ready") return;
    let current = true;
    setListed((l) => ({ threads: l.threads, read: l.read, loading: true }));
    listAll(client).then(
      (threads) => {
        if (!current) return;
        lastListed.set(client, threads);
        setListed({ threads, loading: false, read: true });
      },
      (err) => {
        if (!current) return;
        const error = err instanceof Error ? err.message : String(err);
        setListed((l) => ({ threads: l.threads, read: l.read, loading: false, error }));
      },
    );
    return () => {
      current = false;
    };
  }, [active, client, connection, version]);

  const live = useSelector((s) => s.entities.thread);
  const threads = useMemo(
    () =>
      listed.threads
        .map((t) => {
          const row = live.get(t.id);
          return row && row.rev >= t.rev ? row : t;
        })
        .filter((t) => t.state !== "archived"),
    [listed.threads, live],
  );
  return { threads, loading: listed.loading, read: listed.read, error: listed.error };
}
