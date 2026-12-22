// What a row's keys, its buttons, ⋯ and Ctrl+K do (M4.6), all in one place. What can't be done now
// says why on the row, until the selection moves on.
import { useNavigate } from "@tanstack/react-router";
import { type RefObject, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { useCanCall } from "../data/commands.ts";
import { flip } from "../frame/flip.ts";
import { receiptPath } from "../receipt/path.ts";
import { agentPath, threadPath } from "../routes/nav.ts";
import { useArchive } from "./data.ts";
import type { RowAction } from "./keys.ts";
import type { InboxRow } from "./order.ts";
import { actionOff, surfaceOf } from "./rows.ts";
import type { useInboxRows } from "./useRows.ts";

export function useRowActions(
  page: RefObject<HTMLElement | null>,
  rows: ReturnType<typeof useInboxRows>,
  selected: string | null,
) {
  const navigate = useNavigate();
  const canLand = useCanCall("land.start");
  const archive = useArchive();
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  /** The row whose Land dialog is open, or was last. */
  const [landing, setLanding] = useState<{ row: InboxRow; open: boolean }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the selection is the trigger
  useEffect(() => setNote(null), [selected]);

  const off = (r: InboxRow, action: RowAction) =>
    actionOff(r, action, {
      canLand,
      canArchive: archive.allowed,
      canOrder: rows.canOrder,
      inWorktree: rows.inWorktree,
    });

  /**
   * The page changes once, and every row glides from where it was. The selected row stays in view,
   * and has focus again if the change took it along to another section.
   */
  const glide = <T>(change: () => T): T => {
    let done: T | undefined;
    const run = () => {
      done = change();
    };
    if (!page.current) {
      run();
      return done as T;
    }
    flip(page.current, () => {
      flushSync(run);
      const row = selected && document.getElementById(`inbox-row-${selected}`);
      if (!row) return;
      row.scrollIntoView({ block: "nearest", behavior: "auto" });
      if (document.activeElement === document.body) row.focus({ preventScroll: true });
    });
    return done as T;
  };

  const go = (r: InboxRow, to: "receipt" | "thread") => {
    if (!r.threadId) return;
    const from = r.thread?.lineage;
    if (to === "receipt") void navigate(receiptPath(r.projectId, r.threadId, "inbox"));
    else if (from?.kind === "child") {
      void navigate(agentPath(r.projectId, from.parentThreadId, r.threadId));
    } else void navigate(threadPath(r.projectId, r.threadId));
  };

  const act = (r: InboxRow, action: RowAction) => {
    const say = (text: string) => setNote({ id: r.id, text });
    const why = off(r, action);
    if (why !== null) return say(`${why}.`);
    setNote(null);
    switch (action) {
      case "open":
        return go(r, surfaceOf(r).kind === "receipt" ? "receipt" : "thread");
      case "thread":
      case "receipt":
        return go(r, action);
      case "land":
        return setLanding({ row: r, open: true });
      case "archive":
        if (r.thread) void archive.run(r.thread).then((failed) => failed && say(failed));
        return;
      case "pin":
        if (!glide(() => rows.pin(r))) say("No more pins fit. Unpin one first.");
        return;
      case "up":
        if (!glide(() => rows.move(r, -1))) say("It's first in its section.");
        return;
      case "down":
        if (!glide(() => rows.move(r, 1))) say("It's last in its section.");
    }
  };

  return {
    act,
    off,
    note,
    reset: rows.reset && (() => glide(() => rows.reset?.())),
    landing,
    closeLanding: () => setLanding((l) => l && { ...l, open: false }),
  };
}
