// Done when, under the message that set it (screens.md › Running thread; round 3.2, ia.md §8): one
// line per criterion with its glyph, what it says, how it was shown, and its actions, there on hover
// or focus. The same lines make the Receipt's section, where the actions always show and its head
// has the +.
import type { ReactNode } from "react";
import notes from "../thread-about/footnotes.module.css";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { LineActions } from "./Actions.tsx";
import { useOffer, useStandingsAt } from "./data.ts";
import styles from "./doneWhen.module.css";
import type { Criterion, Standing } from "./model.ts";
import { askDoneWhen } from "./open.ts";
import { useShown } from "./reveal.ts";
import { useActs } from "./useActs.ts";

/** The criteria a row holds, as one string: what `useShown` looks for. */
export const idsOf = (standings: readonly Standing[]): string =>
  standings.map((s) => s.criterion.id).join(" ");

export function CriterionText({ criterion }: { criterion: Pick<Criterion, "kind" | "text"> }) {
  return criterion.kind === "command" ? (
    <>
      <code>{criterion.text}</code> passes
    </>
  ) : (
    criterion.text
  );
}

/** One line per criterion. Under a row of the thread, a + on the last adds another in its place. */
export function Lines({
  threadId,
  standings,
  itemId,
}: {
  threadId: string;
  standings: readonly Standing[];
  /** The row they hang under. */
  itemId?: string | undefined;
}) {
  const { open, pins } = useOffer(threadId);
  const square = `${styles.act} ${styles.square}`;
  const add = (
    <button
      type="button"
      className={square}
      aria-label="Add a criterion"
      data-tip="Add a criterion"
      onClick={() =>
        askDoneWhen({
          threadId,
          kind: "add",
          draft: { kind: "statement", text: "", sourceItemId: itemId },
        })
      }
    >
      <Icon name="plus" size={12} />
    </button>
  );
  // The lines above keep its place free, so every line's actions stand in one column.
  const room = <span aria-hidden="true" className={`${square} ${styles.room}`} />;
  return standings.map((s, i) => (
    <Line key={s.criterion.id} threadId={threadId} standing={s} open={open}>
      {pins && itemId && (i === standings.length - 1 ? add : room)}
    </Line>
  ));
}

function Line({
  threadId,
  standing: s,
  open,
  children,
}: {
  threadId: string;
  standing: Standing;
  open: boolean;
  children: ReactNode;
}) {
  const acts = useActs(threadId, s);
  return (
    <div className={styles.line}>
      <span className={styles.mark} data-ghost={s.reading || undefined}>
        <StateGlyph kind={s.glyph} label={s.label} />
      </span>
      <span className={styles.said}>
        <span className={styles.text}>
          <CriterionText criterion={s.criterion} />
        </span>
        {s.how && <span className={styles.how}>{s.how}</span>}
        {acts.error && (
          <span role="alert" className={styles.error}>
            {acts.error}
          </span>
        )}
      </span>
      <LineActions threadId={threadId} standing={s} acts={acts} open={open} />
      {children}
    </div>
  );
}

/** "Done when" and its lines, as one row of a message's footnotes (a two-column grid). */
export function DoneWhenNote(p: Parameters<typeof Lines>[0]) {
  return (
    <div className={notes.note}>
      <span className={notes.label}>Done when</span>
      <div className={styles.lines}>
        <Lines {...p} />
      </div>
    </div>
  );
}

/**
 * The lines under a reply or a run's Work log: what was pinned from them (`itemIds`: the reply, or
 * the log's steps). Your own messages have theirs in MessageFootnotes, beside the follow-ups.
 */
export function DoneWhenUnder({ threadId, itemIds }: { threadId: string; itemIds: string }) {
  const { shown } = useOffer(threadId);
  const here = useStandingsAt(threadId, itemIds);
  const box = useShown(idsOf(here));
  if (!shown || !here.length) return null;
  const itemId = here.at(-1)?.criterion.sourceItemId ?? itemIds.split(" ")[0];
  return (
    <div ref={box} tabIndex={-1} className={`${notes.notes} ${styles.shown}`} data-side="start">
      <DoneWhenNote threadId={threadId} standings={here} itemId={itemId} />
    </div>
  );
}
