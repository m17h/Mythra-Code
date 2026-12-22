// What you set with a message hangs under it like a footnote (screens.md › Running thread, item 2;
// rule 18): "Done when" with one line per criterion (../done-when), and "Follow-up" with the thread
// it watches (a link) and when it reports back. Exactly what the engine reports: criteria pinned
// from this message (`sourceItemId`) and follow-ups set during its run (`ownerTurnId`).
import type { ProjectId } from "@mythra/protocol";
import { useOffer, useStandingsAt } from "../done-when/data.ts";
import dw from "../done-when/doneWhen.module.css";
import { DoneWhenNote, idsOf } from "../done-when/Lines.tsx";
import { useShown } from "../done-when/reveal.ts";
import { useTimelineEnv } from "../timeline/context.ts";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { useFollowUps, useThreadEntity } from "./data.ts";
import styles from "./footnotes.module.css";
import { useProjectThreads } from "./threads.ts";
import { type FollowUp, followUpState } from "./words.ts";

export function MessageFootnotes({
  threadId,
  itemId,
  turnId,
}: {
  threadId: string;
  itemId: string;
  turnId: string | undefined;
}) {
  const thread = useThreadEntity(threadId);
  const { shown } = useOffer(threadId);
  const here = useStandingsAt(threadId, itemId);
  const box = useShown(idsOf(here));
  const followUps = useFollowUps(threadId);
  const set = turnId ? followUps.filter((f) => f.ownerTurnId === turnId) : [];
  const criteria = shown && here.length > 0;
  if (!thread || (!criteria && !set.length)) return null;
  return (
    <div ref={box} tabIndex={-1} className={`${styles.notes} ${dw.shown}`}>
      {criteria && <DoneWhenNote threadId={threadId} standings={here} itemId={itemId} />}
      {set.length > 0 && (
        <div className={styles.note}>
          <span className={styles.label}>{set.length > 1 ? "Follow-ups" : "Follow-up"}</span>
          <span className={styles.values}>
            <FollowUpLines projectId={thread.projectId} followUps={set} />
          </span>
        </div>
      )}
    </div>
  );
}

function FollowUpLines({
  projectId,
  followUps,
}: {
  projectId: ProjectId;
  followUps: readonly FollowUp[];
}) {
  const threads = useProjectThreads(
    projectId,
    followUps.map((f) => f.threadId),
  );
  const env = useTimelineEnv();
  return followUps.map((f) => {
    const state = followUpState(f);
    const title = threads.get(f.threadId)?.title ?? "a thread in this project";
    return (
      <span key={f.id} className={styles.line}>
        <StateGlyph kind={state.glyph} label={state.label} />
        <span className={styles.text}>
          <button
            type="button"
            className={styles.link}
            onClick={() => env.openThread?.(f.threadId)}
          >
            {title}
          </button>{" "}
          {state.text}
        </span>
      </span>
    );
  });
}
