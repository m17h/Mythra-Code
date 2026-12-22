// The live line at the end of the timeline while the thread's agent works (screens.md, running
// thread 7): spinner, what the engine says it's doing, and the time since the turn started. It shows
// only the activity the engine reports; the clock counts from the engine's timestamp and never
// decides anything.
import type { EntityOf } from "@mythra/client";
import { Spinner } from "./icons.tsx";
import { useElapsed } from "./RunRow.tsx";
import type { Turn } from "./rows.ts";
import styles from "./timeline.module.css";

export interface Live {
  text: string;
  needsYou: boolean;
}

const HOLD: Record<string, string> = {
  checkoutQuarantined: "Held: its checkout is quarantined",
  providerUnavailable: "Held: the provider is unavailable",
};

export function liveLine(thread: EntityOf<"thread">, agentsAtWork: number): Live | null {
  const agents = `${agentsAtWork} ${agentsAtWork === 1 ? "agent" : "agents"}`;
  switch (thread.activity) {
    case "starting":
      return { text: "Starting", needsYou: false };
    case "running":
      return { text: "Working", needsYou: false };
    case "stopping":
      return { text: "Stopping", needsYou: false };
    case "checking":
      return { text: "Running checks", needsYou: false };
    case "queued":
      return { text: "Queued", needsYou: false };
    case "waitingChildren":
      return {
        text: agentsAtWork ? `Waiting on ${agents}` : "Waiting on its agents",
        needsYou: false,
      };
    case "waitingOnYou":
      return { text: "Waiting for your answer", needsYou: true };
    case "held":
      // Its card says so, with the choices (held/HeldCard.tsx).
      if (thread.hold?.reason === "engineRestart") return null;
      // Nothing runs while a thread is held: it waits on you (the Inbox files it under Needs
      // you), so no spinner. With no thread hold, it's a queued message the queue row explains.
      return {
        text: HOLD[thread.hold?.reason ?? ""] ?? "Held: a queued message waits for you",
        needsYou: true,
      };
    default:
      return null;
  }
}

export function LiveLine({ line, turn }: { line: Live; turn: Turn | undefined }) {
  const elapsed = useElapsed(turn?.startedAt, turn?.endedAt);
  return (
    <div
      className={line.needsYou ? `${styles.live} ${styles.liveNeeds}` : styles.live}
      role="status"
    >
      <span className={styles.glyph}>
        {line.needsYou ? <span className={styles.needsDot} /> : <Spinner />}
      </span>
      <span>{line.text}</span>
      {elapsed && (
        <>
          <span className={styles.sepDot} aria-hidden="true" />
          <span className={styles.num}>{elapsed}</span>
        </>
      )}
    </div>
  );
}
