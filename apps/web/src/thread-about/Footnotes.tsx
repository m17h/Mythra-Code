// What you set with a message hangs under it like a footnote (screens.md › Running thread, item 2;
// rule 18): "Done when" with one line per criterion and its glyph, and "Follow-up" with the thread
// it watches (a link) and when it reports back. Exactly what the engine reports: criteria pinned
// from this message (`sourceItemId`) and follow-ups set during its run (`ownerTurnId`).
import type { ProjectId } from "@mythra/protocol";
import { useTimelineEnv } from "../timeline/context.ts";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { useCapability, useCriteria, useFollowUps, useTask, useThreadEntity } from "./data.ts";
import styles from "./footnotes.module.css";
import { useProjectThreads } from "./threads.ts";
import {
  type Criterion,
  criterionState,
  type FollowUp,
  followUpState,
  latestEvaluation,
} from "./words.ts";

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
  const criteriaOn = useCapability("criteria");
  useTask(criteriaOn ? thread?.taskId : undefined);
  const { criteria, evaluations } = useCriteria(thread?.taskId, threadId);
  const followUps = useFollowUps(threadId);
  const mine = criteria.filter((c) => c.sourceItemId === itemId);
  const set = turnId ? followUps.filter((f) => f.ownerTurnId === turnId) : [];
  if (!thread || (!mine.length && !set.length)) return null;
  return (
    <div className={styles.notes}>
      {mine.length > 0 && (
        <div className={styles.note}>
          <span className={styles.label}>Done when</span>
          <span className={styles.values}>
            {mine.map((c) => (
              <CriterionLine
                key={c.id}
                criterion={c}
                state={criterionState(c, latestEvaluation(c, evaluations, threadId))}
              />
            ))}
          </span>
        </div>
      )}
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

export function CriterionText({ criterion }: { criterion: Criterion }) {
  return criterion.kind === "command" ? (
    <>
      <code>{criterion.text}</code> passes
    </>
  ) : (
    criterion.text
  );
}

function CriterionLine({
  criterion,
  state,
}: {
  criterion: Criterion;
  state: ReturnType<typeof criterionState>;
}) {
  return (
    <span className={styles.line} title={state.detail}>
      <StateGlyph kind={state.glyph} label={state.label} />
      <span className={styles.text}>
        <CriterionText criterion={criterion} />
      </span>
    </span>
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
