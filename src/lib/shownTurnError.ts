import { useSyncExternalStore } from "react";

/**
 * The error a failed turn is showing inside the transcript right now. The
 * composer's error banner reads it so the same message is never shown twice:
 * once in the turn and again above the message box.
 */
let shown: string | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: string | null): void {
  if (next === shown) return;
  shown = next;
  for (const listener of listeners) listener();
}

/** Called by the in-turn error while it is on screen; returns the cleanup. */
export function showTurnError(message: string): () => void {
  const text = message.trim();
  publish(text);
  return () => { if (shown === text) publish(null); };
}

export function useShownTurnError(): string | null {
  return useSyncExternalStore(subscribe, () => shown, () => null);
}
