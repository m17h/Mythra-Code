// What goes in a picker's menu: rows, sections, an inline segmented row, notes (primitives.md ›
// Menus, Pickers). In a panel the segmented row is a radio group, not menu items.
import { type KeyboardEvent, type ReactNode, useContext, useRef } from "react";
import { PickerContext } from "./context.ts";
import styles from "./Picker.module.css";
import { useThumb } from "./thumb.ts";

export function PickerItem({
  checked,
  disabled,
  reason,
  icon,
  sub,
  onSelect,
  children,
}: {
  checked: boolean;
  disabled?: boolean | undefined;
  /** Why it's disabled, shown in its tooltip. */
  reason?: string | undefined;
  icon?: ReactNode | undefined;
  sub?: ReactNode | undefined;
  onSelect: () => void;
  children: ReactNode;
}) {
  const { close } = useContext(PickerContext);
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      title={disabled ? reason : undefined}
      tabIndex={-1}
      data-pick-stop=""
      className={styles.item}
      onClick={() => {
        if (disabled) return;
        if (!checked) onSelect();
        close();
      }}
    >
      {icon && <span className={styles.icon}>{icon}</span>}
      <span className={styles.label}>{children}</span>
      {sub && <span className={styles.sub}>{sub}</span>}
      {checked && <Tick />}
    </button>
  );
}

/**
 * A row of choices inside the menu (effort): one click, not a second menu. Choosing leaves the picker
 * open, so the choice can be seen and changed again; the thumb glides to it.
 */
export function PickerSegmented<T extends string>({
  label,
  description,
  options,
  value,
  onChange,
  onMenu,
  disabled,
  scope = "",
}: {
  label: string;
  /** What a screen reader adds to the label. */
  description?: string | undefined;
  options: readonly {
    value: T;
    label: string;
    /** A tag over the choice ("Default"). */
    badge?: string | undefined;
    tip?: string | undefined;
    /** What a screen reader adds to its name. */
    description?: string | undefined;
  }[];
  value: T | undefined;
  onChange: (value: T) => void;
  /** A right-click on a choice, or the menu key or Shift+F10 while it has focus. */
  onMenu?: ((value: T) => void) | undefined;
  disabled?: boolean | undefined;
  /** What the choice is for (the model): when it changes, the thumb is put in its place, not glided. */
  scope?: string | undefined;
}) {
  const { panel } = useContext(PickerContext);
  const row = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  useThumb(row, thumb, value, JSON.stringify([scope, ...options.map((o) => o.value)]));
  const stop = options.some((o) => o.value === value) ? value : options[0]?.value;
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const at = options.findIndex((o) => o.value === stop);
    const next =
      options[(at + (event.key === "ArrowRight" ? 1 : -1) + options.length) % options.length];
    if (!next || disabled) return;
    onChange(next.value);
    const row = event.currentTarget;
    requestAnimationFrame(() =>
      row.querySelector<HTMLElement>(`[data-value="${CSS.escape(next.value)}"]`)?.focus(),
    );
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useAriaPropsSupportedByRole: the role is radiogroup, or group in a menu (ARIA menu pattern)
    <div
      ref={row}
      role={panel ? "radiogroup" : "group"}
      aria-label={label}
      aria-description={description}
      className={styles.seg}
      data-badged={options.some((o) => o.badge) ? "" : undefined}
      data-disabled={disabled ? "" : undefined}
      onKeyDown={onKey}
    >
      <span ref={thumb} className={styles.segThumb} aria-hidden="true" hidden />
      {options.map((o) => (
        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is radio or menuitemradio
        <button
          key={o.value}
          type="button"
          role={panel ? "radio" : "menuitemradio"}
          aria-checked={o.value === value}
          aria-disabled={disabled || undefined}
          tabIndex={panel && o.value === stop ? 0 : -1}
          data-value={o.value}
          data-pick-stop={o.value === stop ? "" : undefined}
          data-pick-text={label}
          data-tip={o.tip}
          aria-description={o.description}
          onClick={() => {
            if (!disabled && o.value !== value) onChange(o.value);
          }}
          onContextMenu={(event) => {
            if (!onMenu) return;
            event.preventDefault();
            if (!disabled) onMenu(o.value);
          }}
        >
          {o.label}
          {o.badge && <span className={styles.segBadge}>{o.badge}</span>}
        </button>
      ))}
    </div>
  );
}

export function PickerFoot({ children }: { children: ReactNode }) {
  return <div className={styles.foot}>{children}</div>;
}

function Tick() {
  return (
    <svg className={styles.tick} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.5 8.5l3 3 6-7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
