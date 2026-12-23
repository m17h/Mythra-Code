// Show, in About this thread: bring a criterion's lines on screen, wherever they hang, and let them
// glow once (rule 8). The request waits here until the lines it names are drawn. The timeline
// scrolls to their row, loading older pages when they're further up; the lines take it from there.
import { type RefObject, useEffect, useRef } from "react";
import { useClient } from "../data/hooks.ts";
import { newValue, useValue } from "../data/value.ts";
import type { Row } from "../timeline/rows.ts";
import { useKeepWhole } from "../timeline/useTranscriptWindow.ts";
import { glow } from "../ui/glow.ts";
import { homeOf } from "./data.ts";

interface Wanted {
  threadId: string;
  criterionId: string;
}

const wanted = newValue<Wanted | null>(null);

export const showCriterion = (threadId: string, criterionId: string) =>
  wanted.set({ threadId, criterionId });

const useWanted = () => useValue(wanted);

/** For the element that holds these criteria's lines (space-separated ids). */
export function useShown(criterionIds: string): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  const want = useWanted();
  useEffect(() => {
    const el = box.current;
    if (!el || !want || wanted.get() !== want) return;
    if (!criterionIds.split(" ").includes(want.criterionId)) return;
    wanted.set(null);
    el.scrollIntoView({ block: "center" });
    el.focus({ preventScroll: true });
    glow(el);
  }, [want, criterionIds]);
  return box;
}

/** For the timeline, whose rows come and go as they scroll. */
export function useScrollToShown(t: {
  threadId: string;
  rows: readonly Row[];
  /** Stop following the end: you asked to be somewhere else. */
  leave(): void;
  scrollTo(row: number): void;
  hasMore: boolean;
  /** Loads the previous page; null while it can't. */
  loadOlder: (() => void) | null;
}) {
  const client = useClient();
  const want = useWanted();
  // The pages it loads stay until it's found, even while the view is still at the end.
  useKeepWhole(t.threadId, want?.threadId === t.threadId);
  // On every render while something is wanted: an older page or a new row may bring its lines.
  useEffect(() => {
    if (want?.threadId !== t.threadId) return;
    t.leave();
    // Its lines were on screen already, and took it.
    if (wanted.get() !== want) return;
    const s = client.store.getSnapshot();
    const c = s.entities.criterion.get(want.criterionId);
    const home = c ? homeOf(s, c, t.threadId) : null;
    const row = t.rows.findIndex((r) => home !== null && holds(r, home));
    if (row >= 0) t.scrollTo(row);
    else if (c && t.loadOlder) t.loadOlder();
    else if (!c || !t.hasMore) wanted.set(null);
  });
}

const holds = (row: Row, itemId: string): boolean =>
  row.key === itemId || (row.kind === "run" && row.work.some((w) => w.id === itemId));
