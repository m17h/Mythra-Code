// Which thread's Hand off is open. The thread menu and About this thread both open it; one dialog
// (mounted with the thread's toolbar controls) shows it, so the two openers never disagree.
import { useSyncExternalStore } from "react";

let current: string | null = null;
const listeners = new Set<() => void>();

function set(next: string | null) {
  current = next;
  for (const l of listeners) l();
}

export const openHandoff = (threadId: string) => set(threadId);
export const closeHandoff = () => set(null);

/** The thread whose Hand off is open, or null. */
export function useHandoffOpen(): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
