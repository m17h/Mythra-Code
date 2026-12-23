// The toolbar's "What this agent sees" control and its sheet (primitives.md › Sheets): a popover
// anchored under the button, right-aligned. Focus moves into it and back to the button on close; Esc
// and a click outside close it.
import type { ProjectId, ThreadId } from "@mythra/protocol";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import btn from "../ui/Button.module.css";
import { Icon } from "../ui/Icon.tsx";
import { usePresence } from "../ui/presence.ts";
import styles from "./Sees.module.css";
import { SeesPanel } from "./SeesPanel.tsx";

const GAP = 4;
const EDGE = 8;

export function SeesButton({ threadId, projectId }: { threadId: string; projectId: string }) {
  const [open, setOpen] = useState(false);
  const { mounted, state } = usePresence(open);
  const opener = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) opener.current?.focus();
  };

  useLayoutEffect(() => {
    const el = sheet.current;
    if (!open || !el) return;
    const a = opener.current?.getBoundingClientRect();
    if (!a) return;
    const top = a.bottom + GAP;
    el.style.top = `${Math.round(top)}px`;
    el.style.right = `${Math.round(Math.max(EDGE, window.innerWidth - a.right))}px`;
    el.style.maxHeight = `${Math.round(window.innerHeight - top - EDGE * 2)}px`;
    el.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (sheet.current?.contains(t) || opener.current?.contains(t)) return;
      // A dialog or menu opened from the sheet lives in its own portal.
      if ((t as Element).closest?.("[role=dialog],[role=menu]")) return;
      setOpen(false);
    };
    // Placed once, under its button: a resized window moves the button.
    const moved = () => setOpen(false);
    document.addEventListener("pointerdown", away);
    window.addEventListener("resize", moved);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("resize", moved);
    };
  }, [open]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };

  return (
    <>
      <button
        ref={opener}
        type="button"
        className={btn.ib}
        aria-label="What this agent sees"
        data-tip="What this agent sees"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        <Icon name="eye" />
      </button>
      {mounted &&
        createPortal(
          <div
            ref={sheet}
            role="dialog"
            aria-label="What this agent sees"
            tabIndex={-1}
            className={styles.sheet}
            data-state={state}
            onKeyDown={onKey}
          >
            <SeesPanel
              threadId={threadId as ThreadId}
              projectId={projectId as ProjectId}
              open={open}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
