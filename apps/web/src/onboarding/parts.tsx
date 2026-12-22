// The parts every step is built from: its heading, and its buttons in the bar at the foot.
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "../ui/Button.tsx";
import { useFlow } from "./flow.ts";
import styles from "./Onboarding.module.css";

export function Head({ title, lead }: { title: string; lead: ReactNode }) {
  return (
    <header className={styles.stepHead}>
      <h1 className={styles.title} tabIndex={-1} data-step-title="">
        {title}
      </h1>
      <p className={styles.lead}>{lead}</p>
    </header>
  );
}

/**
 * A step's buttons. The one marked `data-primary` is what Enter presses too. A step that's sliding
 * away gives the bar up at once.
 */
export function Actions({
  current,
  note,
  skip,
  children,
}: {
  current: boolean;
  note?: string | undefined;
  /** Going on without doing this step. */
  skip?: { label: string; run: () => void } | undefined;
  children: ReactNode;
}) {
  const { foot } = useFlow();
  if (!current || !foot) return null;
  return createPortal(
    <>
      {note && <span className={styles.footNote}>{note}</span>}
      {skip && (
        <Button variant="ghost" size="lg" onClick={skip.run}>
          {skip.label}
        </Button>
      )}
      {children}
    </>,
    foot,
  );
}
