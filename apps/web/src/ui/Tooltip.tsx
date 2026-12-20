import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { readNumber } from "../theme/tokens.ts";
import { Kbd } from "./Button.tsx";
import styles from "./Tooltip.module.css";

/**
 * One tooltip for the whole app, driven by attributes, so a control costs nothing until it's
 * hovered: `data-tip="Hide sidebar"` and optionally `data-kbd="Ctrl+B"`, or `data-tip-overflow` on
 * an element whose text may be cut off (it shows its full text only when it actually is).
 *
 * Appears after --tip-delay, then instantly while warm (--tip-warm); also on keyboard focus; Esc
 * or a press hides it. A tooltip is never a control's only name: IconButton sets aria-label too.
 */
interface Tip {
  anchor: HTMLElement;
  text: string;
  kbd?: string | undefined;
}

const GAP = 6;
const EDGE = 8;

function tipFor(target: EventTarget | null): Tip | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>("[data-tip], [data-tip-overflow]");
  if (!el || (el instanceof HTMLButtonElement && el.disabled && !el.dataset.tipDisabled)) {
    return null;
  }
  if (el.dataset.tip) return { anchor: el, text: el.dataset.tip, kbd: el.dataset.kbd };
  const cut = el.querySelector<HTMLElement>("[data-truncate]") ?? el;
  if (cut.scrollWidth <= cut.clientWidth) return null;
  return { anchor: el, text: cut.textContent ?? "" };
}

export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const warmUntil = useRef(0);

  useEffect(() => {
    let timer = 0;
    let current: HTMLElement | null = null;
    const hide = () => {
      window.clearTimeout(timer);
      if (current) warmUntil.current = performance.now() + readNumber("tip-warm");
      current = null;
      setTip(null);
    };
    const show = (next: Tip | null) => {
      if (next?.anchor === current) return;
      window.clearTimeout(timer);
      if (!next) return hide();
      const warm = performance.now() < warmUntil.current || current !== null;
      current = next.anchor;
      if (warm) setTip(next);
      else {
        setTip(null);
        timer = window.setTimeout(() => setTip(next), readNumber("tip-delay"));
      }
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "mouse") show(tipFor(e.target));
    };
    const focus = (e: FocusEvent) => {
      if (e.target instanceof Element && e.target.matches(":focus-visible")) show(tipFor(e.target));
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && current) hide();
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    document.addEventListener("keydown", key, true);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  // Place it under the anchor, centred; above when there's no room; always on screen.
  useLayoutEffect(() => {
    const el = box.current;
    if (!tip || !el) return;
    if (!tip.anchor.isConnected) return setTip(null);
    const a = tip.anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const below = a.bottom + GAP + h <= window.innerHeight - EDGE;
    const top = below ? a.bottom + GAP : a.top - GAP - h;
    const left = Math.min(
      Math.max(EDGE, a.left + a.width / 2 - w / 2),
      window.innerWidth - EDGE - w,
    );
    el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div ref={box} className={styles.tip} role="tooltip">
      <span>{tip.text}</span>
      {tip.kbd && <Kbd keys={tip.kbd} className={styles.kbd} />}
    </div>,
    document.body,
  );
}
