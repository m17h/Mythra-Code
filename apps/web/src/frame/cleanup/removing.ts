import { useSyncExternalStore } from "react";

/**
 * The projects a `cleanup.remove` in progress takes out whole. The engine reports their threads
 * going one by one, then the project; the sidebar keeps their rows until the project itself goes, so
 * it leaves in one piece (projectsGlide.tsx). What stayed after all is let go, and drawn as it is.
 */
let going: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function set(next: ReadonlySet<string>) {
  going = next;
  for (const l of listeners) l();
}

/** The removal is on its way to the engine. */
export const holdProjects = (ids: readonly string[]) => set(new Set(ids));

/** It failed, or something stayed. A project that went needs no letting go: its id never returns. */
export const letProjectsGo = () => set(new Set());

export function useGoing(projectId: string): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => going.has(projectId),
  );
}
