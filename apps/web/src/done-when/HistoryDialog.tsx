// A criterion's history on this attempt (M4.2: history is kept): every text it had, and under each,
// what was found while it stood, newest first. What no longer counts is a ghost, and says why.
import type { CriterionId, ThreadId } from "@mythra/protocol";
import { useSelector } from "../data/hooks.ts";
import { useEngineQuery } from "../project/data.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { checkRunsOf } from "./data.ts";
import styles from "./doneWhen.module.css";
import { CriterionText } from "./Lines.tsx";
import {
  type CheckRun,
  type Criterion,
  staleWords,
  type Verdict,
  verdictGlyph,
  verdictLabel,
  verdictWords,
  when,
} from "./model.ts";

export function HistoryDialog({
  threadId,
  criterion,
  open,
  onClose,
}: {
  threadId: string;
  criterion: Criterion;
  open: boolean;
  onClose: () => void;
}) {
  const past = useEngineQuery("criteria.history", {
    criterionId: criterion.id as CriterionId,
    threadId: threadId as ThreadId,
  });
  const runs = useSelector((s) => checkRunsOf(s.entities.checkRun, threadId));
  const now = new Date();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title="History"
      description="What this criterion said, and what was found on this attempt."
      actions={
        <Button data-autofocus="" onClick={onClose}>
          Close
        </Button>
      }
    >
      {past.error && (
        <p className={styles.problem} role="alert">
          {past.error}
        </p>
      )}
      {past.data?.versions.map((v, i, all) => {
        const found = past.data?.evaluations.filter((e) => e.criterionVersion === v.version) ?? [];
        return (
          <section key={v.version} className={styles.version} aria-label={`Version ${v.version}`}>
            <div className={styles.versionHead}>
              <span>
                {i === 0 ? "Now" : `Until ${when(all[i - 1]?.at, now)}`}
                {all.length > 1 && ` · version ${v.version}`}
              </span>
              <span>
                {v.version === 1 ? "added" : "edited"} {when(v.at, now)}
              </span>
            </div>
            <p className={styles.versionText}>
              <CriterionText criterion={{ kind: criterion.kind, text: v.text }} />
            </p>
            {found.map((e) => (
              <Past key={e.id} verdict={e} runs={runs} now={now} />
            ))}
            {found.length === 0 && (
              <p className={styles.hint}>Nothing was found while it said this.</p>
            )}
          </section>
        );
      })}
    </Dialog>
  );
}

function Past({ verdict, runs, now }: { verdict: Verdict; runs: readonly CheckRun[]; now: Date }) {
  const why = verdict.revokedAt
    ? `taken back ${when(verdict.revokedAt, now)}`
    : staleWords(verdict.freshness);
  return (
    <div className={styles.past} data-ghost={why ? "" : undefined}>
      <StateGlyph kind={verdictGlyph(verdict)} label={verdictLabel(verdict)} />
      <span>
        {verdictWords(verdict, runs, now)}
        {why && <span className={styles.why}>, {why}</span>}
      </span>
    </div>
  );
}
