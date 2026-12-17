import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactElement, type ReactNode, type Ref, type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight } from "lucide-react";
import { useMenuKeyboard } from "../../hooks/useMenuKeyboard";
import { portalHostFor, showInTopLayer, supportsTopLayer, useAnchoredPosition, useOutsidePress, type Align, type Placement } from "./anchor";
import { cx } from "./cx";

/** Where an open panel portals. Resolved after commit, so a panel that is
 *  open on first render (controlled) still finds its trigger. */
function usePortalHost(open: boolean, triggerRef: RefObject<HTMLElement | null>): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setHost(open && triggerRef.current ? portalHostFor(triggerRef.current) : null);
  }, [open, triggerRef]);
  return open ? host : null;
}
import type { IconComponent } from "./Icon";

/**
 * Menu and Popover (02 P9.4, 05 P10/P14/P16).
 *
 * Both render in the top layer (or a portal inside the shell), anchored to
 * their trigger, flipping and shifting to stay 8px inside the window. Menus
 * use the shared keyboard contract (`useMenuKeyboard`): ↑/↓ wrap, Home/End,
 * typeahead, Escape closes and returns focus to the trigger, Tab closes.
 * Choosing an item closes the menu before its action runs, so an action that
 * opens a dialog never has a menu hanging over it.
 */

export interface TriggerProps {
  ref: (node: HTMLElement | null) => void;
  onClick: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  onPointerDown: () => void;
  "aria-haspopup": "menu" | "dialog";
  "aria-expanded": boolean;
  "aria-controls"?: string;
}

interface MenuContextValue { select: (run: () => void, keepOpen?: boolean) => void }
const MenuContext = createContext<MenuContextValue | null>(null);

function useOpenState(controlled: boolean | undefined, onOpenChange?: (open: boolean) => void) {
  const [uncontrolled, setUncontrolled] = useState(false);
  const open = controlled ?? uncontrolled;
  const setOpen = useCallback((next: boolean) => {
    if (controlled === undefined) setUncontrolled(next);
    onOpenChange?.(next);
  }, [controlled, onOpenChange]);
  return [open, setOpen] as const;
}

export function Menu({
  trigger,
  children,
  label,
  open: controlledOpen,
  onOpenChange,
  placement = "bottom",
  align = "start",
  minWidth,
  matchTriggerWidth = false,
  className,
}: {
  /** Render the trigger; spread the props onto a button (Button / IconButton accept them). */
  trigger: (props: TriggerProps, state: { open: boolean }) => ReactElement;
  children: ReactNode;
  /** Accessible name of the menu. */
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  placement?: Placement;
  align?: Align;
  minWidth?: number;
  matchTriggerWidth?: boolean;
  className?: string;
}) {
  const id = useId();
  const [open, setOpen] = useOpenState(controlledOpen, onOpenChange);
  const triggerRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const keyboard = useMenuKeyboard({ open, setOpen, menuRef, triggerRef, initial: "selected" });
  useOutsidePress(open, [triggerRef, menuRef], () => setOpen(false));
  const { style, placement: side } = useAnchoredPosition(open, triggerRef, menuRef, { placement, align, matchWidth: matchTriggerWidth });
  const context = useMemo<MenuContextValue>(() => ({
    select: (run, keepOpen) => {
      if (keepOpen) { run(); return; }
      keyboard.close(true);
      run();
    },
  }), [keyboard]);

  const triggerProps: TriggerProps = {
    ref: (node) => { triggerRef.current = node; },
    onClick: () => setOpen(!open),
    onKeyDown: keyboard.onTriggerKeyDown,
    onPointerDown: keyboard.onTriggerPointerDown,
    "aria-haspopup": "menu",
    "aria-expanded": open,
    "aria-controls": open ? id : undefined,
  };
  const host = usePortalHost(open, triggerRef);
  return <>
    {trigger(triggerProps, { open })}
    {open && host && createPortal(
      <MenuContext.Provider value={context}>
        <div
          ref={(node) => { menuRef.current = node; showInTopLayer(node); }}
          id={id}
          role="menu"
          aria-label={label}
          className={cx("ui-menu", className)}
          data-placement={side}
          popover={supportsTopLayer ? "manual" : undefined}
          onKeyDown={keyboard.onMenuKeyDown}
          style={{ position: "fixed", margin: 0, inset: "auto", ...(minWidth ? { minWidth } : {}), ...style } as CSSProperties}
        >
          {children}
        </div>
      </MenuContext.Provider>,
      host,
    )}
  </>;
}

export interface MenuItemProps {
  children: ReactNode;
  /** One short line under the label (two-line item). */
  description?: ReactNode;
  icon?: IconComponent | ReactNode;
  /** Formatted key hint, right-aligned ("⌘⇧K"). */
  shortcut?: string;
  /** Current value, trailing muted text ("Off", "Inherited"). */
  value?: ReactNode;
  /** Checkbox item (menuitemcheckbox): shows a check when on. */
  checked?: boolean;
  /** Radio item (menuitemradio): shows a check when this is the choice. */
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** Why it is disabled (hover/focus title). */
  reason?: string;
  /** Hover/focus explanation on an enabled item; `reason` wins while disabled. */
  title?: string;
  /** Shows a submenu chevron. */
  submenu?: boolean;
  /** Toggles that should not close the menu. */
  keepOpen?: boolean;
  onSelect?: () => void;
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}

