// Whether Disk space (M4.6) is open. The Inbox's line, Ctrl+K and the warnings before a start all
// open the same dialog, which the frame mounts once.
import { useSyncExternalStore } from "react";

let open = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (open === next) return;
  open = next;
  for (const l of listeners) l();
}

export const openDiskSpace = () => set(true);
export const closeDiskSpace = () => set(false);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDiskSpaceOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open);
}
