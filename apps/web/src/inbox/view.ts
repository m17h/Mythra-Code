// How the Inbox looks right now: which item is selected, and whether Working is unfolded. The selection
// is remembered across visits, so coming back from a thread lands on the item after it; the fold
// across restarts too.
import { useCallback, useEffect, useRef, useState } from "react";
import { nextStop, type Stop, startAt } from "./model.ts";

const memory = { stops: [] as readonly Stop[], selected: null as string | null };

/** Kept in this webview's localStorage, like the frame's other furniture (frame/prefs.ts). */
const OPEN_KEY = "mythra.inbox.working.v1";

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === "open";
  } catch {
    return false;
  }
}

/** Folded until the user opens it, then as they left it. */
export function useWorkingOpen(): [open: boolean, set: (open: boolean) => void] {
  const [open, setOpen] = useState(readOpen);
  const set = useCallback((next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, next ? "open" : "folded");
    } catch {
      // Storage blocked: it holds until the page closes.
    }
  }, []);
  return [open, set];
}

/**
 * How long an item the page selected by itself takes no answer. A second quick press, or one already
 * on its way down when the list changed, was meant for the item before it.
 */
const SEEN_MS = 500;

interface Selection {
  stops: readonly Stop[];
  id: string | null;
  /** The page chose it while rows were still coming in, so it chooses again with the next ones. */
  early: boolean;
}

/**
 * The selected item, kept across changes to the list: when it leaves, the selection moves to the one
 * that followed it (nextStop). Derived during render, so the moved selection and the shorter
 * list draw in the same frame. Where the page opens (startAt) doesn't depend on what loads first:
 * it's settled only once everything was read, or the user moved.
 */
export function useSelection(stops: readonly Stop[], settled: boolean) {
  const key = [settled, ...stops.map((s) => `${s.section} ${s.id}`)].join("\n");
  const pick = (was: Selection) =>
    was.id === null || was.early
      ? { key, stops, id: startAt(stops), early: !settled }
      : { key, stops, id: nextStop(was.stops, was.id, stops), early: false };
  const [state, setState] = useState(() =>
    pick({ stops: memory.stops, id: memory.selected, early: false }),
  );
  const arrived = useRef(performance.now());
  let current = state;
  if (state.key !== key) {
    current = pick(state);
    if (current.id !== state.id) arrived.current = performance.now();
    setState(current);
  }
  memory.stops = current.stops;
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

  // Keep the selection on screen as it moves. Focus goes with it when a key moved it, and when focus was in the list or nowhere (the row that
  // had it left): the selected row is the list's one Tab stop. It also comes along from the sidebar
  // row that opened the page.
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
