// An expandable settings row (primitives.md › Expandable rows): what it is, its state in one line and
// the control or action people reach for; the rest opens under it. The whole row is the opener, with
// the controls at its end above it. What follows moves down with a FLIP. `Line` is one line of what a
// row opens onto: its label, what it says and its controls, in columns shared by every line.
import { type ReactNode, useId, useRef } from "react";
import { flushSync } from "react-dom";
import { flip } from "../frame/flip.ts";
import { Icon } from "../ui/Icon.tsx";
import styles from "./Fold.module.css";
import { InfoGlyph, Problem } from "./parts.tsx";

/** The part of a page its folds move within: opening one slides everything after it. */
export function Folds({ children }: { children: ReactNode }) {
  return <div data-folds="">{children}</div>;
}

export function Fold({
  icon,
  title,
  state,
  end,
  problem,
  open,
  onToggle,
  children,
}: {
  icon: ReactNode;
  title: string;
  /** One line, cut with a tooltip when it doesn't fit. */
  state: ReactNode;
  /** Controls at the row's end, usable without opening it. */
  end?: ReactNode;
  /** A refusal of one of those controls, shown whether or not it's open. */
  problem?: string | undefined;
  open: boolean;
  onToggle: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  function toggle() {
    const page = root.current?.closest<HTMLElement>("[data-folds]");
    if (!page) return onToggle(!open);
    flip(page, () => flushSync(() => onToggle(!open)));
  }
  return (
    <div ref={root} className={styles.fold} data-flip="">
      <div className={styles.head}>
        <button
          type="button"
          className={styles.opener}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={toggle}
        >
          <span className={styles.icon}>{icon}</span>
          <span className={styles.text}>
            <span className={styles.title}>{title}</span>
            <span className={styles.state}>{state}</span>
          </span>
          <span className={styles.chevron}>
            <Icon name="chevron-down" size={14} />
          </span>
        </button>
        {end && <div className={styles.end}>{end}</div>}
      </div>
      {problem && (
        <div className={styles.problem}>
          <Problem>{problem}</Problem>
        </div>
      )}
      {open && (
        <section id={id} className={styles.body} aria-label={title}>
          {children}
        </section>
      )}
    </div>
  );
}

export function Line({
  label,
  tone,
  help,
  children,
  end,
}: {
  label: ReactNode;
  /** `head`: it heads the lines under it. `fact`: something to look up, quieter than the rest. */
  tone?: "head" | "fact";
  /** Longer help, behind an info mark. */
  help?: string | undefined;
  children?: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className={styles.line} data-tone={tone}>
      <div className={styles.label}>
        {label}
        {help && <Help text={help} />}
      </div>
      <div className={styles.value}>{children}</div>
      {end && <div className={styles.lineEnd}>{end}</div>}
    </div>
  );
}

/** Longer help that isn't worth a line on the page: an info mark, its text on hover or focus. */
export function Help({ text }: { text: string }) {
  return (
    <button type="button" className={styles.help} aria-label={text} data-tip={text}>
      <InfoGlyph />
    </button>
  );
}
