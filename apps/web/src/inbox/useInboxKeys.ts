// The Inbox's keys (keys.ts), heard on the whole page. They keep out of the way: nothing while a
// layer, a dialog or a menu is over the page, nothing a text field or the terminal would type, and
// what acts on the selected row only from the page itself, not from the sidebar beside it.
import { type RefObject, useEffect, useRef } from "react";
import { matches, typingTarget } from "../ui/keys.ts";
import { ROW_KEYS, type RowAction } from "./keys.ts";
import { FOLD, type Stop, step } from "./model.ts";
import type { CardKeys } from "./RequestCard.tsx";

export interface InboxKeyTarget {
  stops: readonly Stop[];
  selected: string | null;
  /** Moves the selection, and focus with it. */
  move: (id: string | null) => void;
  /** Whether Working is unfolded, and the way to change that. */
  open: boolean;
  fold: (open: boolean) => void;
  /** On the selected row. */
  act: (action: RowAction) => void;
  card: () => CardKeys | null;
  /** The user picked the selected item, or has had a moment to see it (view.ts). */
  seen: () => boolean;
  help: () => void;
}

const OVER = '[role="dialog"], [role="menu"], [role="alertdialog"]';
/** A dialog that is open, not one still playing its exit. */
const DIALOG = '[data-state="open"] > [aria-modal="true"]';
const LETTERS = new Map<string, RowAction>(
  (["receipt", "seen", "archive"] as const).map((a) => [ROW_KEYS[a].toLowerCase(), a]),
);

export function useInboxKeys(page: RefObject<HTMLElement | null>, target: InboxKeyTarget) {
  const live = useRef(target);
  live.current = target;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const root = page.current;
      if (e.defaultPrevented || e.isComposing || !root || root.closest("[inert]")) return;
      const on = e.target as HTMLElement | null;
      if (on?.closest(OVER) || document.querySelector(DIALOG)) return;
      // A field beside the page (a thread's new name) keeps every key, Ctrl+Enter too.
      if (typingTarget(on) && !root.contains(on)) return;
      const t = live.current;
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      // Neither a held key nor a second quick press answers two requests: the next one has to be
      // read first.
      const answer = (how: "allow" | "deny") => {
        const given = t.card()?.[how];
        if (given && !e.repeat && t.seen()) run(given.run);
      };
      if (matches(e, "Ctrl+Enter")) return answer("allow");
      if (typingTarget(on)) return;
      if (matches(e, "Ctrl+Backspace")) return answer("deny");
      const here = on === document.body || root.contains(on);
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "?") return e.repeat ? undefined : run(t.help);
      if (e.shiftKey) return;

      const ids = t.stops.map((s) => s.id);
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (key === "j" || key === "ArrowDown") return run(() => t.move(step(ids, t.selected, 1)));
      if (key === "k" || key === "ArrowUp") return run(() => t.move(step(ids, t.selected, -1)));
      if (!here) return;
      if (key === "Home") return run(() => t.move(ids[0] ?? null));
      if (key === "End") return run(() => t.move(ids.at(-1) ?? null));
      const stop = t.stops.find((s) => s.id === t.selected);
      if (!stop) return;
      const head = stop.id === FOLD;
      if (key === "ArrowRight" && head) {
        return run(() => (t.open ? t.move(step(ids, FOLD, 1)) : t.fold(true)));
      }
      // Back out as in a tree: from a row to its section's head, and from there it folds.
      if (key === "ArrowLeft" && stop.section === "working") {
        return run(() => (head ? t.fold(false) : t.move(FOLD)));
      }
      if (e.repeat) return;
      // A focused button or link takes its own Enter.
      if (key === "Enter" && !on?.closest("button, a, input, textarea, select")) {
        return run(() => (head ? t.fold(!t.open) : t.act("open")));
      }
      const action = head ? undefined : LETTERS.get(key);
      if (action) run(() => t.act(action));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [page]);
}
