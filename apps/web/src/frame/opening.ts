// Where the app opens (product.md §2.8): on the Inbox when a thread finished, failed or began to wait on
// the user since the window was last open, else where it was. The engine's Desk says so, so a new window
// goes where it was at once and settles it with the first Desk it gets.
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useDesk } from "../data/hooks.ts";
import { isNews, keepNow, readBefore, waiting } from "../inbox/news.ts";
import { lastLocation } from "../routes/last.ts";
import { useWindowState } from "./chrome.ts";

let starting = false;
const listeners = new Set<() => void>();
function setStarting(next: boolean) {
  if (next === starting) return;
  starting = next;
  for (const l of listeners) l();
}

/** Where a new window goes first: where the last one was. */
export function openingPlace(): string {
  setStarting(true);
  return lastLocation() ?? "/new";
}

/**
 * A new window doesn't know yet whether it stays here. A thread keeps showing its shape until then, so
 * a conversation never appears and is taken away again.
 */
export function useStarting(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => starting,
  );
}

/**
 * Text that only this page has: leaving would lose it. A thread's composer is marked, because the
 * engine keeps its draft.
 */
const writing = () =>
  [...document.querySelectorAll("textarea")].some(
    (field) => field.value.trim() !== "" && !field.closest("[data-draft-kept]"),
  );

/**
 * Goes to the Inbox if it has news, once each time the window opens, and keeps what it holds. Draws
 * nothing: on its own, so the frame doesn't draw itself again whenever the Desk changes.
 */
export function Opening() {
  const { entries, status } = useDesk();
  const { shown } = useWindowState();
  const { href } = useLocation();
  const navigate = useNavigate();
  const phase = status?.phase;
  const hidden = useRef(false);
  const at = useRef(href);

  // Somewhere else already: that was the user, and it stands. (`/` only leads to where it was.)
  useEffect(() => {
    if (at.current !== href && at.current !== "/") {
      hidden.current = false;
      setStarting(false);
    }
    at.current = href;
  }, [href]);

  useEffect(() => {
    // In the tray, the record stays as the user left it.
    if (!shown) hidden.current = true;
    if (phase === "error" || phase === "closed") setStarting(false);
    if (!shown || phase !== "live") return;
    const now = waiting(entries);
    const news = (starting || hidden.current) && isNews(now, readBefore());
    hidden.current = false;
    keepNow(now);
    // Back goes to where it was. Going there is what ends the start, so nothing else shows first.
    if (news && at.current !== "/inbox" && !writing()) void navigate({ to: "/inbox" });
    else setStarting(false);
  }, [shown, phase, entries, navigate]);
  return null;
}
