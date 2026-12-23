// The welcome: the scene over the whole window (brand/welcome-scene), then the words and one button under
// its mark once it has settled. Until then there's nothing to press: the scene can't be skipped.
import type { CSSProperties } from "react";
import { WelcomeScene } from "../../brand/welcome-scene/index.ts";
import { Button } from "../../ui/Button.tsx";
import { useFlow } from "../flow.ts";
import styles from "./Welcome.module.css";

/** Someone new, and someone who used Mythra before this setup existed. */
const TEXT = {
  first: {
    title: "Welcome to Mythra Code",
    lead: "Your coding agents, working side by side on your projects. You hand out the work, and you decide what lands.",
  },
  returning: {
    title: "Welcome to the new Mythra Code",
    lead: "Rebuilt from the ground up. Your coding agents work side by side on your projects, and you decide what lands.",
  },
};

export function Welcome({ current }: { current: boolean }) {
  const { next, leave, kind, welcomed, onWelcomed, returning } = useFlow();
  const { title, lead } = TEXT[returning ? "returning" : "first"];
  const words = title.split(" ");

  return (
    <div className={styles.welcome}>
      <WelcomeScene
        onSettled={onWelcomed}
        onPlayer={(player) => {
          if (welcomed) player.finish();
        }}
      />
      {/* Where the scene leaves its mark: from here the small one sets off for the corner. */}
      <div className={styles.mark} data-big-mark="" aria-hidden="true" />
      <div className={styles.words} data-shown={welcomed ? "" : undefined}>
        <h1 className={styles.title} tabIndex={-1} data-step-title="">
          {words.map((w, i) => (
            <span key={w} style={{ "--n": i } as CSSProperties}>
              {w}
              {i < words.length - 1 && " "}
            </span>
          ))}
        </h1>
        <p className={styles.lead}>{lead}</p>
        <div className={styles.actions} inert={!welcomed}>
          <Button
            variant="key"
            size="lg"
            className={styles.start}
            data-primary={current && welcomed ? "" : undefined}
            onClick={next}
          >
            Get started
          </Button>
          {kind === "first" && (
            <Button variant="ghost" size="lg" onClick={leave}>
              Look around first
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
