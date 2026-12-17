import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { cx } from "./cx";
import { useTooltip } from "./Tooltip";

/**
 * List row (02 P9.10).
 * - `single` (32): [icon 16] label … meta [actions]
 * - `double` (52): title + context line on the left, a mark and meta on the
 *   right. The inbox-style thread card is this variant (Morgan: always two
 *   lines, never one).
 * Hover actions appear on hover or focus-within as an overlay over the meta,
 * so the label width never changes. The selected row is the fill alone,
 * never a coloured bar at its left edge. The label shows its full text in a tooltip only when it
 * is actually truncated.
 */
export function ListRow({
  variant = "single",
  icon,
  label,
  context,
  meta,
  mark,
  actions,
  selected = false,
  current = false,
  nav = false,
  status,
  className,
  ref,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  variant?: "single" | "double";
  icon?: ReactNode;
  label: ReactNode;
  /** Second line (double rows). */
  context?: ReactNode;
  /** Right-aligned tertiary text (timestamps, counts). */
  meta?: ReactNode;
  /** Right slot for a provider mark or status glyph (16px). */
  mark?: ReactNode;
  /** Hover/focus actions (24px IconButtons); rendered outside the row button. */
  actions?: ReactNode;
  selected?: boolean;
  /** "You are here" without being the selection: semibold text, no fill. */
  current?: boolean;
  nav?: boolean;
  /** Left 16px status slot (PixelStatus); reserved so text never shifts. */
  status?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}) {
  const plainLabel = typeof label === "string" ? label : undefined;
  const { triggerProps, tooltip } = useTooltip({ content: plainLabel, onlyWhenTruncated: true, disabled: !plainLabel });
  return (
    <div className={cx("ui-list-row", `ui-list-row-${variant}`, selected && "is-selected", current && "is-current", nav && "is-nav", actions != null && "has-actions", className)}>
      <button
        ref={(node) => { triggerProps.ref(node); if (typeof ref === "function") ref(node); else if (ref) (ref as { current: HTMLButtonElement | null }).current = node; }}
        type="button"
        aria-current={selected ? "true" : undefined}
        className="ui-list-row-main"
        onPointerEnter={triggerProps.onPointerEnter}
        onPointerLeave={triggerProps.onPointerLeave}
        onFocus={triggerProps.onFocus}
        onBlur={triggerProps.onBlur}
        {...rest}
      >
        {status !== undefined && <span className="ui-list-row-status">{status}</span>}
        {icon && <span className="ui-list-row-icon">{icon}</span>}
        <span className="ui-list-row-copy">
          <span className="ui-list-row-label ui-truncate">{label}</span>
          {variant === "double" && context != null && <span className="ui-list-row-context ui-truncate">{context}</span>}
        </span>
        {(meta != null || mark != null) && <span className="ui-list-row-end">
          {mark != null && <span className="ui-list-row-mark">{mark}</span>}
          {meta != null && <span className="ui-list-row-meta ui-num">{meta}</span>}
        </span>}
      </button>
      {actions != null && <div className="ui-list-row-actions">{actions}</div>}
      {tooltip}
    </div>
  );
}