export function MenuItem({ children, description, icon, shortcut, value, checked, selected, danger, disabled, reason, title, submenu, keepOpen, onSelect, className, ref }: MenuItemProps) {
  const context = useContext(MenuContext);
  const checkable = checked !== undefined || selected !== undefined;
  const on = checked ?? selected ?? false;
  const role = checked !== undefined ? "menuitemcheckbox" : selected !== undefined ? "menuitemradio" : "menuitem";
  const Glyph = typeof icon === "function" || (icon && typeof icon === "object" && !("props" in (icon as object))) ? icon as IconComponent : null;
  const reasonId = useId();
  // A disabled item with a reason stays focusable (aria-disabled only), so
  // keyboard and screen-reader users reach it and hear why.
  const explained = Boolean(disabled && reason);
  return (
    <button
      ref={ref}
      type="button"
      role={role}
      aria-checked={checkable ? on : undefined}
      aria-disabled={disabled || undefined}
      aria-describedby={explained ? reasonId : undefined}
      disabled={disabled && !explained}
      title={disabled ? reason ?? title : title}
      className={cx("ui-menu-item", description != null && "is-two-line", danger && "is-danger", className)}
      onClick={() => {
        if (disabled) return;
        if (context) context.select(() => onSelect?.(), keepOpen);
        else onSelect?.();
      }}
    >
      {checkable && <span className="ui-menu-check" aria-hidden="true">{on && <Check size={14} />}</span>}
      {icon && <span className="ui-menu-icon" aria-hidden="true">{Glyph ? <Glyph size={16} /> : icon as ReactNode}</span>}
      <span className="ui-menu-copy">
        <span className="ui-menu-label">{children}</span>
        {description != null && <span className="ui-menu-description">{description}</span>}
      </span>
      {value != null && <span className="ui-menu-value">{value}</span>}
      {shortcut && <kbd className="ui-kbd ui-menu-shortcut">{shortcut}</kbd>}
      {submenu && <ChevronRight size={14} className="ui-menu-chevron" aria-hidden="true" />}
      {explained && <span id={reasonId} className="sr-only">{reason}</span>}
    </button>
  );
}

export function MenuSection({ label, children }: { label: string; children: ReactNode }) {
  return <div role="group" aria-label={label} className="ui-menu-section">
    <div className="ui-menu-section-label" aria-hidden="true">{label}</div>
    {children}
  </div>;
}

export function MenuSeparator() {
  return <div role="separator" className="ui-menu-separator" />;
}

/**
 * Non-modal anchored panel for small tools (05 P16): sizes sm 280 / md 320 /
 * lg 400, padding 16, optional header and pinned footer. No close button:
 * Escape, an outside press or the trigger closes it, and focus returns to the
 * trigger. Keyboard opening focuses the first control in the panel.
 */
export function Popover({
  trigger,
  children,
  label,
  title,
  description,
  footer,
  size = "md",
  open: controlledOpen,
  onOpenChange,
  placement = "bottom",
  align = "start",
  className,
}: {
  trigger: (props: TriggerProps, state: { open: boolean }) => ReactElement;
  children: ReactNode;
  /** Accessible name when there is no title. */
  label?: string;
  title?: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  placement?: Placement;
  align?: Align;
  className?: string;
}) {
  const id = useId();
  const [open, setOpen] = useOpenState(controlledOpen, onOpenChange);
  const triggerRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const byKeyboard = useRef(false);
  useOutsidePress(open, [triggerRef, panelRef], () => setOpen(false));
  const { style, placement: side } = useAnchoredPosition(open, triggerRef, panelRef, { placement, align });
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    const frame = requestAnimationFrame(() => {
      if (!byKeyboard.current) return;
      const first = panelRef.current?.querySelector<HTMLElement>("button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])");
      (first ?? panelRef.current)?.focus();
    });
    return () => { document.removeEventListener("keydown", onKey, true); cancelAnimationFrame(frame); };
  }, [open, setOpen]);
  const triggerProps: TriggerProps = {
    ref: (node) => { triggerRef.current = node; },
    onClick: () => setOpen(!open),
    onKeyDown: (event) => { if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") byKeyboard.current = true; },
    onPointerDown: () => { byKeyboard.current = false; },
    "aria-haspopup": "dialog",
    "aria-expanded": open,
    "aria-controls": open ? id : undefined,
  };
  const host = usePortalHost(open, triggerRef);
  const titleId = `${id}-title`;
  return <>
    {trigger(triggerProps, { open })}
    {open && host && createPortal(
      <div
        ref={(node) => { panelRef.current = node; showInTopLayer(node); }}
        id={id}
        role="dialog"
        aria-modal="false"
        aria-label={title ? undefined : label}
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className={cx("ui-popover", `ui-popover-${size}`, className)}
        data-placement={side}
        popover={supportsTopLayer ? "manual" : undefined}
        onKeyDown={(event) => { if (event.key === "Tab" && !event.currentTarget.contains(document.activeElement)) setOpen(false); }}
        style={{ position: "fixed", margin: 0, inset: "auto", ...style }}
      >
        {(title || description) && <header className="ui-popover-header">
          {title && <h3 id={titleId} className="ui-popover-title">{title}</h3>}
          {description && <p className="ui-popover-description">{description}</p>}
        </header>}
        <div className="ui-popover-body">{children}</div>
        {footer && <footer className="ui-popover-footer">{footer}</footer>}
      </div>,
      host,
    )}
  </>;
}
