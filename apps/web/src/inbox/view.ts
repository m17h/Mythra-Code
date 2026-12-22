// How the Inbox looks right now: which item is selected and which folded sections are open. It's
// remembered across visits, so coming back from a Receipt you just kept lands on the item after it
// (answering or acting advances), and the folds stay as you left them.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { nextSelection } from "./model.ts";
import type { SectionKind } from "./order.ts";
import { PAGE_ROWS, type Stop } from "./stops.ts";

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
 * The selected item, kept across changes to the list: when it leaves, the selection moves to the one
 * that followed it (nextSelection). Derived during render, so the moved selection and the shorter
 * list draw in the same frame. The page opens on a row, never on a folded section's head.
 */
export function useSelection(stops: readonly Stop[]) {
  const ids = stops.map((s) => s.id);
  const key = ids.join("\n");
  const pick = (before: readonly string[], was: string | null) => {
    const id = nextSelection(before, was, ids);
    if (was !== null || stops.find((s) => s.id === id)?.type === "row") return id;
    return null;
  };
  const [state, setState] = useState(() => ({ key, ids, id: pick(memory.ids, memory.selected) }));
  let current = state;
  if (state.key !== key) {
    current = { key, ids, id: pick(state.ids, state.id) };
    setState(current);
  }
  memory.ids = current.ids;
  memory.selected = current.id;

  const set = useCallback(
    (id: string | null) => setState((s) => (s.id === id ? s : { ...s, id })),
    [],
  );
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
  return { id, set, move };
}
