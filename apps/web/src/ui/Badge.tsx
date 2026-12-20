import type { ReactNode } from "react";
import styles from "./Badge.module.css";

/**
 * Counts and tags (primitives.md › Badges and counts). A count that changes pops: it is keyed by its
 * value, so each new number mounts fresh. No pill at zero.
 */

/** Neutral pill (the Agents button): agents never need you, so never the accent. */
export function CountPill({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <span key={n} className={`${styles.pill} ${styles.pop}`}>
      {n}
    </span>
  );
}

/** The Inbox count: bare text in --accent-text, the only accent in the sidebar. */
export function NeedsCount({ n, label }: { n: number; label: string }) {
  if (n <= 0) return null;
  return (
    <span key={n} className={`${styles.needs} ${styles.pop}`} role="img" aria-label={label}>
      {n}
    </span>
  );
}

/** A plain fact ("API key", "own worktree"); never a decorative status pill. */
export function Tag({ children }: { children: ReactNode }) {
  return <span className={styles.tag}>{children}</span>;
}
