import { type EntityOf, selectDesk } from "@mythra/client";
import { useMemo } from "react";
import { inboxSections, isUnseen, threadRows } from "../inbox/model.ts";
import { useDesk, useSelector } from "./hooks.ts";
import { seeing } from "./seeing.ts";
import { useValue } from "./value.ts";

/** The frame's live facts: the Inbox, its count, agents at work, usage today. */

type DeskEntry = EntityOf<"deskEntry">;

/**
 * What the Inbox holds (inbox/model.ts), how much of it the user hasn't seen (its count), and the same
 * as `rows` for a sidebar that works as the inbox.
 */
export function useInbox() {
  const { entries, status } = useDesk();
  const inFront = useValue(seeing);
  const sections = useMemo(() => inboxSections(entries), [entries]);
  const unseen = useMemo(
    () =>
      [...sections.needs, ...sections.finished].filter((e) => isUnseen(e) && e.threadId !== inFront)
        .length,
    [sections, inFront],
  );
  const rows = useMemo(() => threadRows(sections, inFront), [sections, inFront]);
  return { ...sections, unseen, rows, status };
}

/** The count in words, for the sidebar, the toolbar and Ctrl+K. */
export const unseenWords = (n: number) => `${n} ${n === 1 ? "waits" : "wait"} for you`;

/** Desk entries by thread, for the sidebar's glyphs. */
export function useDeskByThread(): ReadonlyMap<string, DeskEntry[]> {
  const entries = useSelector(selectDesk);
  return useMemo(() => {
    const by = new Map<string, DeskEntry[]>();
    for (const e of entries) {
      if (!e.threadId || e.parentThreadId) continue;
      const list = by.get(e.threadId);
      if (list) list.push(e);
      else by.set(e.threadId, [e]);
    }
    return by;
  }, [entries]);
}
