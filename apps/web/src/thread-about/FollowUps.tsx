// About › Follow-ups: what this thread's agent asked to hear back about, newest last. Each row
// names the thread it watches (Open goes there), when it reports back, and the agent's note. An
// open one can be cancelled until its result goes out (followups.md FU6). Cancel sends the
// follow-up's revision, so a follow-up that fired meanwhile is refused instead of cancelled blind.
import type { FollowUpId, ProjectId } from "@mythra/protocol";
import { useCommand } from "../data/commands.ts";
import { Button } from "../ui/Button.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import styles from "./about.module.css";
import { useFollowUps } from "./data.ts";
import { useProjectThreads } from "./threads.ts";
import { type FollowUp, followUpState } from "./words.ts";

export function FollowUps({
  threadId,
  projectId,
  openThread,
}: {
  threadId: string;
  projectId: ProjectId;
  openThread: (threadId: string) => void;
}) {
  const followUps = useFollowUps(threadId);
  const threads = useProjectThreads(
    projectId,
    followUps.map((f) => f.threadId),
  );
  const open = followUps.filter((f) => followUpState(f).open).length;
  return (
    <section className={styles.sec} aria-label="Follow-ups">
      <div className={styles.secHead}>
        <span>{followUps.length > 1 ? "Follow-ups" : "Follow-up"}</span>
        {followUps.length > 1 && <span className={styles.meta}>{open} open</span>}
      </div>
      {followUps.length === 0 && (
        <p className={styles.none}>
          None. When the agent starts a thread and asks to hear back, it shows here.
        </p>
      )}
      {followUps.map((f) => (
        <FollowUpRow
          key={f.id}
          followUp={f}
          title={threads.get(f.threadId)?.title ?? "A thread in this project"}
          openThread={openThread}
        />
      ))}
    </section>
  );
}

function FollowUpRow({
  followUp: f,
  title,
  openThread,
}: {
  followUp: FollowUp;
  title: string;
  openThread: (threadId: string) => void;
}) {
  const cancel = useCommand("followUp.cancel");
  const state = followUpState(f);
  return (
    <>
      <div className={styles.row}>
        <StateGlyph kind={state.glyph} label={state.label} />
        <div className={styles.main}>
          <div className={styles.t}>{title}</div>
          <div className={styles.d}>
            {state.text.charAt(0).toUpperCase() + state.text.slice(1)}
            {f.note ? ` · ${f.note}` : ""}
          </div>
        </div>
        <div className={styles.acts}>
          {state.open && (
            <button
              type="button"
              className={styles.linkBtn}
              disabled={cancel.disabled}
              aria-label={`Cancel the follow-up on ${title}`}
              onClick={() =>
                void cancel.run({ followUpId: f.id as FollowUpId }, { expectRev: f.rev })
              }
            >
              {cancel.pending ? "Cancelling…" : "Cancel"}
            </button>
          )}
          <Button size="sm" onClick={() => openThread(f.threadId)}>
            Open
          </Button>
        </div>
      </div>
      {cancel.error && <p className={styles.err}>{cancelError(cancel.error)}</p>}
    </>
  );
}

/** A refused cancel says why in words; the engine's code stays visible for a bug report. */
function cancelError(error: string): string {
  if (error.startsWith("REVISION_CONFLICT") || error.startsWith("INVALID_STATE")) {
    return "It changed before the cancel arrived (it may have fired). Nothing was cancelled.";
  }
  return error;
}
