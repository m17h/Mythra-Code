// The full-size view's frame: the bar (kind, title, meta, Preview/Source, actions, Close), the stage
// and the footer (caption, where it came from, the pager).
import type { ReactNode } from "react";
import styles from "./viewer.module.css";

/** The bar, the stage and the footer every kind shares. */
export function Layout({
  icon,
  title,
  meta,
  tabs,
  actions,
  closeButton,
  stage,
  caption,
  where,
  pager,
  onBackdrop,
}: {
  icon: ReactNode;
  title: string;
  meta: string;
  tabs?: ReactNode;
  actions?: ReactNode;
  closeButton: ReactNode;
  stage: ReactNode;
  caption?: string | undefined;
  where: ReactNode;
  pager: ReactNode;
  onBackdrop: () => void;
}) {
  return (
    <>
      <header className={styles.bar} data-chrome data-window-drag>
        <span className={styles.kindIcon}>{icon}</span>
        <div className={styles.t}>
          <span className={styles.title}>{title}</span>
          <span className={styles.meta}>{meta}</span>
        </div>
        {tabs}
        <span className={styles.spacer} />
        {actions}
        {/* The hairline divides actions from Close; with no actions it would divide nothing. */}
        {actions ? <span className={styles.sep} /> : null}
        {closeButton}
      </header>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the backdrop click mirrors Esc */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: as above */}
      <div
        className={styles.body}
        onClick={(e) => {
          if (e.target === e.currentTarget) onBackdrop();
        }}
      >
        {stage}
      </div>
      <footer className={styles.foot} data-chrome>
        <p className={styles.cap}>
          {caption}
          <span className={styles.where}>{where}</span>
        </p>
        {pager}
      </footer>
    </>
  );
}
