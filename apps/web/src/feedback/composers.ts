// How a passage picked in the conversation gets to that thread's composer, which owns the draft: the
// composer offers to take it while it's mounted and its thread is open.
import type { FeedbackPassage } from "@mythra/protocol";
import { type RefObject, useEffect, useSyncExternalStore } from "react";

export interface Taker {
  /** Attaches the passage (once) and puts the cursor in the field. */
  take(passage: FeedbackPassage): void;
  /** How many the draft already has. */
  count: number;
}

const takers = new Map<string, RefObject<Taker>>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const changed = () => {
  for (const l of listeners) l();
};

/** The thread's composer takes feedback while `on`. */
export function useTakesFeedback(threadId: string, on: boolean, taker: RefObject<Taker>) {
  useEffect(() => {
    if (!on) return;
    takers.set(threadId, taker);
    changed();
    return () => {
      if (takers.get(threadId) === taker) takers.delete(threadId);
      changed();
    };
  }, [threadId, on, taker]);
}

export function useTaker(threadId: string): RefObject<Taker> | undefined {
  return useSyncExternalStore(subscribe, () => takers.get(threadId));
}
