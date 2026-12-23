// A press on a feedback card shows its passage where the agent wrote it: the timeline scrolls to the
// reply (loading older pages when it's further up), then the reply brings the passage to the middle
// and lights it once. The request waits here until the reply is drawn.
import type { FeedbackPassage } from "@mythra/protocol";
import { type RefObject, useEffect, useRef, useState } from "react";
import { newValue, useValue } from "../data/value.ts";
import type { Row } from "../timeline/rows.ts";
import { useKeepWhole } from "../timeline/useTranscriptWindow.ts";
import { findPassage, rectsOf } from "./passage.ts";

interface Wanted {
  threadId: string;
  passage: FeedbackPassage;
}

const wanted = newValue<Wanted | null>(null);

export const showPassage = (threadId: string, passage: FeedbackPassage) =>
  wanted.set({ threadId, passage });

const useWanted = () => useValue(wanted);

/** For the timeline, whose rows come and go as they scroll. */
export function useScrollToPassage(t: {
  threadId: string;
  rows: readonly Row[];
  /** Stop following the end: you asked to be somewhere else. */
  leave(): void;
  scrollTo(row: number): void;
  hasMore: boolean;
  /** Loads the previous page; null while it can't. */
  loadOlder: (() => void) | null;
}) {
  const want = useWanted();
  // The pages it loads stay until it's found, even while the view is still at the end.
  useKeepWhole(t.threadId, want?.threadId === t.threadId);
  // On every render while something is wanted: an older page may bring its reply.
  useEffect(() => {
    if (want?.threadId !== t.threadId) return;
    t.leave();
    if (wanted.get() !== want) return; // on screen already: the reply took it
    const row = t.rows.findIndex((r) => r.key === want.passage.itemId);
    if (row >= 0) t.scrollTo(row);
    else if (t.loadOlder) t.loadOlder();
    else if (!t.hasMore) wanted.set(null);
  });
}

interface Line {
  top: number;
  left: number;
  width: number;
  height: number;
}

let shown = 0;

/** For a reply: the lines to light, relative to `box`, after a card asked for a passage in it. */
export function useLitPassage(itemId: string, box: RefObject<HTMLElement | null>) {
  const want = useWanted();
  const [lit, setLit] = useState<{ key: number; lines: Line[] } | null>(null);
  const mine = want?.passage.itemId === itemId ? want : null;
  const frame = useRef(0);
  useEffect(() => {
    const el = box.current;
    if (!mine || !el || wanted.get() !== mine) return;
    wanted.set(null);
    const target = findPassage(el, mine.passage.text) ?? whole(el);
    cancelAnimationFrame(frame.current);
    // Two frames on, when the timeline's own scroll to the row has landed.
    frame.current = requestAnimationFrame(() => {
      frame.current = requestAnimationFrame(() => {
        center(el, target);
        setLit({ key: ++shown, lines: linesOf(target, el.getBoundingClientRect()) });
      });
    });
  }, [mine, box]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return { lit, done: () => setLit(null) };
}

function whole(el: Element): Range {
  const range = document.createRange();
  range.selectNodeContents(el);
  return range;
}

/** Brings the passage to the middle of the view, or its start near the top when it's taller. */
function center(el: Element, target: Range) {
  const scroller = el.closest("[data-conversation-scroll]");
  if (!scroller) return;
  const view = scroller.getBoundingClientRect();
  const at = target.getBoundingClientRect();
  const room = Math.max(view.height * 0.2, (view.height - at.height) / 2);
  scroller.scrollTop += at.top - view.top - room;
}

/** One box per line of text, its pieces (bold, code) joined, so the light is even. */
function linesOf(target: Range, origin: DOMRect): Line[] {
  const lines: Line[] = [];
  for (const r of rectsOf(target)) {
    const top = r.top - origin.top;
    const left = r.left - origin.left;
    const last = lines.at(-1);
    const middle = top + r.height / 2;
    if (last && middle > last.top && middle < last.top + last.height) {
      const right = Math.max(last.left + last.width, left + r.width);
      const bottom = Math.max(last.top + last.height, top + r.height);
      last.top = Math.min(last.top, top);
      last.left = Math.min(last.left, left);
      last.width = right - last.left;
      last.height = bottom - last.top;
    } else lines.push({ top, left, width: r.width, height: r.height });
  }
  return lines;
}
