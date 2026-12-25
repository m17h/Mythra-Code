import { useState } from "react";
import styles from "./DevPage.module.css";
import type { Player } from "./player.ts";
import { SETTLED_AT, STARTS_AT } from "./timeline.ts";
import { WelcomeScene } from "./WelcomeScene.tsx";

declare global {
  interface Window {
    /** Development only: the scene's clock, for screenshots and timing. */
    welcomeScene?: Player;
  }
}

/**
 * `#/dev/welcome-scene`: the scene alone, waiting for its click, with a clock to drag (`?bare` hides
 * the controls). Replay waits again.
 * Development builds only (main.tsx).
 */
export function DevPage() {
  const [run, setRun] = useState(0);
  const [player, setPlayer] = useState<Player | null>(null);
  const [started, setStarted] = useState(false);
  const [settled, setSettled] = useState(false);
  const replay = () => {
    setStarted(false);
    setSettled(false);
    setRun(run + 1);
  };
  const mode = () => {
    const el = document.documentElement;
    el.dataset.mode = el.dataset.mode === "light" ? "dark" : "light";
  };
  return (
    <div className={styles.page}>
      <WelcomeScene
        key={run}
        onStart={() => setStarted(true)}
        onSettled={() => setSettled(true)}
        onPlayer={(made) => {
          window.welcomeScene = made;
          setPlayer(made);
        }}
      />
      {!window.location.hash.includes("?bare") && (
        <div className={styles.bar}>
          <button type="button" onClick={replay}>
            Replay
          </button>
          <button type="button" onClick={() => player?.hold(null)}>
            Run
          </button>
          <button type="button" onClick={mode}>
            Light or dark
          </button>
          <input
            type="range"
            aria-label="Moment"
            min={STARTS_AT}
            max={SETTLED_AT + 6}
            step={0.01}
            defaultValue={STARTS_AT}
            onChange={(event) => player?.hold(Number(event.target.value))}
          />
          <span>{settled ? "Settled" : started ? "Playing" : "Waiting"}</span>
        </div>
      )}
    </div>
  );
}
