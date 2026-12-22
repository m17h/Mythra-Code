// Where the app opens (product.md §2.8): on what a clicked notification is about, on the Inbox when a
// thread finished, failed or began to wait on the user since the window was last open, else where it
// was. The engine's Desk says whether there's news, so a new window goes where it was at once and
// settles it with the first Desk it gets.
import { selectThread } from "@mythra/client";
import { useLocation, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useClient, useDesk } from "../data/hooks.ts";
import { closeDiskSpace } from "../disk/open.ts";
import { isNews, keepNow, readBefore, waiting } from "../inbox/news.ts";
import { closePalette } from "../palette/store.ts";
import { receiptPath } from "../receipt/path.ts";
import { reopenAt } from "../routes/last.ts";
import { agentPath, threadPath } from "../routes/nav.ts";
import { useWindowState } from "./chrome.ts";
import { closeRemoveProject } from "./cleanup/RemoveProject.tsx";
import { clickFollowed, useClicked } from "./notifications.ts";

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
  return reopenAt() ?? "/new";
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
 * Goes where a clicked notification leads, whenever that is, and else to the Inbox if it has news, once
 * each time the window opens. Keeps what the Inbox holds. Draws nothing: on its own, so the frame
 * doesn't draw itself again whenever the Desk changes.
 */
export function Opening() {
  const { entries, status } = useDesk();
  const { shown } = useWindowState();
  const clicked = useClicked();
  const { href } = useLocation();
  /** The page that's drawn. `href` is ahead of it while the next one loads. */
  const page = useRouterState({ select: (s) => s.resolvedLocation?.href });
  const client = useClient();
  const navigate = useNavigate();
  const phase = status?.phase;
  const wasShown = useRef(true);
  /** It was in the tray, and hasn't been anywhere since. */
  const hidden = useRef(false);
  const at = useRef(page);

  // Somewhere else already: that stands. The start ends there, so nothing else shows first.
  useEffect(() => {
    if (at.current !== undefined && at.current !== page) {
      hidden.current = false;
      setStarting(false);
    }
    at.current = page;
  }, [page]);

  useEffect(() => {
    if (!clicked) return;
    const { projectId, threadId, receiptId } = clicked;
    // What lies over every page would lie over this one too.
    closePalette();
    closeDiskSpace();
    closeRemoveProject();
    const from = selectThread(client.store.getSnapshot(), threadId)?.lineage;
    const going = receiptId
      ? navigate(receiptPath(projectId, threadId))
      : from?.kind === "child"
        ? navigate(agentPath(projectId, from.parentThreadId, threadId))
        : navigate(threadPath(projectId, threadId));
    // Also when it was there already.
    void going.finally(() => {
      hidden.current = false;
      setStarting(false);
      clickFollowed(clicked);
    });
  }, [clicked, client, navigate]);

  useEffect(() => {
    if (!shown && wasShown.current) hidden.current = true;
    wasShown.current = shown;
    if (phase === "error" || phase === "closed") setStarting(false);
    // In the tray, the record stays as the user left it. And a click, or wherever the user is going
    // already, comes before the news.
    if (!shown || phase !== "live" || clicked !== null || page !== href) return;
    const now = waiting(entries);
    const news = (starting || hidden.current) && isNews(now, readBefore());
    hidden.current = false;
    keepNow(now);
    // Back goes to where it was.
    if (news && href !== "/inbox" && !writing()) void navigate({ to: "/inbox" });
    else setStarting(false);
  }, [shown, phase, entries, clicked, page, href, navigate]);
  return null;
}
