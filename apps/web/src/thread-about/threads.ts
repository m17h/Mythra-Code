// Threads a thread points at (the one that launched it, the ones it launched, its hand-off) are in
// the same project but usually not subscribed, so their titles come from `threads.list` (a query,
// safe to repeat). One shared read per project and connection, re-read once when an id it doesn't
// know turns up, so a timeline full of footnotes costs one call, not one per row.
import { type EntityOf, type MythraClient, selectConnection } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { useEffect, useSyncExternalStore } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import { useThreadsVersion } from "../frame/clock.ts";

type Thread = EntityOf<"thread">;

interface Entry {
  threads: ReadonlyMap<string, Thread>;
  loading: boolean;
  /** Ids already asked for after a read; each one triggers at most one more. */
  asked: Set<string>;
  version: number;
}

const lists = new WeakMap<object, Map<string, Entry>>();
const listeners = new Set<() => void>();
let tick = 0;
const notify = () => {
  tick++;
  for (const l of listeners) l();
};

function entry(connection: object, projectId: string): Entry {
  let byProject = lists.get(connection);
  if (!byProject) {
    byProject = new Map();
    lists.set(connection, byProject);
  }
  let e = byProject.get(projectId);
  if (!e) {
    e = { threads: new Map(), loading: false, asked: new Set(), version: -1 };
    byProject.set(projectId, e);
  }
  return e;
}

function load(client: MythraClient, e: Entry, projectId: ProjectId, version: number) {
  if (e.loading) return;
  e.loading = true;
  e.version = version;
  void client
    .call("threads.list", { projectId, limit: 200 })
    .then(
      (page) => {
        if (Array.isArray(page?.threads)) {
          e.threads = new Map(page.threads.map((t) => [t.id, t as Thread]));
        }
      },
      () => {},
    )
    .finally(() => {
      e.loading = false;
      notify();
    });
}

/**
 * The project's threads by id: the live store's copy when it's newer, else the listed one. Pass the
 * ids you need; one that isn't known yet asks the engine again (once).
 */
export function useProjectThreads(
  projectId: ProjectId | undefined,
  wanted: readonly string[],
): ReadonlyMap<string, Thread> {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const live = useSelector((s) => s.entities.thread);
  const version = useThreadsVersion();
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => tick,
  );
  const ready = connection.phase === "ready";
  const e = projectId && ready ? entry(connection, projectId) : undefined;
  const missing = wanted.filter((id) => !live.has(id) && !e?.threads.has(id));
  const key = missing.join(",");

  useEffect(() => {
    if (!e || !projectId) return;
    const fresh = key.split(",").filter((id) => id && !e.asked.has(id));
    if (e.version !== version || fresh.length) {
      for (const id of fresh) e.asked.add(id);
      load(client, e, projectId, version);
    }
  }, [client, e, projectId, key, version]);

  const out = new Map<string, Thread>();
  for (const id of wanted) {
    const row = live.get(id);
    const listed = e?.threads.get(id);
    const best = row && (!listed || row.rev >= listed.rev) ? row : listed;
    if (best) out.set(id, best);
  }
  return out;
}

/** Every listed thread of the project (for lineage lookups such as "continued in"). */
export function useListedThreads(projectId: ProjectId | undefined): readonly Thread[] {
  const connection = useSelector(selectConnection);
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => tick,
  );
  if (!projectId || connection.phase !== "ready") return [];
  return [...entry(connection, projectId).threads.values()];
}
