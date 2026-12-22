// Which Done-when dialog is open. The lines that open them live in virtualized rows, which can leave
// while the agent writes, and a half-typed criterion must not go with them: one host, mounted with
// the thread's toolbar controls, shows the dialog.
import { useSyncExternalStore } from "react";
import type { Criterion } from "./model.ts";

/** What a new criterion starts from. */
export interface Draft {
  kind: "statement" | "command" | "manual";
  text: string;
  /** The message, or the Work log's command, it comes from. */
  sourceItemId?: string | undefined;
}

export type Ask = { threadId: string } & (
  | { kind: "add"; draft: Draft }
  | { kind: "edit" | "accept" | "history"; criterion: Criterion }
);

interface Shown {
  ask: Ask;
  /** False while it closes: its content stays until it's gone. */
  open: boolean;
  /** One per opening, so each starts clean. */
  n: number;
}

let shown: Shown | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function set(next: Shown | null) {
  shown = next;
  for (const l of listeners) l();
}

export const askDoneWhen = (ask: Ask) => set({ ask, open: true, n: (shown?.n ?? 0) + 1 });
export const closeDoneWhen = () => shown && set({ ...shown, open: false });

export function useDoneWhenAsk(threadId: string): Shown | null {
  const now = useSyncExternalStore(subscribe, () => shown);
  return now?.ask.threadId === threadId ? now : null;
}
