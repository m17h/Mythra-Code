import { useContext, useEffect, useState } from "react";
import { FileDiff } from "lucide-react";
import { hostRead } from "../../lib/remote/remoteActions";
import type { CheckpointDiffResult, CheckpointListResult } from "../../lib/remote/wire-studio";
import { DiffText } from "../DiffView";
import { Button } from "../ui";
import { RemoteThreadContext } from "./RemoteRequests";

/** Read only on demand. Disconnecting or changing target removes the
 * preview and invalidates both reads, including a late list response. */
export function RemoteRunDiff({ turnId }: { turnId: string }) {
  const scope = useContext(RemoteThreadContext);
  if (!scope?.connected || !scope.workspaceId || turnId.length >= 256) return null;
  return <SavedDiff key={JSON.stringify([scope.device, scope.workspaceId, scope.threadId, turnId])}
    device={scope.device} name={scope.name} workspaceId={scope.workspaceId} threadId={scope.threadId} turnId={turnId} />;
}

function SavedDiff({ device, name, workspaceId, threadId, turnId }: {
  device: string; name: string; workspaceId: string; threadId: string; turnId: string;
}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ diff: CheckpointDiffResult; overlap: boolean } | string | null>(null);
  useEffect(() => {
    if (!open) return;
    let current = true;
    const target = { workspaceId, threadId };
    void hostRead<CheckpointListResult>(device, "checkpoint.list", target).then(async (list) => {
      if (!current) return;
      const matches = list.checkpoints.filter((item) => item.threadId === threadId && item.runTurnId === turnId
        && item.restorable?.before && item.restorable.after && item.status !== "safety");
      const match = matches[0];
      if (matches.length !== 1 || !match.id || typeof match.id !== "string") {
        setResult(`No matching saved diff was shared. Open Changes → Checkpoints on ${name} to browse its snapshots.`);
        return;
      }
      const diff = await hostRead<CheckpointDiffResult>(device, "checkpoint.diff", { ...target, checkpointId: match.id });
      if (!current) return;
      if (diff.checkpointId !== match.id || typeof diff.text !== "string" || typeof diff.truncated !== "boolean") throw new Error();
      setResult({ diff, overlap: match.overlappingRun === true });
    }).catch(() => {
      if (current) setResult(`Couldn’t read the saved diff on ${name}. Close the preview and try again.`);
    });
    return () => { current = false; };
  }, [device, name, open, threadId, turnId, workspaceId]);
  return <section className="worklog-remote-diff">
    <Button variant="ghost" size="sm" icon={FileDiff} aria-expanded={open} onClick={() => { setResult(null); setOpen(!open); }}>
      {open ? "Hide saved diff" : "Find saved diff"}
    </Button>
    {open && (result && typeof result !== "string" ? <>
      <small className="worklog-quiet">{result.overlap ? "Another task shared this folder. Its changes may be included." : "Folder changes between the two snapshots."}</small>
      {result.diff.truncated && <small className="worklog-quiet">Only part of this diff was shared.</small>}
      {result.diff.text ? <div className="checkpoint-preview"><DiffText text={result.diff.text} scrollLabel={`Saved diff on ${name}`} /></div>
        : !result.diff.truncated && <small className="worklog-quiet">No source changes recorded.</small>}
    </> : <small className="worklog-quiet" role="status">{result ?? `Looking for the saved diff on ${name}…`}</small>)}
  </section>;
}
