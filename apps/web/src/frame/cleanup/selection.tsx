import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import type { Checked } from "../../ui/Checkbox.tsx";

/** What edit mode has selected: whole projects (with all their threads), and threads outside them. */
export interface Picked {
  projects: ReadonlySet<string>;
  threads: ReadonlySet<string>;
}

export interface Cleanup {
  editing: boolean;
  picked: Picked;
  start(): void;
  stop(): void;
  /** A list reports the thread ids it shows for a project (the chats project's too). */
  show(projectId: string, threadIds: readonly string[]): void;
  shown(projectId: string): readonly string[];
  toggleThread(threadId: string, projectId: string): void;
  setProject(projectId: string, on: boolean): void;
  setThreads(threadIds: readonly string[], on: boolean): void;
  setAll(on: boolean, projects: readonly string[], chats: readonly string[]): void;
  /** Selected projects, and threads counting those in selected projects. */
  count: { projects: number; threads: number };
  projectChecked(projectId: string): Checked;
  threadChecked(threadId: string, projectId: string): boolean;
}

const NONE: Picked = { projects: new Set(), threads: new Set() };
const Ctx = createContext<Cleanup | null>(null);

export const groupChecked = (ids: readonly string[], has: (id: string) => boolean): Checked => {
  const n = ids.filter(has).length;
  return n === 0 ? false : n === ids.length ? true : "mixed";
};

/** The sidebar's edit mode (bulk cleanup, decisions/0010): its state, for the lists inside. */
export function CleanupProvider({ children }: { children: ReactNode }) {
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<Picked>(NONE);
  const [lists, setLists] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const show = useCallback(
    (projectId: string, ids: readonly string[]) =>
      setLists((m) => {
        const prev = m.get(projectId);
        if (prev && prev.length === ids.length && prev.every((x, i) => x === ids[i])) return m;
        return new Map(m).set(projectId, ids);
      }),
    [],
  );

  const value = useMemo<Cleanup>(() => {
    const shown = (projectId: string) => lists.get(projectId) ?? [];
    const without = (set: ReadonlySet<string>, ids: readonly string[]) => {
      const next = new Set(set);
      for (const id of ids) next.delete(id);
      return next;
    };
    let threads = picked.threads.size;
    for (const p of picked.projects) threads += shown(p).length;
    return {
      editing,
      picked,
      start: () => setEditing(true),
      stop: () => {
        setEditing(false);
        setPicked(NONE);
      },
      show,
      shown,
      toggleThread: (threadId, projectId) =>
        setPicked((p) => {
          const ts = new Set(p.threads);
          if (p.projects.has(projectId)) {
            // Unpicking one thread of a picked project keeps the project and the rest picked as threads.
            const ps = new Set(p.projects);
            ps.delete(projectId);
            for (const id of shown(projectId)) if (id !== threadId) ts.add(id);
            return { projects: ps, threads: ts };
          }
          if (ts.has(threadId)) ts.delete(threadId);
          else ts.add(threadId);
          return { projects: p.projects, threads: ts };
        }),
      setProject: (projectId, on) =>
        setPicked((p) => {
          const ps = new Set(p.projects);
          if (on) ps.add(projectId);
          else ps.delete(projectId);
          return { projects: ps, threads: without(p.threads, shown(projectId)) };
        }),
      setThreads: (ids, on) =>
        setPicked((p) => ({
          projects: p.projects,
          threads: on ? new Set([...p.threads, ...ids]) : without(p.threads, ids),
        })),
      setAll: (on, projects, chats) =>
        setPicked(on ? { projects: new Set(projects), threads: new Set(chats) } : NONE),
      count: { projects: picked.projects.size, threads },
      projectChecked: (projectId) =>
        picked.projects.has(projectId)
          ? true
          : shown(projectId).some((id) => picked.threads.has(id))
            ? "mixed"
            : false,
      threadChecked: (threadId, projectId) =>
        picked.projects.has(projectId) || picked.threads.has(threadId),
    };
  }, [editing, picked, lists, show]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCleanup(): Cleanup {
  const c = useContext(Ctx);
  if (!c) throw new Error("useCleanup outside the sidebar");
  return c;
}
