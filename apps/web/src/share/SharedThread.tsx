// The page a thread is shared as, drawn with the timeline's own rows (timeline/RowView.tsx), every
// fold open, under a small head. The dialog draws it out of sight once and page.ts makes a file of
// what it drew, so a shared thread can't look different from the app's.
import { attemptTitle } from "@mythra/protocol";
import { MythraMark } from "../brand/MythraMark.tsx";
import { isChats } from "../data/chats.ts";
import { dayAndYear } from "../locale.ts";
import { Disclosure, TimelineContext, type TimelineEnv, Viewer } from "../timeline/context.ts";
import { RowView } from "../timeline/RowView.tsx";
import tl from "../timeline/timeline.module.css";
import type { Gathered, headOf } from "./gather.ts";
import styles from "./page.module.css";

class AllOpen extends Disclosure {
  override isOpen = () => true;
}

const nothing = () => {};

export const messageCount = (n: number) => `${n} ${n === 1 ? "message" : "messages"}`;

export function SharedThread({
  gathered,
  head: { thread, project },
}: {
  gathered: Gathered;
  head: ReturnType<typeof headOf>;
}) {
  const env: TimelineEnv = {
    threadId: gathered.threadId,
    checkoutId: null,
    openUrl: nothing,
    openLink: nothing,
    disclosure: new AllOpen(),
    viewer: new Viewer(),
    stills: gathered.stills,
  };
  const facts = [
    !project || isChats(project) ? "Chat" : project.name,
    dayAndYear(new Date()),
    messageCount(gathered.messages),
  ];
  return (
    <TimelineContext value={env}>
      <main className={styles.page}>
        <header className={`${tl.measure} ${styles.head}`}>
          <h1 className={styles.title}>{thread ? attemptTitle(thread) : "Thread"}</h1>
          <p className={styles.facts}>
            <span>{facts.join(" · ")}</span>
            <span className={styles.from}>
              <MythraMark size={16} />
              Shared from Mythra Code
            </span>
          </p>
        </header>
        {gathered.rows.map((row) => (
          <div key={row.key} className={`${tl.measure} ${styles.row}`}>
            <RowView row={row} />
          </div>
        ))}
      </main>
    </TimelineContext>
  );
}
