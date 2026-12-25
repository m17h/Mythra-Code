import { useEffect, useRef, useState } from "react";
import { followFront } from "../../frame/front.ts";
import { motionReduced } from "../../theme/tokens.ts";
import { AnimatedMythraLogo } from "../AnimatedMythraLogo.tsx";
import { readColour } from "./colour.ts";
import type { Player } from "./player.ts";
import type { Look } from "./scene.ts";
import styles from "./WelcomeScene.module.css";

interface WelcomeSceneProps {
  /** Called once: when the user starts it. */
  onStart?: (() => void) | undefined;
  /** Called once: when the scene reaches its last frame, or can't play here. */
  onSettled?: (() => void) | undefined;
  /** The scene's clock: the dev page holds it, and onboarding ends it for someone who has seen it. */
  onPlayer?: ((player: Player) => void) | undefined;
}

/** The app's canvas colour, whatever theme it comes from, as numbers the shaders can use. */
function readLook(host: HTMLElement): Look {
  const dark = document.documentElement.dataset.mode !== "light";
  const ground = readColour(getComputedStyle(host).backgroundColor);
  return { dark, ground: ground ?? (dark ? [0.11, 0.11, 0.12] : [1, 1, 1]) };
}

/** Whatever else can be pressed, over the scene or beside it: the window's own buttons, say. */
const CONTROL = "button, a[href], input, select, textarea";

/**
 * The welcome scene. It waits as still water that the pointer stirs (pond.ts), until a click anywhere, Enter
 * or Space hits it like a drop. The rings run out over the window, and then: a flower is drawn in pencil and coloured in, dances as in an old animated
 * film, turns real, and a bunch grows up round it. Seen from above, the bunch becomes the Mythra Code mark,
 * which then turns to autumn leaves, the grass they blow off, a circuit, a drawing and at last itself. 21.4 seconds, once; then it idles. It plays only
 * while the window is in front of the user, so whoever comes to it later still sees it from the
 * start. It fills its container. Once started, nothing skips it (decisions/0019, G14).
 *
 * The scene never reads the motion setting (decisions/0017); only the water does. On a computer that can't play it, the
 * app's own animated mark, which needs no graphics card, assembles in the same place.
 */
export function WelcomeScene({ onStart, onSettled, onPlayer }: WelcomeSceneProps) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const label = useRef<HTMLSpanElement>(null);
  const [state, setState] = useState<"loading" | "waiting" | "playing" | "plain">("loading");
  const latest = useRef({ onStart, onSettled, onPlayer });
  useEffect(() => {
    latest.current = { onStart, onSettled, onPlayer };
  });

  useEffect(() => {
    const el = host.current;
    const words = label.current;
    if (!el || !words) return;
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
      player.current?.repaint();
    });
    themed.observe(document.documentElement, { attributes: true });
    // Its code comes with the first screen that shows it, not with the app.
    import("./player.ts").then(
      ({ play }) => {
        if (gone) return;
        let settled = false;
        const made = play({
          host: el,
          label: words,
          reduced: motionReduced(),
          onStart: () => {
            setState("playing");
            latest.current.onStart?.();
          },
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
        setState("waiting");
        // The prompt's own font may still be on its way.
        void document.fonts?.ready.then(() => player.current?.repaint());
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

  useEffect(() => {
    const el = host.current;
    if (state !== "waiting" || !el) return;
    // A screen reader reads the prompt, and what had the focus gets it back.
    const before = document.activeElement;
    el.querySelector("button")?.focus({ preventScroll: true });
    // The water answers the press, not the release. A finger's press can't start sound yet, so that waits
    // for its click, and so does the bar along the top, whose press may be the start of moving the window.
    const down = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.button !== 0) return;
      if (!(event.target instanceof Node) || !el.contains(event.target)) return;
      // The prompt is gone by the time the browser moves the focus, which then stays where it was.
      window.addEventListener("mousedown", (press) => press.preventDefault(), { once: true });
      const box = el.getBoundingClientRect();
      player.current?.start([event.clientX - box.left, box.bottom - event.clientY]);
    };
    // Anywhere in the window, so also on the bar along its top.
    const click = (event: MouseEvent) => {
      const control = event.target instanceof Element ? event.target.closest(CONTROL) : null;
      if (control && !el.contains(control)) return;
      const box = el.getBoundingClientRect();
      // A screen reader's click has no place, and hits the middle.
      const placed = event.detail > 0;
      player.current?.start(
        placed ? [event.clientX - box.left, box.bottom - event.clientY] : undefined,
      );
    };
    const key = (event: KeyboardEvent) => {
      // A key still held down from opening the setup isn't an answer to it.
      if ((event.key !== "Enter" && event.key !== " ") || event.repeat) return;
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      const control = event.target instanceof Element ? event.target.closest(CONTROL) : null;
      if (control && !el.contains(control)) return;
      event.preventDefault();
      player.current?.start();
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("click", click);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("click", click);
      window.removeEventListener("keydown", key);
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, [state]);

  return (
    <div ref={host} className={styles.scene} data-state={state}>
      {(state === "loading" || state === "waiting") && (
        <button type="button" className={styles.prompt} disabled={state === "loading"}>
          <span ref={label} className={styles.label}>
            Click anywhere to start
          </span>
        </button>
      )}
      {state === "plain" && <AnimatedMythraLogo className={styles.plain} />}
    </div>
  );
}
