// The Inbox's keys (keys.ts), heard on the whole page. They keep out of the way: nothing while a
// layer, a dialog or a menu is over the page, nothing a text field or the terminal would type, and
// what acts on the selected row only from the page itself, not from the sidebar beside it.
import { type RefObject, useEffect, useRef } from "react";
import { matches, typingTarget } from "../ui/keys.ts";
import { ROW_KEYS, type RowAction } from "./keys.ts";
import { step } from "./model.ts";
import { FOLDED, type SectionKind } from "./order.ts";
import type { CardKeys } from "./RequestCard.tsx";
import { foldId, type Stop } from "./stops.ts";

export interface InboxKeyTarget {
  stops: readonly Stop[];
  selected: string | null;
  /** Moves the selection, and focus with it. */
  move: (id: string | null) => void;
  /** Opens or closes a folded section. */
  fold: (kind: SectionKind, open: boolean) => void;
  isOpen: (kind: SectionKind) => boolean;
  more: (kind: SectionKind) => void;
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
  (["thread", "receipt", "land", "archive", "pin"] as const).map((a) => [
    ROW_KEYS[a].toLowerCase(),
    a,
  ]),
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
      if (matches(e, ROW_KEYS.up)) return here ? run(() => t.act("up")) : undefined;
      if (matches(e, ROW_KEYS.down)) return here ? run(() => t.act("down")) : undefined;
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
      if (key === "ArrowRight" && stop.type === "fold") {
        return run(() =>
          t.isOpen(stop.section) ? t.move(step(ids, stop.id, 1)) : t.fold(stop.section, true),
        );
      }
      // Back out as in a tree: from a row to its section's head, and from there it folds.
      if (key === "ArrowLeft" && FOLDED.has(stop.section)) {
        return run(() =>
          stop.type === "fold" ? t.fold(stop.section, false) : t.move(foldId(stop.section)),
        );
      }
      if (e.repeat) return;
      // A focused button or link takes its own Enter.
      if (key === "Enter" && !on?.closest("button, a, input, textarea, select")) {
        return run(() => {
          if (stop.type === "row") t.act("open");
          else if (stop.type === "more") t.more(stop.section);
          else t.fold(stop.section, !t.isOpen(stop.section));
        });
      }
      const action = stop.type === "row" ? LETTERS.get(key) : undefined;
      if (action) run(() => t.act(action));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [page]);
}
