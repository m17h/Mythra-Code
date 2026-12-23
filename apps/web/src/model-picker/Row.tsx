// One line of the model picker: the model, which picks it, and its star, which doesn't. A favorite can
// also be dragged to another place.
import type { PointerEvent, ReactNode } from "react";
import { Icon } from "../ui/Icon.tsx";
import styles from "./ModelPicker.module.css";

/** Why new threads start with this model. */
const DEFAULT_TIP = {
  favorite:
    "New threads start with this model, because it's first in Favorites. A project can set its own.",
  provider: "New threads start with this model until you star one. A project can set its own.",
};

export function Row({
  label,
  icon,
  sub,
  aside,
  checked,
  why,
  stop,
  next,
  onFocus,
  onPick,
  star,
  standard,
  drag,
}: {
  label: string;
  icon?: ReactNode | undefined;
  sub?: string | undefined;
  /** Like `sub`, but the first to give way when the row is full. */
  aside?: string | undefined;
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
  /** The default for new threads, and what makes it so. */
  standard?: keyof typeof DEFAULT_TIP | undefined;
  /** It can be moved: this starts a drag. */
  drag?: ((event: PointerEvent<HTMLLIElement>) => void) | undefined;
}) {
  const tabIndex = stop ? 0 : -1;
  return (
    <li
      data-mp-row=""
      data-flip={drag && ""}
      data-next={next ? "" : undefined}
      className={styles.row}
      onFocus={onFocus}
      onPointerDown={drag}
    >
      <button
        type="button"
        data-mp-main=""
        tabIndex={tabIndex}
        aria-current={checked || undefined}
        aria-disabled={why ? true : undefined}
        aria-keyshortcuts={drag && "Alt+ArrowUp Alt+ArrowDown"}
        title={why}
        className={styles.main}
        onClick={() => !why && onPick()}
      >
        {icon && <span className={styles.logo}>{icon}</span>}
        <span className={styles.label}>{label}</span>
        {sub && <span className={styles.sub}>{sub}</span>}
        {aside && (
          <span className={styles.aside} title={aside}>
            {aside}
          </span>
        )}
        {standard && (
          <span className={styles.badge} data-tip={DEFAULT_TIP[standard]}>
            Default
          </span>
        )}
        {checked && (
          <span className={styles.tick}>
            <Icon name="check" size={14} />
          </span>
        )}
      </button>
      {drag && (
        <span
          aria-hidden="true"
          data-mp-grip=""
          data-tip="Drag to reorder, or Alt+↑ and Alt+↓"
          className={styles.grip}
        >
          <Icon name="grip" size={14} />
        </span>
      )}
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
