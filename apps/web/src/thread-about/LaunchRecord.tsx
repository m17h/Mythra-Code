// Where the agent started a top-level thread (`mythra_thread_launch`), one quiet line in the
// launching thread: "Started <thread> in this project", the title a link. The launched thread is an
// ordinary thread in the sidebar; its requests are Morgan's, so they reach the Inbox as usual.
import type { EntityOf } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { useTimelineEnv } from "../timeline/context.ts";
import { Icon } from "../ui/Icon.tsx";
import styles from "./footnotes.module.css";
import { useProjectThreads } from "./threads.ts";
import { clock } from "./words.ts";

type Launch = EntityOf<"threadLaunch">;

export function LaunchRecord({ launches }: { launches: readonly Launch[] }) {
  const env = useTimelineEnv();
  const projectId = launches[0]?.projectId as ProjectId | undefined;
  const threads = useProjectThreads(
    projectId,
    launches.map((l) => l.threadId),
  );
  return launches.map((l) => (
    <div key={l.id} className={styles.rec}>
      <Icon name="compose" size={14} className={styles.recIcon} />
      <span className={styles.recText}>
        Started{" "}
        <button type="button" className={styles.link} onClick={() => env.openThread?.(l.threadId)}>
          {threads.get(l.threadId)?.title ?? "a new thread"}
        </button>{" "}
        in this project
      </span>
      <span className={styles.meta}>{clock(l.createdAt)}</span>
    </div>
  ));
}
