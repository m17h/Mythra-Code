import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

/**
 * Card (02 P9.9): --surface-card, 1px border, 10px radius, padding 16
 * (`compact` 12). Rows inside are full-bleed with hairline separators
 * (`CardRow`). Never put a card inside a card. `selectable` cards (theme
 * tiles) hover to the strong border and show an accent ring when selected.
 */
export function Card({ title, description, actions, children, compact = false, selectable = false, selected = false, className, ...rest }: Omit<HTMLAttributes<HTMLElement>, "title"> & {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  compact?: boolean;
  selectable?: boolean;
  selected?: boolean;
}) {
  return (
    <section className={cx("ui-card", compact && "is-compact", selectable && "is-selectable", selected && "is-selected", className)} {...rest}>
      {(title || actions) && <header className="ui-card-header">
        <div className="ui-card-heading">
          {title && <h3 className="ui-card-title">{title}</h3>}
          {description && <p className="ui-card-description">{description}</p>}
        </div>
        {actions && <div className="ui-card-actions">{actions}</div>}
      </header>}
      {children}
    </section>
  );
}

/** A full-bleed row inside a Card: title + description on the left, a control on the right (min 52px). */
export function CardRow({ title, description, control, children, className }: { title?: ReactNode; description?: ReactNode; control?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cx("ui-card-row", className)}>
      {(title || description) && <div className="ui-card-row-copy">
        {title && <div className="ui-card-row-title">{title}</div>}
        {description && <div className="ui-card-row-description">{description}</div>}
      </div>}
      {children}
      {control && <div className="ui-card-row-control">{control}</div>}
    </div>
  );
}
