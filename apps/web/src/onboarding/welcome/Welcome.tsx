// The welcome: a scene over the whole window (Scene.tsx), then the words and one button over it once
// the scene has settled. Skip, in the top bar, is there all along (Onboarding.tsx).
import { type CSSProperties, useEffect, useState } from "react";
import { motionReduced } from "../../theme/tokens.ts";
import { Button } from "../../ui/Button.tsx";
import { useFlow } from "../flow.ts";
import { Scene, SETTLE_LIMIT_MS } from "./Scene.tsx";
import styles from "./Welcome.module.css";

const WORDS = ["Welcome", "to", "Mythra", "Code"];

/** Coming back to the welcome doesn't make anyone wait for it again. */
let seen = false;

export function Welcome({ current }: { current: boolean }) {
  const { next, leave, kind } = useFlow();
  const [shown, setShown] = useState(() => seen || motionReduced());
  useEffect(() => {
    if (shown) {
      seen = true;
      return;
    }
    const timer = window.setTimeout(() => setShown(true), SETTLE_LIMIT_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  return (
    <div className={styles.welcome}>
      <div className={styles.scene}>
        <Scene onSettled={() => setShown(true)} />
      </div>
      <div className={styles.words} data-shown={shown ? "" : undefined}>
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
        <div className={styles.actions} inert={!shown}>
          <Button
            variant="key"
            size="lg"
            className={styles.start}
            data-primary={current && shown ? "" : undefined}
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
