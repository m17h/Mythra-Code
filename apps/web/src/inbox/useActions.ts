// What a row's keys, its buttons, ⋯ and Ctrl+K do, all in one place. What can't be done now says why on
// the row, until the selection moves on.
import type { EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useNavigate } from "@tanstack/react-router";
import { type RefObject, useEffect, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { receiptPath } from "../receipt/path.ts";
import { agentPath, threadPath } from "../routes/nav.ts";
import { callFailure } from "../settings/data.ts";
import { useArchive } from "./data.ts";
import { rowOpened } from "./glide.ts";
import type { RowAction } from "./keys.ts";
import { type DeskEntry, isUnseen } from "./model.ts";

type Thread = EntityOf<"thread">;

/** Why an action can't be used on a row, in words, or null when it can. */
export function actionOff(
  row: DeskEntry,
  action: RowAction,
  o: { thread: Thread | undefined; canSee: boolean; canArchive: boolean },
): string | null {
  if (!row.threadId) return "It has no thread to open";
  const away = "Waiting for the engine";
  const works = row.detail === "checking" ? "Its checks are running" : "Its agent is working";
  switch (action) {
    case "open":
      return null;
    case "receipt":
      return row.refs.receiptId || o.thread?.latestReceiptId ? null : "It has no Receipt";
    case "seen":
      if (row.kind === "running") return works;
      if (!isUnseen(row)) return "You've seen it";
      return o.canSee ? null : away;
    case "archive":
      if (row.bucket === 1) return "It needs you first";
      if (row.kind === "running") return works;
      if (!o.thread) return "Loading its thread";
      return o.canArchive ? null : away;
  }
}

export function useRowActions(list: RefObject<HTMLElement | null>, selected: string | null) {
  const client = useClient();
  const navigate = useNavigate();
  const threads = useSelector((s) => s.entities.thread);
  const canSee = useCanCall("thread.seen");
  const archive = useArchive();
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the selection is the trigger
  useEffect(() => setNote(null), [selected]);

  const threadOf = (r: DeskEntry) => (r.threadId ? threads.get(r.threadId) : undefined);
  const off = (r: DeskEntry, action: RowAction) =>
    actionOff(r, action, { thread: threadOf(r), canSee, canArchive: archive.allowed });

  const act = (r: DeskEntry, action: RowAction) => {
    const say = (text: string) => setNote({ id: r.id, text });
    const why = off(r, action);
    if (why !== null || !r.threadId) return say(`${why}.`);
    setNote(null);
    const thread = threadOf(r);
    switch (action) {
      case "open": {
        rowOpened(r.id, list.current);
        const from = thread?.lineage;
        if (from?.kind !== "child") return void navigate(threadPath(r.projectId, r.threadId));
        return void navigate(agentPath(r.projectId, from.parentThreadId, r.threadId));
      }
      case "receipt":
        rowOpened(r.id, list.current);
        return void navigate(receiptPath(r.projectId, r.threadId, "inbox"));
      case "seen":
        return void client
          .call("thread.seen", { threadId: r.threadId as ThreadId })
          .catch((err) => say(`Not marked as seen. ${callFailure(err)}`));
      case "archive":
        if (thread) void archive.run(thread).then((failed) => failed && say(failed));
    }
  };
  return { act, off, note };
}
