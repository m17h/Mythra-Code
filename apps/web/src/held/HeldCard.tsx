// The card for a message that waits for the user's word after a restart, or because its delivery was
// never confirmed (screens.md, running thread 6). It looks and stands like the request card: the
// thread can't go on without an answer. What it says is in held.ts, what a press does in useHeld.ts.
import type { EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useThreadStatus } from "../data/hooks.ts";
import styles from "../Requests.module.css";
import { Button } from "../ui/Button.tsx";
import { type Held, type HeldChoice, heldOf } from "./held.ts";
import { useHeldAnswer, useHeldThread } from "./useHeld.ts";

/** Sending what the user wrote is ink, dropping it is quiet, and what they have to weigh is neither. */
export const HELD_LOOK: Record<HeldChoice, "key" | "ghost" | "default"> = {
  send: "key",
  goOn: "key",
  again: "default",
  arrived: "default",
  drop: "ghost",
};

export function HeldCard({ threadId }: { threadId: ThreadId }) {
  const status = useThreadStatus(threadId);
  const { thread, turn } = useHeldThread(threadId);
  const held = thread && heldOf(thread, turn);
  if (!held) return null;
  // Keyed by what waits, so a refusal's reason never outlives the message it was about.
  return (
    <section aria-label="Waiting for you" className={styles.requests} data-composer-cards="">
      <div key={turn?.id ?? threadId} className={styles.slot} data-composer-card="">
        <Card held={held} thread={thread} turn={turn} live={status?.phase === "live"} />
      </div>
    </section>
  );
}

function Card({
  held,
  thread,
  turn,
  live,
}: {
  held: Held;
  thread: EntityOf<"thread">;
  turn: EntityOf<"turn"> | undefined;
  live: boolean;
}) {
  const { answer, busy, disabled, error } = useHeldAnswer(thread, turn, live);
  return (
    <fieldset className={styles.card}>
      <legend className={styles.head}>
        <span className={styles.dot} aria-hidden="true" />
        <b>{held.title}</b>
      </legend>
      <div className={styles.body}>
        <p className={styles.why}>{held.why}</p>
        <div className={styles.actions}>
          {held.choices.map((c) => (
            <Button
              key={c.id}
              size="lg"
              variant={HELD_LOOK[c.id]}
              busy={busy === c.id}
              disabled={disabled}
              onClick={() => void answer(c.id)}
            >
              {c.label}
            </Button>
          ))}
        </div>
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </div>
    </fieldset>
  );
}
