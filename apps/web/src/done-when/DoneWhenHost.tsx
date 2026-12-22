// Mounted once for the thread on screen, beside Hand off's: it keeps the task and its checks
// subscribed, and shows whichever Done-when dialog its lines asked for.
import { AcceptDialog } from "./AcceptDialog.tsx";
import { CriterionDialog } from "./CriterionDialog.tsx";
import { useDoneWhenTopics } from "./data.ts";
import { HistoryDialog } from "./HistoryDialog.tsx";
import { closeDoneWhen, type Draft, useDoneWhenAsk } from "./open.ts";

export function DoneWhenHost({ threadId }: { threadId: string }) {
  useDoneWhenTopics(threadId);
  const now = useDoneWhenAsk(threadId);
  if (!now) return null;
  const { ask } = now;
  const p = { threadId, open: now.open, onClose: closeDoneWhen };
  if (ask.kind === "add") return <CriterionDialog key={now.n} {...p} draft={ask.draft} />;
  const { criterion } = ask;
  if (ask.kind === "accept") return <AcceptDialog key={now.n} {...p} criterion={criterion} />;
  if (ask.kind === "history") return <HistoryDialog key={now.n} {...p} criterion={criterion} />;
  const draft: Draft = { kind: criterion.kind as Draft["kind"], text: criterion.text };
  return <CriterionDialog key={now.n} {...p} draft={draft} criterion={criterion} />;
}
