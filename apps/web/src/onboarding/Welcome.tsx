// The welcome: the mark puts itself together, the words follow it, and one button starts.
import type { CSSProperties } from "react";
import { AnimatedMythraLogo } from "../brand/AnimatedMythraLogo.tsx";
import { Button } from "../ui/Button.tsx";
import { useFlow } from "./flow.ts";
import styles from "./Welcome.module.css";

const WORDS = ["Welcome", "to", "Mythra", "Code"];

export function Welcome({ current }: { current: boolean }) {
  const { next, leave, kind } = useFlow();
  return (
    <div className={styles.welcome}>
      <div className={styles.glow} aria-hidden="true" />
      <Echo />
      <div className={styles.hero}>
        <div data-big-mark="" className={styles.logo}>
          <AnimatedMythraLogo />
        </div>
        <h1 className={styles.title} tabIndex={-1} data-step-title="">
          {WORDS.map((w, i) => (
            <span key={w} style={{ "--n": i } as CSSProperties}>
              {w}
              {i < WORDS.length - 1 && " "}
            </span>
          ))}
        </h1>
        <p className={styles.lead}>
          Your coding agents, working side by side on your projects. You hand out the work, and you
          decide what lands.
        </p>
        <div className={styles.actions}>
          <Button
            variant="key"
            size="lg"
            className={styles.start}
            data-primary={current ? "" : undefined}
            onClick={next}
          >
            Get started
          </Button>
          {kind === "first" && (
            <Button variant="ghost" onClick={leave}>
              Look around first
            </Button>
          )}
        </div>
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
