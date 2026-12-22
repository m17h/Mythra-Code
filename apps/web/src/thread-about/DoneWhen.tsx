// About › Done when: how much of it is met, and Show, which takes you to the lines themselves, under
// the messages that set them. You act on them there and only there (round 3.2, ia.md §8). With
// nothing pinned it says what it's for, and starts the first one.
import { selectItem } from "@mythra/client";
import { useSelector } from "../data/hooks.ts";
import { homeOf, useOffer, useStandings } from "../done-when/data.ts";
import { metLine } from "../done-when/model.ts";
import { askDoneWhen } from "../done-when/open.ts";
import { showCriterion } from "../done-when/reveal.ts";
import { Button } from "../ui/Button.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import styles from "./about.module.css";

export function DoneWhen({ threadId, close }: { threadId: string; close: () => void }) {
  const { shown, pins } = useOffer(threadId);
  const standings = useStandings(threadId);
  const next = standings.find((s) => !s.met) ?? standings[0];
  // They hang under your first message, unless one was pinned from somewhere else in the thread.
  const elsewhere = useSelector((s) => {
    const homes = standings.map((x) => homeOf(s, x.criterion, threadId));
    const first = selectItem(s, threadId, homes[0] ?? "")?.type === "user";
    return !first || homes.some((h) => h !== homes[0]);
  });
  if (!shown || (!next && !pins)) return null;
  return (
    <section className={styles.sec} aria-label="Done when">
      <div className={styles.secHead}>
        <span>Done when</span>
      </div>
      {next ? (
        <div className={styles.row}>
          <StateGlyph kind={next.met ? "passed" : "unverified"} label="" />
          <div className={styles.main}>
            <div className={styles.t}>{metLine(standings)}</div>
            <div className={styles.d}>
              Under {elsewhere ? "the messages that set them" : "your message"}, where you can
              re-run, sign off or add one.
            </div>
          </div>
          <div className={styles.acts}>
            <Button
              size="sm"
              onClick={() => {
                close();
                showCriterion(threadId, next.criterion.id);
              }}
            >
              Show
            </Button>
          </div>
        </div>
      ) : (
        <>
          <p className={styles.none}>
            Nothing pinned. Say what done means, and checks prove it before the thread lands.
          </p>
          <Button
            variant="ghost"
            size="sm"
            icon="plus"
            className={styles.add}
            onClick={() => {
              close();
              askDoneWhen({ threadId, kind: "add", draft: { kind: "statement", text: "" } });
            }}
          >
            Add a criterion
          </Button>
        </>
      )}
    </section>
  );
}
