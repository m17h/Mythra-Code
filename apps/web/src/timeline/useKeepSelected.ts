// Selected text stays selected while you scroll. Rows leave the page as they scroll out of view, and
// the browser drops the part of a selection that was in them, so copying a long passage, or one you
// scrolled away from, would lose text. The rows from one end of the selection to the other stay.
import { defaultRangeExtractor, type Range } from "@tanstack/react-virtual";
import { type RefObject, useCallback, useRef } from "react";

/** On each row: its key, which stays the same when older rows load above it. */
export const ROW_KEY = "data-row-key";
/** A selection over more rows than this keeps only the first ones. */
const MOST = 400;

export function useKeepSelected(
  scroller: RefObject<HTMLElement | null>,
  keyAt: (index: number) => string,
): (range: Range) => number[] {
  const keys = useRef(keyAt);
  keys.current = keyAt;
  /** Where each end was last time, so a long list isn't searched on every scroll step. */
  const places = useRef(new Map<string, number>());
  return useCallback(
    (range: Range) => {
      const shown = defaultRangeExtractor(range);
      const s = document.getSelection();
      const root = scroller.current;
      if (!s || s.isCollapsed || !root?.contains(s.anchorNode)) {
        places.current.clear();
        return shown;
      }
      const at = (node: Node | null): number => {
        const el = node instanceof Element ? node : node?.parentElement;
        const key = el?.closest(`[${ROW_KEY}]`)?.getAttribute(ROW_KEY);
        if (!key) return -1;
        let i = places.current.get(key) ?? -1;
        if (i >= range.count || keys.current(i) !== key) {
          i = -1;
          for (let j = range.count - 1; j >= 0 && i < 0; j--) if (keys.current(j) === key) i = j;
        }
        places.current.set(key, i);
        return i;
      };
      const ends = [at(s.anchorNode), at(s.focusNode)].filter((i) => i >= 0);
      if (!ends.length) return shown;
      const from = Math.min(...ends);
      const to = Math.min(Math.max(...ends), from + MOST);
      const all = new Set(shown);
      for (let i = from; i <= to; i++) all.add(i);
      return [...all].sort((a, b) => a - b);
    },
    [scroller],
  );
}
