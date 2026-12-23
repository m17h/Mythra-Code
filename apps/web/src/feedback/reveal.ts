// A press on a feedback card shows its passage where the agent wrote it, and a search result (Ctrl+K)
// its message: the timeline scrolls to the message (loading older pages when it's further up), then the
// message brings the passage to the middle and lights it once. The request waits here until the message
// is drawn, which for a search result is after its thread has opened.
import type { FeedbackPassage } from "@mythra/protocol";
import { type RefObject, useEffect, useRef, useState } from "react";
import { newValue, useValue } from "../data/value.ts";
import type { Row } from "../timeline/rows.ts";
import { useKeepWhole } from "../timeline/useTranscriptWindow.ts";
import { findPassage, rectsOf } from "./passage.ts";

interface Wanted {
  threadId: string;
  itemId: string;
  /** Its place in the thread, when it's known: the pages back to it then load at once. */
  seq?: number;
  /** What to light: the first of these that's in the message, or all of it. */
  texts: readonly string[];
}

const wanted = newValue<Wanted | null>(null);

export const showPassage = (threadId: string, passage: FeedbackPassage) =>
  wanted.set({ threadId, itemId: passage.itemId, texts: [passage.text] });

/** Shows a message, in the thread that's open or the one about to be. */
export const showMessage = (to: Required<Wanted>) => wanted.set(to);

const useWanted = () => useValue(wanted);

/** For the timeline, whose rows come and go as they scroll. */
export function useScrollToPassage(t: {
  threadId: string;
  rows: readonly Row[];
  /** The thread has loaded: a message that isn't there now, with no more to load, is gone. */
  live: boolean;
  /** Stop following the end: you asked to be somewhere else. */
  leave(): void;
  scrollTo(row: number): void;
  hasMore: boolean;
  /** Loads the previous page; null while it can't. */
  loadOlder: ((downTo?: number) => void) | null;
}) {
  const want = useWanted();
  // The pages it loads stay until it's found, even while the view is still at the end.
  useKeepWhole(t.threadId, want?.threadId === t.threadId);
  // On every render while something is wanted: an older page may bring its reply.
  useEffect(() => {
    if (want?.threadId !== t.threadId || !t.live) return;
    t.leave();
    if (wanted.get() !== want) return; // on screen already: the reply took it
    const row = t.rows.findIndex((r) => r.key === want.itemId);
    if (row >= 0) t.scrollTo(row);
    else if (t.loadOlder) t.loadOlder(want.seq);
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

/** For a message: the lines to light, relative to `box`, after something asked for it. */
export function useLitPassage(itemId: string, box: RefObject<HTMLElement | null>) {
  const want = useWanted();
  const [lit, setLit] = useState<{ key: number; lines: Line[] } | null>(null);
  const mine = want?.itemId === itemId ? want : null;
  const frame = useRef(0);
  /** Taken, and not lit yet. */
  const taken = useRef<Wanted | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!mine || !el || wanted.get() !== mine) return;
    wanted.set(null);
    taken.current = mine;
    let target: Range | null = null;
    for (const text of mine.texts) target ??= findPassage(el, text);
    const range = target ?? whole(el);
    cancelAnimationFrame(frame.current);
    // Two frames on, when the timeline's own scroll to the row has landed.
    frame.current = requestAnimationFrame(() => {
      frame.current = requestAnimationFrame(() => {
        taken.current = null;
        center(el, range);
        setLit({ key: ++shown, lines: linesOf(range, el.getBoundingClientRect()) });
      });
    });
  }, [mine, box]);
  // A row that goes before that (the list still settles, or React mounts it twice) gives it back.
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      if (taken.current && !wanted.get()) wanted.set(taken.current);
      taken.current = null;
    },
    [],
  );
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
