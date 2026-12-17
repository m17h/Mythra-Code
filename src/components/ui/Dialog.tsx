import { useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { useModalFocus } from "../../hooks/useModalFocus";
import { cx } from "./cx";
import type { IconComponent } from "./Icon";
import { Tooltip } from "./Tooltip";

/**
 * Dialog (02 P9.13, 05 P11, 06 A.10).
 *
 * - Sizes sm 400 · md 560 · lg 720 · xl 960; height grows with content up to
 *   the window minus 96px, and the body scrolls.
 * - Top-anchored (top: max(48px, 10vh)) so growing content extends downward
 *   instead of re-centring. Short decisions whose size never changes (a
 *   confirmation) may pass `placement="center"`.
 * - Scrim, no backdrop blur. Themes may opt into blur by setting
 *   `data-backdrop-blur` on the shell.
 * - Title 16/22 semibold with an optional 32px icon tile (tinted by `tone`)
 *   and a one-line description.
 * - Footer: tertiary actions on the left (`footerStart`), Cancel then the
 *   primary on the right. Destructive dialogs use a `danger-solid` confirm
 *   and focus Cancel first (`data-autofocus`).
 * - Close × only on informational/editor dialogs (`closeButton`), never on
 *   decisions. Escape cancels when `dismissable` (default), as does a press
 *   on the scrim.
 * - Focus: `useModalFocus` traps Tab, makes the app behind inert and returns
 *   focus to the opener. Initial focus is `initialFocus()`, then
 *   `[data-autofocus]`, then the first control.
 *
 * Compat: the panel keeps `dialog-*` / `modal-*` class prefixes that custom
 * themes may recolour but not move.
 */
export type DialogSize = "sm" | "md" | "lg" | "xl";

export function Dialog({
  open = true,
  onClose,
  size = "md",
  title,
  description,
  icon: Glyph,
  tone = "default",
  children,
  footer,
  footerStart,
  headerActions,
  dismissable = true,
  closeButton = false,
  role = "dialog",
  placement = "top",
  initialFocus,
  className,
  "aria-label": ariaLabel,
}: {
  open?: boolean;
  onClose: () => void;
  size?: DialogSize;
  title?: ReactNode;
  description?: ReactNode;
  icon?: IconComponent;
  tone?: "default" | "danger" | "warning" | "info" | "success";
  children?: ReactNode;
  /** Right side of the footer: Cancel then the primary button. */
  footer?: ReactNode;
  /** Left side of the footer: tertiary actions and disclosures. */
  footerStart?: ReactNode;
  /** Small controls at the header's end, before the close button (a filter field). */
  headerActions?: ReactNode;
  dismissable?: boolean;
  closeButton?: boolean;
  role?: "dialog" | "alertdialog";
  /** "center" for fixed-size decisions; editors stay top-anchored. */
  placement?: "top" | "center";
  initialFocus?: () => HTMLElement | null | undefined;
  className?: string;
  "aria-label"?: string;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();
  useModalFocus(panelRef, open, { initialFocus, onEscape: dismissable ? onClose : undefined });
  if (!open) return null;
  const titleId = `${id}-title`;
  const descriptionId = `${id}-description`;
  return (
    <div
      className={cx("modal-backdrop", "ui-dialog-backdrop", placement === "center" && "is-centered")}
      onMouseDown={(event) => { if (dismissable && event.target === event.currentTarget) onClose(); }}
    >
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : ariaLabel}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cx("ui-dialog", "dialog-panel", `ui-dialog-${size}`, tone !== "default" && `tone-${tone}`, className)}
      >
        {(title || closeButton) && <header className="ui-dialog-header">
          {Glyph && <span className="ui-dialog-icon" aria-hidden="true"><Glyph size={20} /></span>}
          <div className="ui-dialog-heading">
            {title && <h2 id={titleId} className="ui-dialog-title">{title}</h2>}
            {description && <p id={descriptionId} className="ui-dialog-description">{description}</p>}
          </div>
          {headerActions && <div className="ui-dialog-header-actions">{headerActions}</div>}
          {closeButton && <Tooltip content="Close" shortcut="Esc">
            <button type="button" className="ui-icon-button ui-icon-button-ghost ui-icon-button-md ui-dialog-close" aria-label="Close" onClick={onClose}><X size={16} aria-hidden="true" /></button>
          </Tooltip>}
        </header>}
        {children != null && <div className="ui-dialog-body">{children}</div>}
        {(footer || footerStart) && <footer className="ui-dialog-footer">
          <div className="ui-dialog-footer-start">{footerStart}</div>
          <div className="ui-dialog-footer-end">{footer}</div>
        </footer>}
      </div>
    </div>
  );
}
