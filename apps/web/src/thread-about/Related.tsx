// About › Threads: how this thread is linked to others, each a link. The thread whose agent
// launched it, the thread it was handed off from, the attempt that continues it (A2), the other
// attempts at its task (A, B, …), and the top-level threads its agent launched. Only links the
// engine reports; nothing is guessed.
import type { EntityOf } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import type { ReactNode } from "react";
import { useAttempts } from "../attempts/data.ts";
import { threadGlyph } from "../frame/threads.ts";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import styles from "./about.module.css";
import { useLaunches } from "./data.ts";
import { useListedThreads, useProjectThreads } from "./threads.ts";
import { clock } from "./words.ts";

type Thread = EntityOf<"thread">;

interface Link {
  key: string;
  threadId: string;
  /** The words around the title: "Started by the agent in", "Continued in". */
  lead: string;
  at?: string | undefined;
}

export function Related({
  thread,
  openThread,
}: {
  thread: Thread;
  openThread: (threadId: string) => void;
}) {
  const { launches, launchedBy } = useLaunches(thread.id);
  const listed = useListedThreads(thread.projectId as ProjectId);
  // AboutThread keeps the task's topic open, which brings them.
  const attempts = useAttempts(thread.taskId);
  const links: Link[] = [];
  if (launchedBy) {
    links.push({
      key: `by:${launchedBy.id}`,
      threadId: launchedBy.launcherThreadId,
      lead: "Started by the agent in",
      at: launchedBy.createdAt,
    });
  }
  if (thread.lineage.kind === "handoff") {
    links.push({ key: "from", threadId: thread.lineage.from, lead: "Handed off from" });
  }
  for (const t of listed) {
    if (t.lineage.kind === "handoff" && t.lineage.from === thread.id) {
      links.push({
        key: `next:${t.id}`,
        threadId: t.id,
        lead: `Continued as ${t.label} in`,
        at: t.createdAt,
      });
    }
  }
  for (const t of attempts) {
    if (t.id === thread.id || links.some((l) => l.threadId === t.id)) continue;
    links.push({
      key: `a:${t.id}`,
      threadId: t.id,
      lead: `Attempt ${t.label} at the same task`,
      at: t.createdAt,
    });
  }
  for (const l of launches) {
    links.push({
      key: `l:${l.id}`,
      threadId: l.threadId,
      lead: "Its agent started",
      at: l.createdAt,
    });
  }
  const threads = useProjectThreads(
    thread.projectId as ProjectId,
    links.map((l) => l.threadId),
  );
  if (!links.length) return null;
  return (
    <section className={styles.sec} aria-label="Linked threads">
      <div className={styles.secHead}>
        <span>Threads</span>
      </div>
      {links.map((l) => {
        const t = threads.get(l.threadId);
        return (
          <Row key={l.key} glyph={t ? threadGlyph(t) : null} at={l.at}>
            <div className={styles.d}>{l.lead}</div>
            <button
              type="button"
              className={styles.threadLink}
              onClick={() => openThread(l.threadId)}
            >
              {t?.title ?? "A thread in this project"}
            </button>
          </Row>
        );
      })}
    </section>
  );
}

function Row({
  glyph,
  at,
  children,
}: {
  glyph: ReturnType<typeof threadGlyph>;
  at: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className={styles.row}>
      <StateGlyph kind={glyph} />
      <div className={styles.main}>{children}</div>
      {at && <span className={`${styles.meta} ${styles.acts}`}>{clock(at)}</span>}
    </div>
  );
}
