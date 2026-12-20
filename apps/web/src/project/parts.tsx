import type { ReactNode } from "react";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import styles from "./parts.module.css";

export { styles as parts };

export function SectionHead({ title, sub }: { title: string; sub?: ReactNode }) {
  return (
    <>
      <h2 className={styles.setTitle}>{title}</h2>
      {sub && <p className={styles.setSub}>{sub}</p>}
    </>
  );
}

export function Group({
  title,
  meta,
  children,
}: {
  title?: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={styles.group}>
      {title && (
        <h3 className={styles.groupTitle}>
          {title}
          {meta && <span className={styles.groupMeta}>{meta}</span>}
        </h3>
      )}
      {children}
    </section>
  );
}

export function Rows({ children }: { children: ReactNode }) {
  return <div className={styles.rows}>{children}</div>;
}

export function Row({
  title,
  desc,
  children,
  col,
}: {
  title: ReactNode;
  desc?: ReactNode;
  children?: ReactNode;
  col?: boolean;
}) {
  return (
    <div className={col ? `${styles.row} ${styles.rowCol}` : styles.row}>
      <div className={styles.rowText}>
        <div className={styles.rowTitle}>{title}</div>
        {desc && <div className={styles.rowDesc}>{desc}</div>}
      </div>
      {children && <div className={styles.rowEnd}>{children}</div>}
    </div>
  );
}

export function Switch({
  on,
  label,
  onChange,
  disabled,
}: {
  on: boolean;
  label: string;
  onChange: (on: boolean) => void;
  disabled?: boolean | undefined;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={styles.switch}
      disabled={disabled}
      onClick={() => onChange(!on)}
    />
  );
}

export interface CardOption<T extends string> {
  value: T;
  title: string;
  desc: string;
  tag?: string | undefined;
}

/** Preset cards: one choice from a few, each with a sentence (round 3.2 `.preset`). */
export function Cards<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly CardOption<T>[];
  value: T | undefined;
  onChange: (v: T) => void;
  disabled?: boolean | undefined;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={styles.presets}>
      {options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: a card is a button in a radiogroup (round 3.2 .preset)
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={styles.preset}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          <span className={styles.presetTitle}>{o.title}</span>
          <span className={styles.presetDesc}>{o.desc}</span>
          {o.tag && <span className={styles.tag}>{o.tag}</span>}
        </button>
      ))}
    </div>
  );
}

/** A choice spelled out in a sentence (round 3.2 `.choice`). */
export function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly CardOption<T>[];
  value: T | undefined;
  onChange: (v: T) => void;
  disabled?: boolean | undefined;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={styles.choices}>
      {options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: a choice row is a button in a radiogroup (round 3.2 .choice)
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={styles.choice}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          <span className={styles.radio} aria-hidden="true" />
          <span className={styles.choiceText}>
            <span className={styles.presetTitle}>
              {o.title}
              {o.tag && <span className={styles.tag}> {o.tag}</span>}
            </span>
            <span className={styles.presetDesc}>{o.desc}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

export function Stepper({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (n: number) => void;
  disabled?: boolean | undefined;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a stepper is two buttons around a value, labelled as one group
    <div className={styles.stepper} role="group" aria-label={label}>
      <button
        type="button"
        aria-label={`Fewer: ${label}`}
        disabled={disabled || value <= min}
        onClick={() => onChange(Math.max(min, value - step))}
      >
        −
      </button>
      <span className={styles.stepperValue} aria-live="polite">
        {value}
      </span>
      <button
        type="button"
        aria-label={`More: ${label}`}
        disabled={disabled || value >= max}
        onClick={() => onChange(Math.min(max, value + step))}
      >
        +
      </button>
    </div>
  );
}

export function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading">
      <div className={styles.skeleton} />
      <div className={styles.skeleton} />
    </div>
  );
}

export function Problem({ text, retry }: { text: string; retry?: (() => void) | undefined }) {
  return (
    <p className={styles.error} role="alert">
      <Icon name="x-circle" size={14} />
      <span>{text}</span>
      {retry && (
        <Button size="sm" variant="ghost" onClick={retry}>
          Try again
        </Button>
      )}
    </p>
  );
}

export function Calm({ children }: { children: ReactNode }) {
  return <p className={styles.calm}>{children}</p>;
}
