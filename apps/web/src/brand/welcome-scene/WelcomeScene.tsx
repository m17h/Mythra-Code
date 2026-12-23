import { useEffect, useRef, useState } from "react";
import { followFront } from "../../frame/front.ts";
import { AnimatedMythraLogo } from "../AnimatedMythraLogo.tsx";
import type { Player } from "./player.ts";
import type { Look } from "./scene.ts";
import styles from "./WelcomeScene.module.css";

interface WelcomeSceneProps {
  /** Called once: when the scene reaches its last frame, or can't play here. */
  onSettled?: (() => void) | undefined;
  /** The scene's clock: the dev page holds it, and onboarding ends it for someone who has seen it. */
  onPlayer?: ((player: Player) => void) | undefined;
}

/** The app's canvas colour, whatever theme it comes from, as numbers the shaders can use. */
function readLook(host: HTMLElement): Look {
  const dark = document.documentElement.dataset.mode !== "light";
  const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!pen) return { dark, ground: dark ? [0.11, 0.11, 0.12] : [1, 1, 1] };
  pen.fillStyle = getComputedStyle(host).backgroundColor;
  pen.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = pen.getImageData(0, 0, 1, 1).data;
  return { dark, ground: [r / 255, g / 255, b / 255] };
}

/**
 * The welcome scene: a flower is drawn in pencil and coloured in, dances as in an old animated
 * film, turns real, and a bunch grows up round it. Seen from above, the bunch becomes the Mythra Code mark,
 * which then turns to autumn leaves, the grass they blow off, a circuit, a drawing and at last itself. 21.4 seconds, once; then it idles. It plays only
 * while the window is in front of the user, so whoever comes to it later still sees it from the
 * start. It fills its container and takes no clicks or keys: nothing skips it (decisions/0019, G14).
 *
 * It never reads the motion setting (decisions/0017). On a computer that can't play it, the
 * app's own animated mark, which needs no graphics card, assembles in the same place.
 */
export function WelcomeScene({ onSettled, onPlayer }: WelcomeSceneProps) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const [state, setState] = useState<"loading" | "playing" | "plain">("loading");
  const latest = useRef({ onSettled, onPlayer });
  useEffect(() => {
    latest.current = { onSettled, onPlayer };
  });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let gone = false;
    const tell = () => latest.current.onSettled?.();
    const plain = (settled = false) => {
      if (gone) return;
      player.current = null;
      setState("plain");
      if (!settled) tell();
    };
    const front = followFront(() => player.current?.sync());
    let look = readLook(el);
    const themed = new MutationObserver(() => {
      look = readLook(el);
    });
    themed.observe(document.documentElement, { attributes: true });
    // Its code comes with the first screen that shows it, not with the app.
    import("./player.ts").then(
      ({ play }) => {
        if (gone) return;
        let settled = false;
        const made = play({
          host: el,
          look: () => look,
          watched: front.now,
          onSettled: () => {
            settled = true;
            tell();
          },
          onFail: () => plain(settled),
        });
        if (!made) return plain();
        player.current = made;
        setState("playing");
        latest.current.onPlayer?.(made);
      },
      () => plain(),
    );
    return () => {
      gone = true;
      themed.disconnect();
      front.stop();
      player.current?.dispose();
      player.current = null;
    };
  }, []);

  return (
    <div ref={host} className={styles.scene} data-state={state}>
      {state === "plain" && <AnimatedMythraLogo className={styles.plain} />}
    </div>
  );
}
