import type { ReactNode } from "react";
import { cx } from "./cx";
import type { IconComponent } from "./Icon";

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger" | "info";

/**
 * Badges have one grammar (02 P9.8): ink on its own tint, 4px radius, never a
 * capsule.
 * - `count`: 16 high, min-width 16, tabular ("3").
 * - `status` (default): 20 high, optional 6px dot or 12px icon ("● Done").
 * - `tag`: 16×16 mono letter (Git status M/A/U/D/R/!; see GitStatusBadge).
 * `outline` is the hollow variant ("Setup needed" vs filled "Needs approval").
 */
export function Badge({ children, tone = "neutral", kind = "status", outline = false, dot = false, icon: Glyph, className, title }: {
  children?: ReactNode;
  tone?: Tone;
  kind?: "count" | "status" | "tag";
  outline?: boolean;
  dot?: boolean;
  icon?: IconComponent;
  className?: string;
  title?: string;
}) {
  return (
    <span className={cx("ui-badge", `ui-badge-${kind}`, `tone-${tone}`, outline && "is-outline", kind === "count" && "ui-num", className)} title={title}>
      {dot && <i className="ui-badge-dot" aria-hidden="true" />}
      {Glyph && <Glyph size={12} aria-hidden="true" />}
      {children}
    </span>
  );
}

/** Git status letters and their tokens (04 P3). Untracked shows U, not N. */
const GIT: Record<string, { letter: string; label: string; token: string }> = {
  M: { letter: "M", label: "Modified", token: "--git-modified" },
  T: { letter: "T", label: "Type changed", token: "--git-modified" },
  A: { letter: "A", label: "Added", token: "--git-added" },
  "?": { letter: "U", label: "Untracked", token: "--git-untracked" },
  N: { letter: "U", label: "New file", token: "--git-untracked" },
  U: { letter: "U", label: "Untracked", token: "--git-untracked" },
  D: { letter: "D", label: "Deleted", token: "--git-deleted" },
  R: { letter: "R", label: "Renamed", token: "--git-renamed" },
  C: { letter: "C", label: "Copied", token: "--git-renamed" },
  "!": { letter: "!", label: "Conflict", token: "--git-conflict" },
};

/** The `--git-*` token for a status letter, for tinting a file name beside its badge. */
export function gitStatusToken(status: string): string {
  return GIT[status]?.token ?? "--muted";
}

/** A bare Git status letter in its `--git-*` colour; the meaning is the accessible name. */
export function GitStatusBadge({ status, label }: { status: string; label?: string }) {
  const entry = GIT[status] ?? { letter: status.slice(0, 1).toUpperCase(), label: status, token: "--muted" };
  return <span className="ui-git-status" role="img" aria-label={label ?? entry.label} title={label ?? entry.label} style={{ color: `var(${entry.token})` }}>{entry.letter}</span>;
}
