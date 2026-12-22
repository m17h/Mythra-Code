import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { flip } from "../frame/flip.ts";
import { readNumber } from "../theme/tokens.ts";

export interface Shown<T> {
  row: T;
  leaving: boolean;
}

/**
 * An answered row slides 16 px left and fades (`--dur-exit`), and the rest close the gap after
 * `--delay-room` (motion.md › Inbox). Rows that left stay in place, marked `leaving`, until their
 * exit has played; then they go and what follows moves up with FLIP. New rows simply appear, and a
 * row that is still `onPage` only went to another section, so it doesn't play an exit.
 */
export function useDeparting<T extends { readonly id: string }>(
  rows: readonly T[],
  root: () => HTMLElement | null,
  onPage: ReadonlySet<string>,
): Shown<T>[] {
  const [leaving, setLeaving] = useState<ReadonlyMap<string, { row: T; after: string | null }>>(
    new Map(),
  );
  const last = useRef<readonly T[]>(rows);
  const timers = useRef(new Map<string, number>());

  useLayoutEffect(() => {
    const now = new Set(rows.map((r) => r.id));
    const gone = last.current
      .map((row, i) => ({ row, after: last.current[i - 1]?.id ?? null }))
      .filter((g) => !now.has(g.row.id) && !onPage.has(g.row.id));
    last.current = rows;
    if (gone.length === 0) return;
    setLeaving((m) => {
      const next = new Map(m);
      for (const g of gone) next.set(g.row.id, g);
      return next;
    });
    const wait = readNumber("dur-exit") + readNumber("delay-room");
    for (const g of gone) {
      window.clearTimeout(timers.current.get(g.row.id));
      timers.current.set(
        g.row.id,
        window.setTimeout(() => {
          timers.current.delete(g.row.id);
          const drop = () =>
            flushSync(() =>
              setLeaving((m) => {
                const next = new Map(m);
                next.delete(g.row.id);
                return next;
              }),
            );
          const el = root();
          if (el) flip(el, drop);
          else drop();
        }, wait),
      );
    }
  }, [rows, root, onPage]);

  useLayoutEffect(() => {
    const t = timers.current;
    return () => {
      for (const id of t.values()) window.clearTimeout(id);
    };
  }, []);

  const out: Shown<T>[] = rows.map((row) => ({ row, leaving: false }));
  // Put each departing row back where it was: after the row that preceded it.
  for (const { row, after } of leaving.values()) {
    if (onPage.has(row.id) || out.some((s) => s.row.id === row.id)) continue;
    const at = after === null ? 0 : out.findIndex((s) => s.row.id === after) + 1;
    out.splice(at > 0 || after === null ? at : out.length, 0, { row, leaving: true });
  }
  return out;
}
