// One dialog with several openers (the thread menu, About this thread, the Receipt): which thread's
// is open lives here, and the dialog is mounted once, so its openers never disagree.
import { useSyncExternalStore } from "react";

export interface Opener {
  open: (threadId: string) => void;
  close: () => void;
  /** The thread whose dialog is open, or null. */
  useOpen: () => string | null;
}

export function threadOpener(): Opener {
  let current: string | null = null;
  const listeners = new Set<() => void>();
  const set = (next: string | null) => {
    current = next;
    for (const l of listeners) l();
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };
  return {
    open: set,
    close: () => set(null),
    useOpen: () => useSyncExternalStore(subscribe, () => current),
  };
}
