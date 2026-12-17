import {
  cloneElement, isValidElement, useCallback, useEffect, useId, useRef, useState,
  type FocusEvent, type PointerEvent as ReactPointerEvent, type ReactElement, type ReactNode, type Ref,
} from "react";
import { createPortal } from "react-dom";
import { portalHostFor, showInTopLayer, supportsTopLayer, useAnchoredPosition, type Placement } from "./anchor";
import { cx } from "./cx";

/**
 * Styled tooltip that replaces native `title` (02 P9.11).
 *
 * - Opens after 500ms of hover, or at once on keyboard focus. Stays "warm"
 *   for 400ms after closing, so the next tooltip opens instantly.
 * - Closes on pointer leave, blur, Escape, scroll or a press on the trigger.
 * - Never interactive: if it needs a link or a button, use a Popover.
 * - Rendered in the top layer (or a portal inside the shell), positioned
 *   above the trigger and flipped when there is no room.
 * - It never replaces an accessible name: icon-only controls keep
 *   `aria-label` (IconButton does this for you). Set `describe` to also point
 *   `aria-describedby` at the tooltip when it adds information.
 */
const OPEN_DELAY = 500;
const WARM_MS = 400;
let warmUntil = 0;

function keyboardModality(element: Element | null): boolean {
  if (document.documentElement.getAttribute("data-input-modality") === "keyboard") return true;
  try { return Boolean(element?.matches(":focus-visible")); } catch { return false; }
}

function isTruncated(element: HTMLElement): boolean {
  const target = element.matches(".ui-truncate") ? element : element.querySelector<HTMLElement>(".ui-truncate") ?? element;
  return target.scrollWidth > target.clientWidth + 1 || target.scrollHeight > target.clientHeight + 1;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") ref(value);
  else (ref as { current: T | null }).current = value;
}

export interface TooltipOptions {
  content: ReactNode;
  /** A formatted key hint shown after the text ("⌘K"). */
  shortcut?: string;
  placement?: Placement;
  /** Only show when the trigger's text (or its `.ui-truncate` child) is clipped. */
  onlyWhenTruncated?: boolean;
  /** Point aria-describedby at the tooltip (off when the text equals the aria-label). */
  describe?: boolean;
  disabled?: boolean;
}

/**
 * Attach a tooltip to any element. Spread `triggerProps` on the element (it
 * merges `ref`), render `tooltip` anywhere in the same component.
 */
export function useTooltip({ content, shortcut, placement = "top", onlyWhenTruncated = false, describe = false, disabled = false }: TooltipOptions) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef<number | null>(null);
  const clear = () => { if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; } };
  const show = useCallback((immediate: boolean) => {
    clear();
    if (disabled || !content) return;
    const element = triggerRef.current;
    if (!element || (onlyWhenTruncated && !isTruncated(element))) return;
    if (immediate || Date.now() < warmUntil) { setOpen(true); return; }
    timer.current = window.setTimeout(() => { timer.current = null; setOpen(true); }, OPEN_DELAY);
  }, [content, disabled, onlyWhenTruncated]);
  const hide = useCallback(() => {
    clear();
    setOpen((current) => {
      if (current) warmUntil = Date.now() + WARM_MS;
      return false;
    });
  }, []);

  useEffect(() => () => clear(), []);
  useEffect(() => { if (disabled) hide(); }, [disabled, hide]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") hide(); };
    const onScroll = () => hide();
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [hide, open]);

  const { style, placement: side } = useAnchoredPosition(open, triggerRef, tipRef, { placement, align: "center", gap: 6 });

  const triggerProps = {
    ref: (node: HTMLElement | null) => { triggerRef.current = node; },
    onPointerEnter: (event: ReactPointerEvent) => { if (event.pointerType !== "touch") show(false); },
    onPointerLeave: () => hide(),
    onPointerDown: () => hide(),
    onFocus: (event: FocusEvent) => { if (keyboardModality(event.currentTarget)) show(true); },
    onBlur: () => hide(),
    ...(describe && open ? { "aria-describedby": id } : {}),
  };

  const host = open && triggerRef.current ? portalHostFor(triggerRef.current) : null;
  const tooltip = open && host ? createPortal(
    <div
      ref={(node) => { tipRef.current = node; showInTopLayer(node); }}
      id={id}
      role="tooltip"
      className="ui-tooltip"
      data-placement={side}
      popover={supportsTopLayer ? "manual" : undefined}
      style={{ position: "fixed", margin: 0, inset: "auto", ...style }}
    >
      <span className="ui-tooltip-text">{content}</span>
      {shortcut && <kbd className="ui-kbd">{shortcut}</kbd>}
    </div>,
    host,
  ) : null;

  return { triggerProps, tooltip, open };
}

/**
 * `<Tooltip content="Copy path" shortcut="⌘⇧C"><button …/></Tooltip>`.
 * The child must be a single element that accepts a ref and DOM handlers.
 */
export function Tooltip({ children, ...options }: TooltipOptions & { children: ReactElement }) {
  const { triggerProps, tooltip } = useTooltip(options);
  if (!isValidElement(children)) return children;
  const child = children as ReactElement<Record<string, unknown>>;
  const props = child.props;
  const call = (name: string, ours: (event: never) => void) => (event: never) => {
    (props[name] as ((event: never) => void) | undefined)?.(event);
    ours(event);
  };
  const childRef = props.ref as Ref<HTMLElement> | undefined;
  return <>
    {cloneElement(child, {
      ref: (node: HTMLElement | null) => { triggerProps.ref(node); assignRef(childRef, node); },
      onPointerEnter: call("onPointerEnter", triggerProps.onPointerEnter),
      onPointerLeave: call("onPointerLeave", triggerProps.onPointerLeave),
      onPointerDown: call("onPointerDown", triggerProps.onPointerDown),
      onFocus: call("onFocus", triggerProps.onFocus),
      onBlur: call("onBlur", triggerProps.onBlur),
      ...("aria-describedby" in triggerProps ? { "aria-describedby": cx(props["aria-describedby"] as string | undefined, triggerProps["aria-describedby"] as string) } : {}),
    })}
    {tooltip}
  </>;
}
