import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import styles from "./Dialog.module.css";
import { usePresence } from "./presence.ts";

const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * For a decision that must be made before anything else (primitives.md › Dialogs). Focus starts on
 * the element marked `data-autofocus` (the least destructive action, or the field), Tab is trapped,
 * Esc and the scrim cancel, and focus returns to the opener on close.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  alert,
  children,
  actions,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  /** It interrupts: role="alertdialog". */
  alert?: boolean;
  children?: ReactNode;
  /** Right-aligned; the primary (key) last. Absent when the body lays out its own. */
  actions?: ReactNode;
  /** For a dialog that holds a document to edit (Hand off's briefing): 640 px. */
  wide?: boolean;
}) {
  const { mounted, state } = usePresence(open);
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const titleId = useId();
  const bodyId = useId();

  useLayoutEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    const el = box.current;
    (
      el?.querySelector<HTMLElement>("[data-autofocus]") ??
      el?.querySelector<HTMLElement>(FOCUSABLE)
    )?.focus();
  }, [open]);

  useEffect(() => {
    if (open || !opener.current) return;
    if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus();
    opener.current = null;
  }, [open]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const all = [...(box.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = all[0];
    const last = all.at(-1);
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  if (!mounted) return null;
  return createPortal(
    <div className={styles.host} data-state={state}>
      <div className={styles.scrim} onPointerDown={onClose} aria-hidden="true" />
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useAriaPropsSupportedByRole: the role is dialog or alertdialog; the keydown keeps Tab inside */}
      <div
        ref={box}
        role={alert ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? bodyId : undefined}
        className={wide ? `${styles.dialog} ${styles.wide}` : styles.dialog}
        onKeyDown={onKey}
      >
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        {description && (
          <div id={bodyId} className={styles.body}>
            {description}
          </div>
        )}
        {children}
        {actions && <div className={styles.actions}>{actions}</div>}
      </div>
    </div>,
    document.body,
  );
}
