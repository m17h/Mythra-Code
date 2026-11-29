import { useEffect, useRef, useSyncExternalStore } from "react";
import type { StudioSection } from "./studioTabs";

/**
 * Requests to show a section inside a Tools tab (Checkpoints in Changes, the
 * worktree in Git). The tab itself is App state; the section is chosen inside
 * the dock, which loads lazily and may not be mounted yet when a deep link
 * fires. So the latest request is kept here with a nonce, and every mounted
 * dock (the local one and a remote machine's) applies each new request once.
 * Nothing here opens the dock or changes its tab.
 */
export interface StudioSectionRequest {
  section: StudioSection;
  nonce: number;
  /** When it was made: a dock mounting later only honours a recent request. */
  at: number;
}

/** A dock whose bundle was still loading when the request was made still gets it. */
const MOUNT_GRACE_MS = 5_000;

/** Where the dock remembers which Changes view (list, diff, checkpoints) was last open. */
export const CHANGES_MODE_KEY = "kiwi.changesMode";

let latest: StudioSectionRequest | null = null;
const listeners = new Set<() => void>();

export function requestStudioSection(section: StudioSection): void {
  latest = { section, nonce: (latest?.nonce ?? 0) + 1, at: Date.now() };
  for (const listener of listeners) listener();
}

/**
 * An older saved "checkpoints" tab: Changes opens on its Checkpoints view.
 * Saved as the view preference, so it holds whenever the dock first mounts.
 */
export function rememberCheckpointsView(): void {
  try { window.localStorage.setItem(CHANGES_MODE_KEY, "checkpoints"); } catch { /* private mode: Changes opens on Files */ }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const read = () => latest;

/**
 * Calls `onRequest` once for every new section request. `override` replaces
 * the app-wide store (a preview passes a fixed request); it always applies.
 */
export function useStudioSectionRequests(onRequest: (section: StudioSection, nonce: number) => void, override?: StudioSectionRequest | null): void {
  const fromStore = useSyncExternalStore(subscribe, read, read);
  const request = override !== undefined ? override : fromStore;
  const handled = useRef<number | null>(null);
  // Decided once, at mount: an old request is history, not a fresh deep link.
  if (handled.current === null) {
    handled.current = request && (override !== undefined || Date.now() - request.at < MOUNT_GRACE_MS) ? 0 : request?.nonce ?? 0;
  }
  const callback = useRef(onRequest);
  callback.current = onRequest;
  useEffect(() => {
    if (!request || request.nonce <= (handled.current ?? 0)) return;
    handled.current = request.nonce;
    callback.current(request.section, request.nonce);
  }, [request]);
}
