// How the Inbox looks right now: which item is selected and which folded sections are open. It's
// remembered across visits, so coming back from a Receipt you just kept lands on the item after it
// (answering or acting advances), and the folds stay as you left them.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { nextSelection } from "./model.ts";
import type { SectionKind } from "./order.ts";
import { PAGE_ROWS, type Stop, startAt } from "./stops.ts";

const memory = {
  ids: [] as readonly string[],
  selected: null as string | null,
  open: new Set<SectionKind>() as ReadonlySet<SectionKind>,
};

export function useOpenFolds() {
  const [open, setOpen] = useState(memory.open);
  const [limit, setLimit] = useState<ReadonlyMap<SectionKind, number>>(new Map());
  memory.open = open;
  const set = useCallback(
    (kind: SectionKind, on: boolean) =>
      setOpen((was) => {
        const next = new Set(was);
        if (on) next.add(kind);
        else next.delete(kind);
        return next;
      }),
    [],
  );
  const more = useCallback(
    (kind: SectionKind) =>
      setLimit((m) => new Map(m).set(kind, (m.get(kind) ?? PAGE_ROWS) + PAGE_ROWS)),
    [],
  );
  return useMemo(() => ({ open, limit, set, more }), [open, limit, set, more]);
}

/**
 * How long an item the page selected by itself takes no answer. A second quick press, or one already
 * on its way down when the list changed, was meant for the item before it.
 */
const SEEN_MS = 500;

interface Selection {
  ids: readonly string[];
  id: string | null;
  /** The page chose it while rows were still coming in, so it chooses again with the next ones. */
  early: boolean;
}

/**
 * The selected item, kept across changes to the list: when it leaves, the selection moves to the one
 * that followed it (nextSelection). Derived during render, so the moved selection and the shorter
 * list draw in the same frame. Where the page opens (startAt) doesn't depend on what loads first:
 * it's settled only once everything was read, or the user moved.
 */
export function useSelection(stops: readonly Stop[], settled: boolean) {
  const ids = stops.map((s) => s.id);
  const key = `${settled}\n${ids.join("\n")}`;
  const pick = (was: Selection) =>
    was.id === null || was.early
      ? { key, ids, id: startAt(stops), early: !settled }
      : { key, ids, id: nextSelection(was.ids, was.id, ids), early: false };
  const [state, setState] = useState(() =>
    pick({ ids: memory.ids, id: memory.selected, early: false }),
  );
  const arrived = useRef(performance.now());
  let current = state;
  if (state.key !== key) {
    current = pick(state);
    if (current.id !== state.id) arrived.current = performance.now();
    setState(current);
  }
  memory.ids = current.ids;
  memory.selected = current.id;

  const set = useCallback((id: string | null) => {
    arrived.current = Number.NEGATIVE_INFINITY;
    setState((s) => (s.id === id && !s.early ? s : { ...s, id, early: false }));
  }, []);
  /** The user picked the selected item, or has had a moment to see it. */
  const seen = useCallback(() => performance.now() - arrived.current >= SEEN_MS, []);
  const byKey = useRef(false);
  const move = useCallback(
    (id: string | null) => {
      byKey.current = true;
      set(id);
    },
    [set],
  );

  // Keep the selection on screen as it moves. Focus goes with it when a key moved it, and when focus
  // was in the list or nowhere (the row that had it left): the selected row is the list's one Tab
  // stop. It also comes along from the sidebar row that opened the page.
  const id = current.id;
  const opening = useRef(true);
  useEffect(() => {
    const from = opening.current ? '[role="listbox"], nav' : '[role="listbox"]';
    opening.current = false;
    if (!id) return;
    const row = document.getElementById(`inbox-row-${id}`);
    row?.scrollIntoView({ block: "nearest", behavior: "auto" });
    const at = document.activeElement;
    if (byKey.current || !at || at === document.body || at.closest(from)) {
      row?.focus({ preventScroll: true });
    }
    byKey.current = false;
  }, [id]);
  return { id, set, move, seen };
}
