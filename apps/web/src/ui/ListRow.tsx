import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import styles from "./ListRow.module.css";

/**
 * A list row (primitives.md › List rows): the status glyph column, the title, and the age or count
 * on the right, tabular. Hover reveals `actions` over the meta (also on :focus-within). Current:
 * `--fill-selected` and `aria-current`. Rows render as buttons or, with `href`, as links.
 */
interface ListRowProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title"> {
  glyph?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  /** Shown over the meta on hover or focus. */
  actions?: ReactNode;
  current?: boolean;
  /** "strong": a project head (medium weight, --text-1). "child": an indented sub-row with a guide. */
  tone?: "default" | "strong" | "child";
  /** Dim it: stale (--ghost). */
  stale?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function ListRow({
  glyph,
  title,
  meta,
  actions,
  current,
  tone = "default",
  stale,
  className,
  ...rest
}: ListRowProps) {
  return (
    <div
      className={[styles.wrap, actions && styles.hasActions, stale && styles.stale, className]
        .filter(Boolean)
        .join(" ")}
    >
      <button
        type="button"
        className={`${styles.row} ${tone !== "default" ? styles[tone] : ""}`}
        aria-current={current ? "page" : undefined}
        {...rest}
      >
        {glyph}
        <span className={styles.title} data-truncate="">
          {title}
        </span>
        {meta !== undefined && <span className={styles.meta}>{meta}</span>}
      </button>
      {actions && <span className={styles.actions}>{actions}</span>}
    </div>
  );
}
