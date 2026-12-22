// What goes in a picker's menu: rows, sections, an inline segmented row, notes (primitives.md ›
// Menus, Pickers). In a panel the segmented row is a radio group, not menu items.
import { type KeyboardEvent, type ReactNode, useContext, useId } from "react";
import { PickerContext } from "./context.ts";
import styles from "./Picker.module.css";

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

export function PickerSection({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of items inside role="menu" (ARIA menu pattern)
    <div role="group" aria-labelledby={id}>
      <div id={id} className={styles.section}>
        {label}
      </div>
      {children}
    </div>
  );
}

/** A row of choices inside the menu (effort): one click, not a second menu. */
export function PickerSegmented<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T | undefined;
  onChange: (value: T) => void;
  disabled?: boolean | undefined;
}) {
  const { close, panel } = useContext(PickerContext);
  const stop = options.some((o) => o.value === value) ? value : options[0]?.value;
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const at = options.findIndex((o) => o.value === value);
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
      role={panel ? "radiogroup" : "group"}
      aria-label={label}
      className={styles.seg}
      onKeyDown={onKey}
    >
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
          onClick={() => {
            if (disabled) return;
            if (o.value !== value) onChange(o.value);
            close();
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function PickerFoot({ children }: { children: ReactNode }) {
  return <div className={styles.foot}>{children}</div>;
}

export function PickerSeparator() {
  return <hr className={styles.sep} />;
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
