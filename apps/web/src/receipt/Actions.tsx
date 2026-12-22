import { CallError, type EntityOf } from "@mythra/client";
import type { ReceiptId, ThreadId } from "@mythra/protocol";
import { useRef, useState } from "react";
import { useCanTryAnother } from "../attempts/data.ts";
import { openTryAnother } from "../attempts/open.ts";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { useStandings } from "../done-when/data.ts";
import { metLine } from "../done-when/model.ts";
import { useCapability } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Icon } from "../ui/Icon.tsx";
import { isStale } from "./evidence.ts";
import { canStart, keepDraft, keepState } from "./keep.ts";
import { LandActions } from "./Land.tsx";
import { landRunning } from "./land.ts";
import styles from "./Receipt.module.css";
import { RequestChanges } from "./RequestChanges.tsx";

type Thread = EntityOf<"thread">;
type Receipt = EntityOf<"receipt">;
type CheckRun = EntityOf<"checkRun">;
type Lease = EntityOf<"checkout">["lease"];
export type Act = "keep" | "discard" | "markReviewed" | "hand" | "ask";

/**
 * The action bar (screens.md › Receipt): Keep (key), Request changes and Try another approach (each
 * its own dialog, open while the agent works), Mark reviewed and Discard; once kept, Land (Land.tsx).
 * Each gesture sends one command, once, at the thread revision on screen; the states shown are the
 * engine's (the thread's review state, its checkout's lease) plus the one command in flight. `done`
 * runs after an accepted command.
 */
