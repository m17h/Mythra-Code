import { useSyncExternalStore } from "react";
import { newValue } from "../../data/value.ts";

/**
 * The projects a `cleanup.remove` in progress takes out whole. The engine reports their threads
 * going one by one, then the project; the sidebar keeps their rows until the project itself goes, so
 * it leaves in one piece (projectsGlide.tsx). What stayed after all is let go, and drawn as it is.
 */
const going = newValue<ReadonlySet<string>>(new Set());

/** The removal is on its way to the engine. */
export const holdProjects = (ids: readonly string[]) => going.set(new Set(ids));

/** It failed, or something stayed. A project that went needs no letting go: its id never returns. */
export const letProjectsGo = () => going.set(new Set());

export function useGoing(projectId: string): boolean {
  return useSyncExternalStore(going.subscribe, () => going.get().has(projectId));
}
