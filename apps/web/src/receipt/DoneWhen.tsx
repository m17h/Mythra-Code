// The Receipt's Done when (product.md §2.6): the task's criteria as this attempt stands on them now,
// not as it did when the Receipt was made. The lines and their actions are the thread's own.
import { useOffer, useStandings } from "../done-when/data.ts";
import dw from "../done-when/doneWhen.module.css";
import { idsOf, Lines } from "../done-when/Lines.tsx";
import { metLine } from "../done-when/model.ts";
import { askDoneWhen } from "../done-when/open.ts";
import { useShown } from "../done-when/reveal.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./Receipt.module.css";

export function DoneWhen({ threadId }: { threadId: string }) {
  const { shown, pins } = useOffer(threadId);
  const standings = useStandings(threadId);
  const box = useShown(idsOf(standings));
  if (!shown || standings.length === 0) return null;
  return (
    <section className={styles.sec} aria-labelledby="rc-done">
      <h2 className={styles.secHead} id="rc-done">
        Done when <span className={styles.meta}>{metLine(standings)}</span>
        {pins && (
          <Button
            size="sm"
            variant="ghost"
            icon="plus"
            aria-label="Add a criterion"
            className={styles.headEnd}
            onClick={() =>
              askDoneWhen({ threadId, kind: "add", draft: { kind: "statement", text: "" } })
            }
          >
            Add
          </Button>
        )}
      </h2>
      <div
        ref={box}
        tabIndex={-1}
        className={`${styles.rows} ${dw.lines} ${dw.shown}`}
        data-page=""
      >
        <Lines threadId={threadId} standings={standings} />
      </div>
    </section>
  );
}
