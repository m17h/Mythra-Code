import { type InputHTMLAttributes, type KeyboardEvent, type Ref, useId } from "react";
import styles from "./Field.module.css";

/**
 * Inputs (primitives.md › Inputs): a labelled text field whose error says what's wrong and how to
 * fix it, and the segmented control whose thumb glides to the chosen option. Spelling is checked only
 * where the field asks for it: most hold a command, a path or a key.
 */
export function TextField({
  label,
  hint,
  error,
  spellCheck = false,
  ref,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  ref?: Ref<HTMLInputElement>;
}) {
  const id = useId();
  const note = `${id}-note`;
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <input
        ref={ref}
        id={id}
        className={styles.input}
        spellCheck={spellCheck}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? note : undefined}
        {...rest}
      />
      {(error || hint) && (
        <p id={note} className={error ? styles.error : styles.hint}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
  size,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean | undefined;
  /** `sm`: the small control height, for a choice set inside a dense row. */
  size?: "sm" | undefined;
}) {
  const at = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const next = options[(at + step + options.length) % options.length];
    if (!step || !next || disabled) return;
    e.preventDefault();
    onChange(next.value);
    const buttons = e.currentTarget.querySelectorAll<HTMLElement>("[role=radio]");
    buttons[(at + step + options.length) % options.length]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={size === "sm" ? `${styles.seg} ${styles.segSm}` : styles.seg}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      onKeyDown={onKey}
    >
      <span
        className={styles.thumb}
        aria-hidden="true"
        style={{
          width: `calc((100% - 4px) / ${options.length})`,
          transform: `translateX(${at * 100}%)`,
        }}
      />
      {options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: a segmented control is buttons in a radiogroup (primitives.md)
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
