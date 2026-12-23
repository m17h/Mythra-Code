// Keeps a long thread light: at the end of the conversation, the older messages it no longer needs are
// let go, and load again as you scroll up. Never while you read further up, while something needs the
// whole thread (`useKeepWhole`), or while text is selected. window.ts says how much stays.
import type { Virtualizer } from "@tanstack/react-virtual";
import { type RefObject, useEffect, useRef } from "react";
import { useClient } from "../data/hooks.ts";
import type { Item, Row } from "./rowTypes.ts";
import { keepFrom } from "./window.ts";

/** At the end this long first, so that a jump has landed and a pass by the end costs nothing. */
const SETTLED_MS = 500;

/** While `on`, none of the thread's loaded messages are let go. */
export function useKeepWhole(threadId: string, on: boolean): void {
  const client = useClient();
  useEffect(() => (on ? client.keepItems(threadId) : undefined), [client, threadId, on]);
}

export function useTranscriptWindow(t: {
  scroller: RefObject<HTMLElement | null>;
  threadId: string;
  items: readonly Item[];
  rows: readonly Row[];
  list: Virtualizer<HTMLDivElement, Element>;
  /** The view follows the end. */
  stuck: boolean;
  /** Whether it's there right now. */
  atEnd: () => boolean;
  /** What has to stay above the view so that no older page loads. */
  above: number;
  trim: (keep: number) => void;
}): { settle: () => void } {
  const now = useRef(t);
  now.current = t;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useKeepWhole(t.threadId, !t.stuck);

  const settle = () => {
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      const { scroller, items, rows, list, atEnd, above, trim } = now.current;
      const el = scroller.current;
      if (!el?.clientHeight || !atEnd() || selecting(el)) return;
      const startOf = (row: number) => list.measurementsCache[row]?.start ?? 0;
      // Twice: rows not drawn yet are estimates.
      const size = { end: list.getTotalSize(), room: 2 * (el.clientHeight + above) };
      const keep = keepFrom(items, rows, startOf, size);
      if (keep !== null) trim(keep);
    }, SETTLED_MS);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: more to let go of, or at the end again
  useEffect(() => {
    if (t.stuck) settle();
  }, [t.stuck, t.items]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );
  return { settle };
}

/** Selected text stays selected (useKeepSelected.ts), so its messages stay too. */
function selecting(el: Element): boolean {
  const s = document.getSelection();
  return !!s && !s.isCollapsed && (el.contains(s.anchorNode) || el.contains(s.focusNode));
}
