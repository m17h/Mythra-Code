import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

/**
 * Shared geometry for everything that floats next to a trigger (Menu, Select,
 * Popover, Tooltip). The rules come from `AppSelectMenu`, which already got
 * them right:
 *
 * - Floating panels render in the top layer (`popover="manual"`) where the
 *   engine supports it, so no scroller, card or dialog clips them. Older
 *   engines get a real DOM portal into the nearest `.app-shell` instead
 *   (`portalHostFor`), so the panel still resolves the theme's tokens.
 * - Positions are computed in viewport space from the trigger's rectangle and
 *   applied as `position: fixed`. The app zooms the shell for UI scale, so
 *   rectangles (visual pixels) are divided by the effective zoom before they
 *   become offsets (layout pixels).
 * - Panels flip to the other side when they do not fit, then shift to stay
 *   `VIEWPORT_MARGIN` inside the window, and their height is clamped so long
 *   lists scroll inside the panel.
 */

export const VIEWPORT_MARGIN = 8;
export const ANCHOR_GAP = 4;

export const supportsTopLayer = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";

export function effectiveZoom(element: HTMLElement): number {
  const current = (element as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom;
  if (typeof current === "number" && Number.isFinite(current) && current > 0) return current;
  let zoom = 1;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const value = getComputedStyle(node).zoom;
    const factor = value.endsWith("%") ? Number.parseFloat(value) / 100 : Number.parseFloat(value);
    if (Number.isFinite(factor) && factor > 0) zoom *= factor;
  }
  return zoom;
}

/** Where a portalled fallback goes: inside the themed shell, never bare <body> when avoidable. */
export function portalHostFor(element: Element | null | undefined): HTMLElement {
  return element?.closest<HTMLElement>('[role="dialog"]')
    ?? element?.closest<HTMLElement>(".app-shell")
    ?? document.querySelector<HTMLElement>(".app-shell")
    ?? document.body;
}

export type Placement = "top" | "bottom" | "left" | "right";
export type Align = "start" | "center" | "end";

export interface AnchorOptions {
  placement?: Placement;
  align?: Align;
  gap?: number;
  /** Panel width follows the trigger (Select). Otherwise `minWidth` applies. */
  matchWidth?: boolean;
  /** Flip to the opposite side when the preferred side has no room (default true). */
  flip?: boolean;
}

export interface AnchoredStyle extends CSSProperties {
  top?: number;
  left?: number;
  maxHeight?: number;
  minWidth?: number;
}

/**
 * Compute the fixed-position style for `panel` next to `anchor`. Pure apart
 * from reading the two elements' geometry; callers apply the result.
 */
export function computeAnchoredStyle(anchor: Element, panel: HTMLElement, options: AnchorOptions = {}): AnchoredStyle & { placement: Placement } {
  const { placement = "bottom", align = "start", gap = ANCHOR_GAP, matchWidth = false, flip = true } = options;
  const zoom = effectiveZoom(panel);
  const rect = anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const m = VIEWPORT_MARGIN;
  if (matchWidth) panel.style.minWidth = `${rect.width / zoom}px`;
  // Clamp height first so the measured size is the size that will be shown.
  panel.style.maxHeight = `${Math.max(1, vh - 2 * m) / zoom}px`;
  const width = panel.offsetWidth * zoom;
  const height = panel.offsetHeight * zoom;
  let side = placement;
  if (flip) {
    if (side === "bottom" && rect.bottom + gap + height > vh - m && rect.top - gap - height >= m) side = "top";
    else if (side === "top" && rect.top - gap - height < m && rect.bottom + gap + height <= vh - m) side = "bottom";
    else if (side === "right" && rect.right + gap + width > vw - m && rect.left - gap - width >= m) side = "left";
    else if (side === "left" && rect.left - gap - width < m && rect.right + gap + width <= vw - m) side = "right";
  }
  let top: number;
  let left: number;
  if (side === "top" || side === "bottom") {
    top = side === "bottom" ? rect.bottom + gap : rect.top - gap - height;
    left = align === "start" ? rect.left : align === "end" ? rect.right - width : rect.left + rect.width / 2 - width / 2;
  } else {
    left = side === "right" ? rect.right + gap : rect.left - gap - width;
    top = align === "start" ? rect.top : align === "end" ? rect.bottom - height : rect.top + rect.height / 2 - height / 2;
  }
  left = Math.min(Math.max(left, m), Math.max(m, vw - m - width));
  top = Math.min(Math.max(top, m), Math.max(m, vh - m - height));
  const room = side === "bottom" ? vh - m - top : side === "top" ? rect.top - gap - m : vh - 2 * m;
  return {
    placement: side,
    top: top / zoom,
    left: left / zoom,
    maxHeight: Math.max(120, room) / zoom,
    ...(matchWidth ? { minWidth: rect.width / zoom } : {}),
  };
}

/**
 * Keep a floating panel attached to its anchor while it is open: initial
 * placement before paint, then re-placement on resize, scroll (any scroller)
 * and panel size changes, coalesced into one frame.
 */
export function useAnchoredPosition(
  open: boolean,
  anchorRef: RefObject<Element | null>,
  panelRef: RefObject<HTMLElement | null>,
  options: AnchorOptions = {},
): { style: CSSProperties; placement: Placement } {
  const [state, setState] = useState<{ style: CSSProperties; placement: Placement }>({ style: { visibility: "hidden" }, placement: options.placement ?? "bottom" });
  const frame = useRef<number | null>(null);
  const optionsKey = `${options.placement}|${options.align}|${options.gap}|${options.matchWidth}|${options.flip}`;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const { placement, ...style } = computeAnchoredStyle(anchor, panel, optionsRef.current);
    setState((current) => {
      const prev = current.style as AnchoredStyle;
      if (current.placement === placement && prev.top === style.top && prev.left === style.left && prev.maxHeight === style.maxHeight && prev.visibility === "visible") return current;
      return { placement, style: { ...style, visibility: "visible" } };
    });
  }, [anchorRef, panelRef]);

  useLayoutEffect(() => {
    if (!open) {
      setState((current) => (current.style.visibility === "hidden" ? current : { ...current, style: { visibility: "hidden" } }));
      return;
    }
    place();
  }, [open, place, optionsKey]);

  useEffect(() => {
    if (!open) return;
    const schedule = () => {
      if (frame.current !== null) return;
      frame.current = requestAnimationFrame(() => { frame.current = null; place(); });
    };
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    if (panelRef.current) observer?.observe(panelRef.current);
    if (anchorRef.current) observer?.observe(anchorRef.current);
    return () => {
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      observer?.disconnect();
      if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null; }
    };
  }, [anchorRef, open, panelRef, place]);

  return state;
}

/** Callback ref that promotes a freshly mounted panel into the top layer. */
export function showInTopLayer(node: HTMLElement | null): void {
  if (!node || !supportsTopLayer || !node.hasAttribute("popover")) return;
  try {
    if (!node.matches(":popover-open")) node.showPopover();
  } catch {
    // Already shown or detached; positioning still works without the top layer.
  }
}

/** Close on a pointer press outside every given element. */
export function useOutsidePress(open: boolean, refs: Array<RefObject<Element | null>>, onOutside: () => void): void {
  const handler = useRef(onOutside);
  handler.current = onOutside;
  const refsRef = useRef(refs);
  refsRef.current = refs;
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (refsRef.current.some((ref) => ref.current?.contains(target))) return;
      handler.current();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);
}
