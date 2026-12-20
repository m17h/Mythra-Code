import { useSyncExternalStore } from "react";

/**
 * Whether the palette (Ctrl+K) is open: one flag for the window, so the frame's keys, the sidebar's
 * search button and the palette itself agree. It is a view state, never remembered.
 */
let open = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (open === next) return;
  open = next;
  for (const l of listeners) l();
}

export const openPalette = () => set(true);
export const closePalette = () => set(false);
export const togglePalette = () => set(!open);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePaletteOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open);
}
