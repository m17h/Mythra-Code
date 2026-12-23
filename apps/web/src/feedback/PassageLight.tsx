import type { RefObject } from "react";
import styles from "./feedback.module.css";
import { useLitPassage } from "./reveal.ts";

/** The light over a passage a card or a search asked for, in the message's own `box`: it fades once. */
export function PassageLight({
  itemId,
  box,
}: {
  itemId: string;
  box: RefObject<HTMLElement | null>;
}) {
  const { lit, done } = useLitPassage(itemId, box);
  if (!lit) return null;
  return (
    <div key={lit.key} className={styles.light} aria-hidden="true" onAnimationEnd={done}>
      {lit.lines.map((line) => (
        <span key={`${line.top}:${line.left}`} style={line} />
      ))}
    </div>
  );
}