export function Actions({
  thread,
  receipt,
  checkRuns,
  lease,
  done,
}: {
  thread: Thread;
  receipt: Receipt;
  checkRuns: readonly CheckRun[];
  lease: Lease | undefined;
  done: (act: Act, text: string) => void;
}) {
  const client = useClient();
  const canCall = useCanCall("attempt.keep");
  const lock = useRef(false);
  const [pending, setPending] = useState<Act | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Act, string>>>({});
  const [dialog, setDialog] = useState<"keep" | "discard" | null>(null);
  // The draft follows the thread's title until the message is edited.
  const [edited, setMessage] = useState<string | null>(null);
  const message = edited ?? keepDraft(receipt.keepMessage, thread);
  // The files moved on since the Receipt: Keep still commits what it shows, once you've said so.
  const stale = isStale(receipt);
  const standings = useStandings(thread.id);

  const keep = keepState({
    thread,
    receiptId: receipt.id,
    changedFiles: receipt.files.length,
    checkRuns,
    lease,
    canCall,
    committing: pending === "keep",
    error: errors.keep,
  });
  const open = canStart(keep) && pending === null;

  async function run(act: Act) {
    if (lock.current) return;
    lock.current = true;
    setPending(act);
    setErrors((e) => ({ ...e, [act]: undefined }));
    const threadId = thread.id as ThreadId;
    const receiptId = receipt.id as ReceiptId;
    const at = { expectRev: thread.rev };
    try {
      if (act === "keep") {
        const args = { threadId, receiptId, message, ...(stale ? { acceptStale: true } : {}) };
        const r = await client.call("attempt.keep", args, at);
        setDialog(null);
        done(act, `Kept as ${r.result.commit.slice(0, 7)} on ${r.result.branch}`);
      } else if (act === "discard") {
        await client.call("attempt.discard", { threadId }, at);
        setDialog(null);
        done(act, `Discarded attempt ${thread.label}`);
      } else {
        await client.call("attempt.markReviewed", { threadId, receiptId }, at);
        done(act, "Marked reviewed");
      }
    } catch (err) {
      const reason = err instanceof CallError ? err.message : String(err);
      setErrors((e) => ({ ...e, [act]: reason }));
    } finally {
      lock.current = false;
      setPending(null);
    }
  }

  const label = thread.label || "this attempt";
  // Nothing changed, nothing to commit: Keep isn't offered, and Mark reviewed is the one action.
  const nothing = keep.phase === "nothing";
  // Until it lands: a kept attempt can go on too, and what it does then is reviewed again.
  const asks =
    useCapability("findings") &&
    thread.state === "open" &&
    thread.land?.state !== "landed" &&
    !landRunning(thread.land);
  const changes = asks && <RequestChanges thread={thread} done={(text) => done("ask", text)} />;
  return (
    <div className={styles.actbar}>
      {keep.phase === "kept" ? (
        <>
          <span className={styles.state}>
            <Icon name="check-circle" size={14} />
            Kept{keep.commit ? ` as ${keep.commit.slice(0, 7)}` : ""}.
            {thread.land ? "" : " Nothing was pushed or merged."}
          </span>
          <span className={styles.end}>
            {changes}
            <LandActions thread={thread} done={(text) => done("hand", text)} />
          </span>
        </>
      ) : keep.phase === "discarded" ? (
        <>
          <span className={styles.state}>Discarded. The worktree stays until you remove it.</span>
          <span className={styles.end}>
            <TryAnother thread={thread} />
          </span>
        </>
      ) : (
        <>
          {!nothing && (
            <Button
              variant="key"
              busy={keep.phase === "committing"}
              disabled={!open}
              onClick={() => setDialog("keep")}
            >
              {keep.phase === "committing" ? "Committing" : `Keep ${label}`}
            </Button>
          )}
          {changes}
          {thread.review === "unreviewed" && (
            <Button
              variant={nothing ? "key" : "default"}
              busy={pending === "markReviewed"}
              disabled={!open}
              onClick={() => void run("markReviewed")}
            >
              Mark reviewed
            </Button>
          )}
          {thread.review === "reviewed" && <span className={styles.stateQuiet}>Reviewed</span>}
          <TryAnother thread={thread} />
          {nothing && (
            <span className={styles.stateQuiet}>
              Nothing to keep: this attempt changed no files.
            </span>
          )}
          {errors.markReviewed && (
            <span className={styles.reasonNeg} role="status">
              {errors.markReviewed}
            </span>
          )}
          {(keep.phase === "blocked" || keep.phase === "failed") && (
            <span
              className={keep.phase === "failed" ? styles.reasonNeg : styles.reason}
              role="status"
            >
              {keep.phase === "failed" ? `Keep failed: ${keep.reason}` : keep.reason}
            </span>
          )}
          <span className={styles.end}>
            <Button
              variant="ghost"
              negative
              disabled={!open}
              busy={pending === "discard"}
              onClick={() => setDialog("discard")}
            >
              Discard {label}
            </Button>
          </span>
        </>
      )}

      <Dialog
        open={dialog === "keep"}
        onClose={() => setDialog(null)}
        title={`Keep attempt ${label}`}
        description={
          stale
            ? "The files changed after this Receipt. Keep commits them as the Receipt shows them, on this attempt's branch; what changed since stays uncommitted. Nothing is pushed or merged."
            : "Makes a reviewed commit on this attempt's branch with exactly the files this Receipt shows. Changes made after it stay uncommitted. Nothing is pushed or merged."
        }
        actions={
          <>
            <Button onClick={() => setDialog(null)}>Cancel</Button>
            <Button
              variant="key"
              busy={keep.phase === "committing"}
              disabled={!message.trim() || !canStart(keep) || pending !== null}
              onClick={() => void run("keep")}
            >
              {keep.phase === "committing" ? "Committing" : stale ? "Keep it anyway" : "Keep"}
            </Button>
          </>
        }
      >
        <label className={styles.msgLabel} htmlFor="keep-message">
          Commit message
        </label>
        <textarea
          id="keep-message"
          spellCheck
          data-autofocus=""
          className={styles.msg}
          value={message}
          rows={5}
          onChange={(e) => setMessage(e.target.value)}
        />
        {standings.length > 0 && (
          <p className={styles.note}>
            Done when: {metLine(standings)} on the files as they are now.
          </p>
        )}
        {errors.keep && (
          <p className={styles.error} role="alert">
            {errors.keep}
          </p>
        )}
      </Dialog>

      <Dialog
        open={dialog === "discard"}
        onClose={() => setDialog(null)}
        alert
        title={`Discard attempt ${label}?`}
        description="Records that you won't keep it. Nothing is deleted: the worktree and its branch stay until you remove them."
        actions={
          <>
            <Button data-autofocus="" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button
              variant="key"
              negative
              busy={pending === "discard"}
              disabled={pending !== null}
              onClick={() => void run("discard")}
            >
              Discard
            </Button>
          </>
        }
      >
        {errors.discard && (
          <p className={styles.error} role="alert">
            {errors.discard}
          </p>
        )}
      </Dialog>
    </div>
  );
}

function TryAnother({ thread }: { thread: Thread }) {
  const another = useCanTryAnother(thread);
  if (!another.offered) return null;
  return (
    <Button disabled={another.disabled} onClick={() => openTryAnother(thread.id)}>
      Try another approach
    </Button>
  );
}
