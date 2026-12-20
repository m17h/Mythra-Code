import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { flip } from "../frame/flip.ts";
import { readNumber } from "../theme/tokens.ts";
import type { DeskEntry } from "./model.ts";

export interface Shown {
  entry: DeskEntry;
  leaving: boolean;
}

/**
 * An answered row slides 16 px left and fades (`--dur-exit`), and the rest close the gap after
 * `--delay-room` (motion.md › Inbox). Rows that left stay in place, marked `leaving`, until their
 * exit has played; then they go and what follows moves up with FLIP. New rows simply appear.
 */
export function useDeparting(
  entries: readonly DeskEntry[],
  root: () => HTMLElement | null,
): Shown[] {
  const [leaving, setLeaving] = useState<
    ReadonlyMap<string, { entry: DeskEntry; after: string | null }>
  >(new Map());
  const last = useRef<readonly DeskEntry[]>(entries);
  const timers = useRef(new Map<string, number>());

  useLayoutEffect(() => {
    const now = new Set(entries.map((e) => e.id));
    const gone = last.current
      .map((e, i) => ({ entry: e, after: last.current[i - 1]?.id ?? null }))
      .filter((g) => !now.has(g.entry.id));
    last.current = entries;
    if (gone.length === 0) return;
    setLeaving((m) => {
      const next = new Map(m);
      for (const g of gone) next.set(g.entry.id, g);
      return next;
    });
    const wait = readNumber("dur-exit") + readNumber("delay-room");
    for (const g of gone) {
      window.clearTimeout(timers.current.get(g.entry.id));
      timers.current.set(
        g.entry.id,
        window.setTimeout(() => {
          timers.current.delete(g.entry.id);
          const drop = () =>
            flushSync(() =>
              setLeaving((m) => {
                const next = new Map(m);
                next.delete(g.entry.id);
                return next;
              }),
            );
          const el = root();
          if (el) flip(el, drop);
          else drop();
        }, wait),
      );
    }
  }, [entries, root]);

  useLayoutEffect(() => {
    const t = timers.current;
    return () => {
      for (const id of t.values()) window.clearTimeout(id);
    };
  }, []);

  if (leaving.size === 0) return entries.map((entry) => ({ entry, leaving: false }));
  // Put each departing row back where it was: after the row that preceded it.
  const out: Shown[] = entries.map((entry) => ({ entry, leaving: false }));
  for (const { entry, after } of leaving.values()) {
    if (out.some((s) => s.entry.id === entry.id)) continue;
    const at = after === null ? 0 : out.findIndex((s) => s.entry.id === after) + 1;
    out.splice(at > 0 || after === null ? at : out.length, 0, { entry, leaving: true });
  }
  return out;
}
