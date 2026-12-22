// One line of the model picker: the model, which picks it, and its star, which doesn't.
import type { ReactNode } from "react";
import { Icon } from "../ui/Icon.tsx";
import styles from "./ModelPicker.module.css";

export function Row({
  label,
  icon,
  sub,
  checked,
  why,
  stop,
  next,
  onFocus,
  onPick,
  star,
}: {
  label: string;
  icon?: ReactNode | undefined;
  sub?: string | undefined;
  checked: boolean;
  /** Why it can't be picked. */
  why?: string | undefined;
  /** The list's Tab stop. */
  stop: boolean;
  /** Enter in the search field picks this one. */
  next?: boolean | undefined;
  onFocus: () => void;
  onPick: () => void;
  star?: { on: boolean; blocked: string | undefined; toggle: () => void } | undefined;
}) {
  const tabIndex = stop ? 0 : -1;
  return (
    <li data-mp-row="" data-next={next ? "" : undefined} className={styles.row} onFocus={onFocus}>
      <button
        type="button"
        data-mp-main=""
        tabIndex={tabIndex}
        aria-current={checked || undefined}
        aria-disabled={why ? true : undefined}
        title={why}
        className={styles.main}
        onClick={() => !why && onPick()}
      >
        {icon && <span className={styles.logo}>{icon}</span>}
        <span className={styles.label}>{label}</span>
        {sub && <span className={styles.sub}>{sub}</span>}
        {checked && (
          <span className={styles.tick}>
            <Icon name="check" size={14} />
          </span>
        )}
      </button>
      {star && (
        <button
          type="button"
          data-mp-star=""
          tabIndex={tabIndex}
          aria-label={star.on ? `Remove ${label} from favorites` : `Add ${label} to favorites`}
          aria-disabled={star.blocked ? true : undefined}
          title={star.blocked}
          data-on={star.on ? "" : undefined}
          className={styles.star}
          onClick={star.toggle}
        >
          <Icon name={star.on ? "star-filled" : "star"} size={14} />
        </button>
      )}
    </li>
  );
}
