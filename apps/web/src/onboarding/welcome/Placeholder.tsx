// The welcome's scene until brand/welcome-scene is in (Scene.tsx): the animated mark puts itself
// together in the brand's own light, with its outline closing in behind it.
import { useEffect, useRef } from "react";
import { AnimatedMythraLogo } from "../../brand/AnimatedMythraLogo.tsx";
import styles from "./Placeholder.module.css";

/** The words start while the mark's last pieces land. */
const SETTLED_MS = 620;

export function Placeholder({ onSettled }: { onSettled: () => void }) {
  const settled = useRef(onSettled);
  settled.current = onSettled;
  useEffect(() => {
    const timer = window.setTimeout(() => settled.current(), SETTLED_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div className={styles.scene}>
      <div className={styles.glow} aria-hidden="true" />
      <Echo />
      <div data-big-mark="" className={styles.logo}>
        <AnimatedMythraLogo />
      </div>
    </div>
  );
}

/** The mark's outline, larger than the window: the same four pieces, closing in behind it. */
function Echo() {
  return (
    <svg className={styles.echo} viewBox="0 0 1024 1024" aria-hidden="true" focusable="false">
      <path d="M495 344 685 229q15-9 30 0l119 71-195 127Z" />
      <path d="M704 385 834 300v329q0 17-15 26l-111 67q-20 12-20-12V408Z" />
      <path d="M414 405 610 522v217q0 15-13 23l-149 89q-23 14-23-14V454Z" />
      <path d="M190 159q15-9 30 0l395 235q23 14 6 34l-68 78q-12 14-28 4L329 393v316q0 20-17 30-12 7-24 0l-107-64q-17-10-17-30V184q0-17 14-25Z" />
    </svg>
  );
}
