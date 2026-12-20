import { useSyncExternalStore } from "react";

/**
 * Shared, coarse clocks. Relative ages update once a minute, all together (motion.md performance
 * rule 6), and the sidebar's thread lists refresh when something changes them; one timer and one
 * version for the whole app, never one per row.
 */
function ticker(ms: number) {
  let now = Date.now();
  let timer = 0;
  const listeners = new Set<() => void>();
  return {
    subscribe(l: () => void) {
      listeners.add(l);
      if (listeners.size === 1) {
        now = Date.now();
        timer = window.setInterval(() => {
          now = Date.now();
          for (const fn of listeners) fn();
        }, ms);
      }
      return () => {
        listeners.delete(l);
        if (!listeners.size) window.clearInterval(timer);
      };
    },
    get: () => now,
  };
}

const minute = ticker(60_000);

/** Now, to the minute: re-renders once a minute. */
export function useMinute(): number {
  return useSyncExternalStore(minute.subscribe, minute.get);
}

let version = 0;
const bumpListeners = new Set<() => void>();

/** Ask every sidebar thread list to re-read (a thread was created, archived, or the Desk moved). */
export function bumpThreads() {
  version++;
  for (const l of bumpListeners) l();
}

export function useThreadsVersion(): number {
  return useSyncExternalStore(
    (l) => {
      bumpListeners.add(l);
      return () => bumpListeners.delete(l);
    },
    () => version,
  );
}
