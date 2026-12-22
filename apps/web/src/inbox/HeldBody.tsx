import type { EntityOf } from "@mythra/client";
import { useEffect, useRef } from "react";
import { useSelector } from "../data/hooks.ts";
import { HELD_LOOK } from "../held/HeldCard.tsx";
import { type Held, type HeldChoice, heldOf } from "../held/held.ts";
import { useHeldAnswer } from "../held/useHeld.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import flow from "./Flow.module.css";
import styles from "./Inbox.module.css";
import { type DeskEntry, isHold } from "./model.ts";
import type { CardKeys } from "./RequestCard.tsx";

export interface HeldMessage {
  held: Held;
  thread: EntityOf<"thread">;
  turn: EntityOf<"turn"> | undefined;
}

/** What a hold's row asks, from its thread's open topic; null until that's here, and for the rest. */
export function useHeldMessage(): (entry: DeskEntry) => HeldMessage | null {
  const threads = useSelector((s) => s.entities.thread);
  const turns = useSelector((s) => s.entities.turn);
  return (entry) => {
    const thread = isHold(entry) && entry.threadId ? threads.get(entry.threadId) : undefined;
    if (!thread) return null;
    const turn = thread.activeTurnId ? turns.get(thread.activeTurnId) : undefined;
    const held = heldOf(thread, turn);
    return held && { held, thread, turn };
  };
}

/** The keys that answer a request, for the choices that mean the same. */
const KEYS: Partial<Record<HeldChoice, string>> = { send: "Ctrl+Enter", drop: "Ctrl+Backspace" };

/**
 * A held message, opened in place like a request (screens.md › Inbox): what it says, why it waits,
 * and what can become of it (held/held.ts). Only one that was never sent answers to the keys: sending
 * one that may have arrived already is for a deliberate press.
 */
export function HeldBody({
  held,
  thread,
  turn,
  live,
  bindKeys,
  seen,
  openThread,
}: HeldMessage & {
  live: boolean;
  bindKeys: (keys: CardKeys | null) => void;
  /** The user picked this row, or has had a moment to see it (view.ts). */
  seen: () => boolean;
  openThread: () => void;
}) {
  const { answer, busy, disabled, error } = useHeldAnswer(thread, turn, live);
  const latest = useRef(answer);
  latest.current = answer;
  const keyed = !disabled && held.choices.some((c) => c.id === "send");
  const id = `held:${turn?.id ?? thread.id}`;
  const about = held.message;
  useEffect(() => {
    if (!keyed) return;
    const run = (choice: HeldChoice) => () => void latest.current(choice);
    bindKeys({
      id,
      about,
      allow: { label: "Send it now", run: run("send") },
      deny: { label: "Don't send", run: run("drop") },
    });
    return () => bindKeys(null);
  }, [bindKeys, keyed, id, about]);

  return (
    <div className={styles.card}>
      {held.message && (
        <div className={flow.message}>
          <p>{held.message}</p>
        </div>
      )}
      <p className={styles.why}>{held.why}</p>
      <div className={styles.answers}>
        {held.choices.map((c) => {
          const kbd = keyed ? KEYS[c.id] : undefined;
          return (
            <Button
              key={c.id}
              variant={HELD_LOOK[c.id]}
              busy={busy === c.id}
              disabled={disabled}
              {...(kbd ? { kbd } : {})}
              onClick={() => {
                if (seen()) void answer(c.id);
              }}
            >
              {c.label}
            </Button>
          );
        })}
        <Button variant="ghost" className={styles.openThread} onClick={openThread}>
          Open thread
          <Icon name="arrow-right" size={14} />
        </Button>
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
