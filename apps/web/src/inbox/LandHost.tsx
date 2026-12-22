// Land from the Inbox (M4.6): the Receipt's own dialog over the list, so landing asks the same
// questions wherever it starts. It keeps the attempt's topic open, so the row follows what the
// engine says while its checks run and it lands.
import { type EntityOf, selectThread } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useEffect } from "react";
import { useSelector } from "../data/hooks.ts";
import { LandDialog } from "../receipt/Land.tsx";
import { useLand } from "../receipt/useLand.ts";
import { useThreadTopics } from "./data.ts";

export function LandHost({
  thread,
  open,
  onClose,
}: {
  /** As the list has it; the live one takes over once its topic is open. */
  thread: EntityOf<"thread">;
  open: boolean;
  onClose: () => void;
}) {
  useThreadTopics([thread.id]);
  const live = useSelector((s) => selectThread(s, thread.id as ThreadId)) ?? thread;
  const h = useLand(live);
  const { load } = h;
  useEffect(() => {
    if (open) void load();
  }, [open, load]);
  return <LandDialog thread={live} h={h} open={open} onClose={onClose} />;
}
