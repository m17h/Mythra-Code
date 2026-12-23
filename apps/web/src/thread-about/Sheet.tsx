// A sheet (primitives.md › Sheets): a popover with content and actions, anchored under its opener.
// It opens like a menu (grows from its corner, motion.md), focus moves into it, Esc closes it and
// focus returns to the opener. A press outside, a resize or the window losing focus closes it too.
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { usePresence } from "../ui/presence.ts";
import styles from "./about.module.css";

const GAP = 4;
const EDGE = 8;

export function Sheet({
  open,
  onClose,
  opener,
  label,
  children,
}: {
  open: boolean;
  /** `refocus` is false when the press that closed it landed elsewhere. */
  onClose: (refocus: boolean) => void;
  opener: RefObject<HTMLElement | null>;
  label: string;
  children: ReactNode;
}) {
  const { mounted, state } = usePresence(open);
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const el = box.current;
    if (!open || !el) return;
    const a = opener.current?.getBoundingClientRect();
    if (!a) return;
    const w = el.offsetWidth;
    const left = Math.min(Math.max(EDGE, a.left), window.innerWidth - EDGE - w);
    const top = a.bottom + GAP;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.maxHeight = `${Math.max(160, window.innerHeight - top - EDGE * 2)}px`;
    el.focus();
  }, [open, opener]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      // A dialog opened from the sheet (rename, hand off) isn't "outside".
      if (t instanceof Element && t.closest('[role="dialog"],[role="alertdialog"]')) return;
      if (!box.current?.contains(t) && !opener.current?.contains(t)) close.current(false);
    };
    const away = () => close.current(false);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
    };
  }, [open, opener]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    // A field's own Esc (cancel an edit) handles itself first.
    if (e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    onClose(true);
  };

  if (!mounted) return null;
  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-state={state}
      className={styles.sheet}
      onKeyDown={onKey}
    >
      {children}
    </div>,
    document.body,
  );
}
