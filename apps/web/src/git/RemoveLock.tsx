// "Remove lock", where Git stopped on a lock file (`index.lock`) that another Git command holds or left
// behind. One `git.removeLock` per click, never sent again on its own. The engine looks whether a Git
// command is still running and refuses then; what it said shows beside the button. Once the lock is gone
// the engine takes it off the record that named it, and the button goes with it.
import { CallError } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./RemoveLock.module.css";

/** A Git lock an error names, and the thread whose repository it's in. */
export interface GitLock {
  threadId: string;
  lock: string;
}

/** The lock a refused command ran into, or null. */
export function lockOf(err: unknown): GitLock | null {
  if (!(err instanceof CallError) || err.code !== "GIT_FAILED") return null;
  const d = err.details as { lock?: unknown; threadId?: unknown } | undefined;
  return typeof d?.lock === "string" && typeof d.threadId === "string"
    ? { lock: d.lock, threadId: d.threadId }
    : null;
}

export function RemoveLock({ threadId, lock, removed }: GitLock & { removed?: () => void }) {
  const client = useClient();
  const allowed = useCanCall("git.removeLock");
  const sent = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const run = async () => {
    if (sent.current) return;
    sent.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await client.call("git.removeLock", { threadId: threadId as ThreadId, lock });
      removed?.();
    } catch (err) {
      setRefusal(err instanceof CallError ? err.message : String(err));
    } finally {
      sent.current = false;
      setBusy(false);
    }
  };
  return (
    <span className={styles.row} data-share="skip">
      <Button
        size="sm"
        busy={busy}
        disabled={!allowed || busy}
        tip="Deletes the lock file, once Mythra has checked that no Git command is using it"
        onClick={() => void run()}
      >
        Remove lock
      </Button>
      {refusal && (
        <span className={styles.refusal} role="status">
          {refusal}
        </span>
      )}
    </span>
  );
}
