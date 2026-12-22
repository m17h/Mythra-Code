// The parts every Settings section is built from (round 3.2 pages.css .srow, base.css .switch,
// visuals.css .choice): a section head, groups of rows (one bordered list under a 13 px title, never a
// card in a card), switches, radio cards and the select opener for pickers.
import { type KeyboardEvent, type ReactNode, useId } from "react";
import type { OpenerProps } from "../ui/Picker/index.ts";
import styles from "./Settings.module.css";

export function SectionHead({
  title,
  sub,
  end,
}: {
  title: string;
  sub: string;
  /** A control for the whole section, at the right. */
  end?: ReactNode;
}) {
  const text = (
    <>
      <h2 className={styles.setTitle}>{title}</h2>
      <p className={styles.setSub}>{sub}</p>
    </>
  );
  if (!end) return text;
  return (
    <div className={styles.setHead}>
      <div>{text}</div>
      {end}
    </div>
  );
}

export function Group({ title, children }: { title?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className={styles.group} aria-labelledby={title ? id : undefined}>
      {title && (
        <h3 id={id} className={styles.groupTitle}>
          {title}
        </h3>
      )}
      <div className={styles.rows}>{children}</div>
    </section>
  );
}

export function Row({
  title,
  desc,
  children,
  disabled,
  icon,
}: {
  title: ReactNode;
  desc?: ReactNode;
  children?: ReactNode;
  disabled?: boolean | undefined;
  icon?: ReactNode;
}) {
  return (
    <div className={styles.row} aria-disabled={disabled || undefined}>
      <div className={styles.rowText}>
        <div className={styles.rowTitle}>
          {icon}
          {title}
        </div>
        {desc && <div className={styles.rowDesc}>{desc}</div>}
      </div>
      {children && <div className={styles.rowEnd}>{children}</div>}
    </div>
  );
}

/** A switch: the knob springs, the track changes at once. Space and Enter toggle it. */
export function Switch({
  checked,
  label,
  onChange,
  disabled,
}: {
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
  disabled?: boolean | undefined;
}) {
  return (
    <button
      type="button"
      role="switch"
      className={styles.switch}
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

/** Radio cards with a sentence each, for a choice whose consequences need spelling out. */
export function Choices<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: readonly { value: T; title: string; desc: string; tag?: string }[];
  onChange: (v: T) => void;
  disabled?: boolean | undefined;
}) {
  const at = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const step =
      e.key === "ArrowDown" || e.key === "ArrowRight"
        ? 1
        : e.key === "ArrowUp" || e.key === "ArrowLeft"
          ? -1
          : 0;
    if (!step || disabled) return;
    e.preventDefault();
    const i = (at + step + options.length) % options.length;
    const next = options[i];
    if (!next) return;
    onChange(next.value);
    e.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")[i]?.focus();
  }
  return (
    <div role="radiogroup" aria-label={label} className={styles.choices} onKeyDown={onKey}>
      {options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: a radio card is a button in a radiogroup (primitives.md)
        <button
          key={o.value}
          type="button"
          role="radio"
          className={styles.choice}
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          <span className={styles.radio} aria-hidden="true" />
          <span className={styles.choiceText}>
            <span className={styles.choiceTitle}>
              {o.title}
              {o.tag && <span className={styles.tag}>{o.tag}</span>}
            </span>
            <span className={styles.choiceDesc}>{o.desc}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** The opener of a settings picker: the current value and a chevron, in a hairline box. */
export function SelectOpener({
  props,
  label,
  children,
  mono,
}: {
  props: OpenerProps;
  label: string;
  children: ReactNode;
  mono?: boolean | undefined;
}) {
  return (
    <button {...props} className={styles.select} aria-label={label}>
      <span className={mono ? `${styles.selectValue} ${styles.mono}` : styles.selectValue}>
        {children}
      </span>
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" className={styles.chev}>
        <path
          d="M3.75 6.25 8 10.5l4.25-4.25"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

/** A refusal under the control it belongs to: what went wrong, in words. */
export function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p className={styles.problem} role="alert">
      {children}
    </p>
  );
}

export function InfoGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" className={styles.info}>
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 7.25v3.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="5" r="0.9" fill="currentColor" />
    </svg>
  );
}

/**
 * Status never by colour alone: a glyph, a word, a colour. `todo` is a step the user hasn't taken
 * yet (a key to add): a dashed ring in the quiet ink, never the fault colour.
 */
export function StatusLine({
  ok,
  todo,
  children,
}: {
  ok: boolean;
  todo?: boolean | undefined;
  children: ReactNode;
}) {
  const pending = todo && !ok;
  return (
    <span className={ok ? styles.ok : pending ? styles.todo : styles.notOk}>
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <circle
          cx="8"
          cy="8"
          r="6.25"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          {...(pending ? { strokeDasharray: "2.6 2.3" } : {})}
        />
        {pending ? null : ok ? (
          <path
            d="m5.4 8.2 1.8 1.8 3.5-3.7"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <path
            d="M8 4.75v3.75M8 11h0"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        )}
      </svg>
      <span>{children}</span>
    </span>
  );
}
