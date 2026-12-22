import { attemptLetter } from "@mythra/protocol";
import styles from "./attempts.module.css";

/** Another attempt at a task shares its title with the first: its letter tells them apart. */
export function Letter({ thread }: { thread: { label: string } }) {
  const letter = attemptLetter(thread);
  if (!letter) return null;
  return (
    <span className={styles.tile} role="img" aria-label={`Attempt ${letter}`}>
      {letter}
    </span>
  );
}
