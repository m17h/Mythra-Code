// Under the new-thread composer (M4.6): the worktree a new thread gets would go over the disk budget.
// Only said, never in the way: the thread starts all the same.
import { Note } from "../composer/parts.tsx";
import { Button } from "../ui/Button.tsx";
import { useDiskWarning } from "./data.ts";
import { openDiskSpace } from "./open.ts";

export function DiskNote({ projectId }: { projectId: string }) {
  const warning = useDiskWarning(projectId, 1);
  if (!warning) return null;
  return (
    <Note>
      {warning}{" "}
      <Button size="sm" variant="ghost" onClick={openDiskSpace}>
        Disk space…
      </Button>
    </Note>
  );
}
