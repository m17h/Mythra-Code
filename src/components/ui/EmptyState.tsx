import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { cx } from "./cx";
import type { IconComponent } from "./Icon";

/**
 * The one empty state (02 P9.15, 06 A.1 #8): one glyph, a title that names
 * what is missing, one sentence that says what makes it appear, and at most
 * one action that does it. Sentence case, no full stop on the title.
 *
 * Sizes: `lg` (a whole pane; 20px icon in a 40px tile, heading title),
 * `md` (default: a section or a popover list), `inline` (one row-sized line
 * inside a card). The old names still work: `panel` = lg, `compact` = md.
 * `tone="danger"` is the error state: alert icon, a Retry-style action and
 * the error detail behind a "Details" disclosure.
 *
 * Pass `role="status"` when the empty state answers typing (a search with no
 * results) so screen readers hear it. Classes keep the `lm-empty` names that
 * custom themes target.
 */
export function EmptyState({
  icon: Glyph,
  title,
  text,
  action,
  variant,
  size,
  tone = "default",
  details,
  role,
  className = "",
  children,
}: {
  icon?: IconComponent | null;
  title: ReactNode;
  text?: ReactNode;
  action?: { label: string; onClick: () => void; icon?: IconComponent; primary?: boolean };
  /** Legacy size names. */
  variant?: "panel" | "compact" | "inline";
  size?: "lg" | "md" | "inline";
  tone?: "default" | "danger";
  /** Error detail, shown behind a "Details" disclosure. */
  details?: ReactNode;
  role?: "status";
  className?: string;
  children?: ReactNode;
}) {
  const resolved = size ?? (variant === "compact" ? "md" : variant === "inline" ? "inline" : variant === "panel" ? "lg" : "lg");
  const legacy = resolved === "lg" ? "panel" : resolved === "md" ? "compact" : "inline";
  const Icon = Glyph === null ? null : Glyph ?? (tone === "danger" ? CircleAlert : null);
  const ActionIcon = action?.icon;
  const iconSize = resolved === "inline" ? 14 : 20;
  return (
    <div className={cx("lm-empty", `lm-empty-${legacy}`, `ui-empty-${resolved}`, tone === "danger" && "is-danger", className)} role={role} aria-live={role ? "polite" : undefined}>
      {Icon && <span className="lm-empty-icon"><Icon size={iconSize} aria-hidden="true" /></span>}
      <strong className="lm-empty-title">{title}</strong>
      {text && <span className="lm-empty-text">{text}</span>}
      {children}
      {details && <details className="lm-empty-details"><summary>Details</summary><div>{details}</div></details>}
      {action && (
        <button type="button" className={cx("lm-empty-action", "ui-button", action.primary ? "ui-button-primary primary-button" : "ui-button-secondary secondary-button", "ui-button-md")} onClick={action.onClick}>
          {ActionIcon && <span className="ui-button-icon"><ActionIcon size={16} aria-hidden="true" /></span>}
          <span className="ui-button-label">{action.label}</span>
        </button>
      )}
    </div>
  );
}
