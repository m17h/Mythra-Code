import { useEffect, useRef, useState } from "react";
import { followFront } from "../../frame/front.ts";
import { AnimatedMythraLogo } from "../AnimatedMythraLogo.tsx";
import type { Player } from "./player.ts";
import type { Look } from "./scene.ts";
import styles from "./WelcomeScene.module.css";

interface WelcomeSceneProps {
  /** Called once: when the scene reaches its last frame, is skipped to it, or can't play here. */
  onSettled?: (() => void) | undefined;
  /** The scene's clock: the dev page holds it, and onboarding ends it for someone coming back. */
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

/** A press this soon after the window came to the front is the one that brought it there. */
const ARRIVING_MS = 400;

/** The keys people skip with, pressed for it: not one still held from starting the app, and not one
 *  that belongs to a control that has the focus. */
function skips(event: KeyboardEvent): boolean {
  if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return false;
  if (!["Enter", " ", "Escape"].includes(event.key)) return false;
  const on = event.target instanceof Element ? event.target : null;
  return !on?.closest("button, a, input, textarea, select, [contenteditable]");
}

/**
 * The welcome scene: a bunch of flowers, seen from above, becomes the Mythra Code mark, which then
 * turns to leaves, grass, a circuit, a drawing and at last itself. 12 seconds, once; then it idles.
 * It plays only while the window is in front of the user, so whoever comes to it later still sees it
 * from the start. It fills its container, and a click in it, Enter, Space or Esc skips to the end.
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
          watched: () => front.since() !== null,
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
    const meant = (event: Event) => {
      const since = front.since();
      return since !== null && event.timeStamp - since > ARRIVING_MS;
    };
    const onKey = (event: KeyboardEvent) => {
      if (skips(event) && meant(event)) player.current?.finish();
    };
    // Judged where the press began: by the time it's a click, it has brought the window forward.
    let pressed = false;
    const onPress = (event: Event) => {
      pressed = meant(event);
    };
    const onClick = () => {
      if (pressed) player.current?.finish();
    };
    window.addEventListener("keydown", onKey);
    el.addEventListener("pointerdown", onPress);
    el.addEventListener("click", onClick);
    return () => {
      gone = true;
      themed.disconnect();
      front.stop();
      window.removeEventListener("keydown", onKey);
      el.removeEventListener("pointerdown", onPress);
      el.removeEventListener("click", onClick);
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
