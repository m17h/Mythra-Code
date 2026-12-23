// What a notice offers where Git stopped on a lock, as the engine recorded it: Remove lock while one is in
// the way, then Finish Keep while the index still waits for the kept files.
import type { ItemId, ThreadId } from "@mythra/protocol";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import type { ItemOf } from "../timeline/rows.ts";
import { GitFix } from "./GitFix.tsx";
import { RemoveLock } from "./RemoveLock.tsx";

type Notice = ItemOf<"notice">;

/** Whether the notice still has something to put right. */
export const needsFix = (item: Notice): boolean =>
  item.lock !== undefined || item.unfinishedKeep !== undefined;

export function NoticeFix({ item }: { item: Notice }) {
  if (item.lock !== undefined) return <RemoveLock threadId={item.threadId} lock={item.lock} />;
  return item.unfinishedKeep ? <FinishKeep item={item} /> : null;
}

function FinishKeep({ item }: { item: Notice }) {
  const client = useClient();
  return (
    <GitFix
      label="Finish Keep"
      tip="Updates Git's index to the kept commit. Your files stay as they are."
      allowed={useCanCall("attempt.finishKeep")}
      call={async () => {
        const args = { threadId: item.threadId as ThreadId, itemId: item.id as ItemId };
        await client.call("attempt.finishKeep", args);
      }}
    />
  );
}
