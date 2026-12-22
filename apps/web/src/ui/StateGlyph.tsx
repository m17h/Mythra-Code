import { useRef } from "react";
import { Icon, type IconSize, Spinner } from "./Icon.tsx";
import styles from "./StateGlyph.module.css";

/**
 * One meaning per glyph, everywhere (primitives.md › State glyphs). Status never relies on colour
 * alone: each glyph has a shape and a name for assistive tech. Keyed by kind, so a changed glyph
 * mounts fresh and pops in.
 */
export type GlyphKind =
  | "needs" // a thread's own agent asks: the only accent in any list
  | "working" // working, or waiting on its agents
  | "review" // ready to review
  | "failed" // a check or a run failed
  | "passed" // a check passed
  | "accepted" // a check failed and you accepted it (M4.1): a failure still, never a pass
  | "queued" // queued; a follow-up waiting
  | "unverified" // a statement nobody has proven yet
  | "done" // a sub-agent is done (grey, never green)
  | "stopped" // a sub-agent was stopped
  | "live"; // Run is up

export const GLYPH_LABEL: Record<GlyphKind, string> = {
  needs: "Needs you",
  working: "Working",
  review: "Ready to review",
  failed: "Failed",
  passed: "Passed",
  accepted: "Failed, accepted by you",
  queued: "Queued",
  unverified: "Not proven yet",
  done: "Done",
  stopped: "Stopped",
  live: "Running",
};

function Mark({ kind, size, pop }: { kind: GlyphKind; size: IconSize; pop: string }) {
  switch (kind) {
    case "needs":
      return <span className={`${styles.dot} ${styles.needs} ${pop}`} />;
    case "review":
      return <span className={`${styles.dot} ${styles.review} ${pop}`} />;
    case "live":
      return <span className={`${styles.dot} ${styles.live} ${pop}`} />;
    case "working":
      return <Spinner size={size} />;
    case "failed":
      return (
        <span className={`${styles.failed} ${pop}`}>
          <Icon name="x-circle" size={size} />
        </span>
      );
    case "passed":
      return (
        <span className={`${styles.passed} ${pop}`}>
          <Icon name="check-circle" size={size} />
        </span>
      );
    case "accepted":
      return (
        <span className={`${styles.quiet} ${pop}`}>
          <Icon name="x-circle" size={size} />
        </span>
      );
    case "queued":
      return (
        <span className={styles.quiet}>
          <Icon name="clock" size={size} />
        </span>
      );
    case "unverified":
      return (
        <span className={styles.quiet}>
          <Icon name="circle" size={size} />
        </span>
      );
    case "done":
      return (
        <span className={`${styles.quiet} ${pop}`}>
          <Icon name="check" size={size} />
        </span>
      );
    case "stopped":
      return (
        <span className={styles.quiet}>
          <Icon name="stop" size={size} />
        </span>
      );
  }
}

/** The status column: always `--glyph-col` wide, so glyphs align across every list. */
export function StateGlyph({
  kind,
  size = 14,
  label,
}: {
  kind: GlyphKind | null;
  size?: IconSize;
  /** Read out instead of the default word; pass "" when the row already says it. */
  label?: string;
}) {
  const name = kind ? (label ?? GLYPH_LABEL[kind]) : "";
  // Pop only when the glyph changes under the eye, not when a list first draws.
  const seen = useRef({ kind, changed: false });
  if (seen.current.kind !== kind) seen.current = { kind, changed: true };
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is img whenever there is a label
    <span className={styles.glyph} role={name ? "img" : undefined} aria-label={name || undefined}>
      {kind && (
        <Mark
          key={kind}
          kind={kind}
          size={size}
          pop={seen.current.changed ? (styles.pop ?? "") : ""}
        />
      )}
    </span>
  );
}
