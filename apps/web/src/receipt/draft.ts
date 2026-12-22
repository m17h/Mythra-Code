// A finding being written on a Receipt page. It outlives a look at another attempt or at the thread,
// and a run that ends meanwhile: the diffs stay the ones it was begun on until it's added or dropped.
import type { EntityOf } from "@mythra/client";
import { useState } from "react";
import type { Range } from "./diff.ts";

/** An attempt and the Receipt whose diffs are on screen. */
export interface Column {
  thread: EntityOf<"thread">;
  receipt: EntityOf<"receipt">;
}

export interface Note {
  severity: "blocker" | "shouldFix" | "note";
  body: string;
}

export interface Draft {
  /** The attempts side by side when it was begun, each with the Receipt it was begun on. */
  columns: readonly Column[];
  /** The attempt it's about: any of those. */
  threadId: string;
  path: string;
  range: Range;
  /** What's typed so far. The form writes it in place, so a keystroke draws only the form. */
  note: Note;
}

const drafts = new Map<string, Draft>();

/** One per page; whoever holds it is keyed by the page's thread. */
export function useDraft(threadId: string): [Draft | null, (next: Draft | null) => void] {
  const [draft, setDraft] = useState(() => drafts.get(threadId) ?? null);
  const change = (next: Draft | null) => {
    if (next) drafts.set(threadId, next);
    else drafts.delete(threadId);
    setDraft(next);
  };
  return [draft, change];
}
