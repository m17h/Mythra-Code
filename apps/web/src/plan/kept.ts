import { useState } from "react";

const kept = new Map<string, unknown>();

/**
 * State that outlives its page until the app closes. An agent's row opens its thread, and what was
 * picked and typed on the board is still there when the user comes back.
 */
export function useKept<T>(key: string, first: T): [T, (next: T) => void] {
  const [value, set] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : first));
  return [
    value,
    (next) => {
      kept.set(key, next);
      set(next);
    },
  ];
}
