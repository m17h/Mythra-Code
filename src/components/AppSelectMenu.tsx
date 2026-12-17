import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import { ModelFavoriteStar } from "./ModelFavoriteStar";
import { cx } from "./ui/cx";
import { favoriteCount, sortByFavorites } from "../lib/modelFavorites";
import { useMaxReasoningWarning } from "../hooks/useMaxReasoningWarning";

/** Options rendered before the menu offers to reveal the rest of a long list. */
const BROWSE_LIMIT = 80;
/** Longer lists get a search field even when the caller did not ask (05 P15). */
const AUTO_SEARCH_OVER = 10;
const POPOVER_VIEWPORT_MARGIN = 8;
const POPOVER_GAP = 4;
const POPOVER_WIDTH = 320;

function effectiveZoom(element: HTMLElement): number {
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

export interface AppSelectOption {
  value: string;
  label: string;
  detail?: string;
  keywords?: string;
  icon?: ReactNode;
  /** Visible but unavailable choices, such as models that need a CLI update. */
  disabled?: boolean;
}

/**
 * Mythra Code-owned single-choice menu for compact forms.
 *
 * Native HTML selects hand their popup to macOS, which makes the sub-agent
 * editor look and behave differently from the model menus in the composer.
 * This component keeps the popup inside the app, supports keyboard navigation,
 * and adds search when a provider exposes a large live model catalog, or
 * whenever there are more than ten options.
 *
 * Drawn with the Menu primitive's classes (05 P15): a 28px select trigger
 * (32px in dialogs) with an optional 12px second line, a sticky 28px search
 * field, and a trailing check on the chosen option instead of a filled row.
 */
export function AppSelectMenu({
  value,
  options,
  selectedDisplay,
  ariaLabel,
  placeholder = "Choose an option",
  searchable = false,
  menuPlacement = "bottom",
  portal = false,
  emptyMessage = "No options available",
  favorites = [],
  onToggleFavorite,
  onSearch,
  onChange,
  onDisabledSelect,
  reasoningWarning = false,
  reasoningScope,
}: {
  value: string;
  options: AppSelectOption[];
  /** Closed-trigger copy for a saved value intentionally omitted from the menu. */
  selectedDisplay?: Omit<AppSelectOption, "value">;
  ariaLabel: string;
  placeholder?: string;
  searchable?: boolean;
  menuPlacement?: "top" | "bottom";
  /** Render above clipping/scroll containers and track the trigger in viewport space. */
  portal?: boolean;
  emptyMessage?: string;
  /** Starred option values, floated to the top of the list. */
  favorites?: string[];
  /** Renders a star beside each option when supplied. */
  onToggleFavorite?: (value: string) => void;
  /**
   * Lets the owner resolve a provider-specific identifier typed into search.
   * The normal option search remains exhaustive and local.
   */
  onSearch?: (query: string) => void;
  onChange: (value: string) => void;
  /** Keep unavailable rows focusable so activation can explain how to enable them. */
  onDisabledSelect?: (value: string) => void;
  /** Enable only for actual reasoning levels/ceilings, never arbitrary model ids. */
  reasoningWarning?: boolean;
  /** Invalidate an open warning if the configured model/crew entry changes. */
  reasoningScope?: string;
}) {
  const withSearch = searchable || options.length > AUTO_SEARCH_OVER;
  const requestChange = useMaxReasoningWarning({
    value,
    maxValue: reasoningWarning ? "max" : undefined,
    scope: JSON.stringify([ariaLabel, reasoningScope]),
    onChange,
    canApply: (next) => options.some((option) => option.value === next && !option.disabled),
  });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuRef = useRef<HTMLDivElement>(null);
  const positionFrameRef = useRef<number | null>(null);
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties>({});
  const selected = options.find((option) => option.value === value)
    ?? (value && selectedDisplay ? { value, ...selectedDisplay } : undefined);
  const normalizedQuery = query.trim().toLowerCase();
  const ordered = useMemo(
    () => sortByFavorites(options, favorites, (option) => option.value),
    [favorites, options],
  );
  // A search is never truncated: a cut-off result list is indistinguishable
  // from an option the catalog does not have. Token matching lets a query like
  // "anthropic sonnet" reach `anthropic/claude-sonnet-5`.
  const filtered = useMemo(() => {
    if (!normalizedQuery) return ordered;
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    return ordered.filter((option) => {
      const haystack = `${option.label} ${option.detail ?? ""} ${option.value} ${option.keywords ?? ""}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [normalizedQuery, ordered]);
  // Idle browsing of a several-hundred-entry routing catalog is capped for
  // render cost only; the row below discloses and reveals the remainder.
  const visible = normalizedQuery || showAll ? filtered : filtered.slice(0, BROWSE_LIMIT);
  const hidden = filtered.length - visible.length;
  const starredVisible = favoriteCount(visible, favorites, (option) => option.value);
  const topLayer = portal && !!HTMLElement.prototype.showPopover;
  // Older renderers need a real DOM portal too. Stay inside the dialog so
  // its native Tab trap still owns the choices, but escape cards and scrollers.
  const portalHost = portal && !topLayer
    ? rootRef.current?.closest<HTMLElement>('[role="dialog"]')
      ?? rootRef.current?.closest<HTMLElement>(".app-shell")
      ?? document.body
    : null;
  const dialogPortal = !!portalHost?.matches('[role="dialog"]') && getComputedStyle(portalHost).position !== "static";

  const close = () => {
    setOpen(false);
    setQuery("");
    setShowAll(false);
    setPopoverStyle({});
  };

  const positionPopover = useCallback(() => {
    if (!open || !portal) return;
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;

    const triggerRect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    // The menu still inherits app zoom. Rectangles are visual
    // pixels; its positioning offsets and offsetHeight are unscaled layout pixels.
    const zoom = effectiveZoom(menu);
    const hostRect = portalHost?.getBoundingClientRect();
    const hostLeft = hostRect && portalHost !== document.body ? hostRect.left + portalHost!.clientLeft * zoom : 0;
    const hostTop = hostRect && portalHost !== document.body ? hostRect.top + portalHost!.clientTop * zoom : 0;
    const hostRight = hostRect && portalHost !== document.body ? hostLeft + portalHost!.clientWidth * zoom : viewportWidth;
    const hostBottom = hostRect && portalHost !== document.body ? hostTop + portalHost!.clientHeight * zoom : viewportHeight;
    const minLeft = Math.max(0, hostLeft) + POPOVER_VIEWPORT_MARGIN;
    const minTop = Math.max(0, hostTop) + POPOVER_VIEWPORT_MARGIN;
    const rightEdge = Math.min(viewportWidth, hostRight) - POPOVER_VIEWPORT_MARGIN;
    const bottomEdge = Math.min(viewportHeight, hostBottom) - POPOVER_VIEWPORT_MARGIN;
    const maxWidth = Math.max(1, rightEdge - minLeft);
    const width = Math.min(POPOVER_WIDTH * zoom, maxWidth);
    const layoutWidth = width / zoom;
    const maxHeight = Math.max(1, bottomEdge - minTop) / zoom;
    // Clamp both dimensions before measuring. The options scroll inside the
    // remaining height, including in short windows at enlarged UI scales.
    menu.style.width = `${layoutWidth}px`;
    menu.style.maxHeight = `${maxHeight}px`;
    const height = menu.offsetHeight * zoom;
    const above = triggerRect.top - POPOVER_GAP - height;
    const below = triggerRect.bottom + POPOVER_GAP;
    const openAbove = menuPlacement === "top"
      ? above >= minTop || below + height > bottomEdge
      : below + height > bottomEdge && above >= minTop;
    const preferredTop = openAbove ? above : below;
    const maxTop = Math.max(minTop, bottomEdge - height);
    const top = Math.min(Math.max(preferredTop, minTop), maxTop);
    const left = Math.max(
      minLeft,
      Math.min(triggerRect.left, rightEdge - width),
    );
    // Dialog portals use their positioned dialog's origin. Generic shell
    // portals remain fixed in viewport space, avoiding static/zoom ancestors.
    const layoutTop = (top - (dialogPortal ? hostTop : 0)) / zoom + (dialogPortal ? portalHost!.scrollTop : 0);
    const layoutLeft = (left - (dialogPortal ? hostLeft : 0)) / zoom + (dialogPortal ? portalHost!.scrollLeft : 0);
    setPopoverStyle((current) => (
      current.top === layoutTop
      && current.left === layoutLeft
      && current.width === layoutWidth
      && current.maxHeight === maxHeight
      && current.visibility === "visible"
        ? current
        : { top: layoutTop, left: layoutLeft, width: layoutWidth, maxHeight, visibility: "visible" }
    ));
  }, [open, portal, portalHost, dialogPortal, menuPlacement]);

  // Captured scroll events can arrive once for every nested scrolling
  // ancestor. Geometry reads and a React update for each event force repeated
  // layout work even though the browser can only paint one position per
  // frame. Keep the initial placement synchronous, then coalesce viewport and
  // ResizeObserver notifications into the next paint.
  const schedulePopoverPosition = useCallback(() => {
    if (positionFrameRef.current !== null) return;
    positionFrameRef.current = window.requestAnimationFrame(() => {
      positionFrameRef.current = null;
      positionPopover();
    });
  }, [positionPopover]);

  const setMenuRef = useCallback((node: HTMLDivElement | null) => {
    menuRef.current = node;
    if (node && topLayer) node.showPopover?.();
  }, [topLayer]);

  useEffect(() => {
    if (!open || !portal) return;
    positionPopover();
    const onViewportChange = () => schedulePopoverPosition();
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedulePopoverPosition);
    const menu = menuRef.current;
    if (menu) resizeObserver?.observe(menu);
    return () => {
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
      resizeObserver?.disconnect();
      if (positionFrameRef.current !== null) {
        window.cancelAnimationFrame(positionFrameRef.current);
        positionFrameRef.current = null;
      }
    };
  }, [open, portal, menuPlacement, normalizedQuery, withSearch, value, visible.length, positionPopover, schedulePopoverPosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || rootRef.current?.closest("[inert]")) return;
      if (event.key === "Tab" && menuRef.current?.contains(event.target as Node)) {
        const visibleControls = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])")]
          .filter((element) => element.tabIndex >= 0 && !element.closest("[hidden], [inert], [aria-hidden='true']")
            && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden");
        const direction = event.shiftKey ? -1 : 1;
        // Keep every popup control in Tab order, including favorite stars,
        // search and Show all. Native WebKit Tab order can skip buttons.
        const popupControls = visibleControls(menuRef.current);
        const current = popupControls.indexOf(document.activeElement as HTMLElement);
        const next = current + direction;
        if (current >= 0 && next >= 0 && next < popupControls.length) {
          event.preventDefault();
          event.stopPropagation();
          popupControls[next].focus();
          return;
        }
        const dialog = triggerRef.current?.closest<HTMLElement>('[role="dialog"]');
        // At the popup boundary, return to the surrounding form's order.
        // Keeping this scoped to its own dialog preserves stacked modal traps.
        if (dialog) {
          const controls = visibleControls(dialog).filter((element) => !menuRef.current?.contains(element));
          const index = controls.indexOf(triggerRef.current!);
          event.preventDefault();
          event.stopPropagation();
          close();
          (index >= 0 ? controls[(index + direction + controls.length) % controls.length] : triggerRef.current)?.focus();
        } else {
          close();
        }
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const openingFocus = document.activeElement;
    const frame = requestAnimationFrame(() => {
      // Initial focus must not replace a choice the user already focused
      // before this frame, or outlive a menu that closed in the meantime.
      if (menuRef.current?.contains(document.activeElement)
        || (document.activeElement !== openingFocus && document.activeElement !== document.body)) return;
      if (withSearch) {
        searchRef.current?.focus();
        return;
      }
      const selectedIndex = visible.findIndex((option) => option.value === value && !option.disabled);
      const selectedButton = selectedIndex >= 0 ? optionRefs.current[selectedIndex] : null;
      const firstEnabled = optionRefs.current.find((item) => item?.isConnected && !item.disabled);
      (selectedButton?.isConnected && !selectedButton.disabled ? selectedButton : firstEnabled)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, withSearch, value, visible]);

  useEffect(() => {
    if (!open || !onSearch || !normalizedQuery) return;
    const timer = window.setTimeout(() => onSearch(query.trim()), 320);
    return () => window.clearTimeout(timer);
  }, [normalizedQuery, onSearch, open, query]);

  const moveFocus = (current: HTMLButtonElement, direction: number) => {
    const connected = optionRefs.current.filter((item): item is HTMLButtonElement => Boolean(item?.isConnected && !item.disabled));
    if (!connected.length) return;
    const index = connected.indexOf(current);
    connected[(index + direction + connected.length) % connected.length]?.focus();
  };

  const menu = open ? (
    <div
      ref={setMenuRef}
      className="app-select-menu ui-menu ui-select-menu"
      popover={topLayer ? "manual" : undefined}
      data-app-select-portal={portal || undefined}
      style={portal ? {
        position: dialogPortal ? "absolute" : "fixed",
        inset: "auto",
        width: `min(${POPOVER_WIDTH}px, calc(100vw - ${POPOVER_VIEWPORT_MARGIN * 2}px))`,
        right: "auto",
        bottom: "auto",
        margin: 0,
        visibility: "hidden",
        ...popoverStyle,
      } : undefined}
    >
      {withSearch && (
        <label className="ui-menu-search ui-select-search">
          <Search size={14} aria-hidden="true" />
          <input
            ref={searchRef}
            aria-label={`Search ${ariaLabel}`}
            value={query}
            placeholder={searchable ? "Search models…" : "Search…"}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                optionRefs.current.find((item) => item?.isConnected && !item.disabled)?.focus();
              }
            }}
          />
        </label>
      )}
      <div className="ui-select-options" role="menu" aria-label={`${ariaLabel} choices`}>
        {visible.map((option, index) => (
          <Fragment key={option.value}>
            {starredVisible > 0 && index === 0 && <div className="ui-menu-section-label" role="presentation">Favorites</div>}
            {starredVisible > 0 && index === starredVisible && <div className="ui-menu-section-label" role="presentation">All models</div>}
            <div className="model-row" role="none">
              <button
                ref={(node) => { optionRefs.current[index] = node; }}
                type="button"
                role="menuitemradio"
                aria-checked={option.value === value}
                className={cx("ui-menu-item", option.detail && "is-two-line", option.value === value && "selected")}
                disabled={option.disabled && !onDisabledSelect}
                aria-disabled={option.disabled || undefined}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") { event.preventDefault(); moveFocus(event.currentTarget, 1); }
                  if (event.key === "ArrowUp") { event.preventDefault(); moveFocus(event.currentTarget, -1); }
                }}
                onClick={() => {
                  if (option.disabled) { onDisabledSelect?.(option.value); return; }
                  if (reasoningWarning) requestChange(option.value);
                  else onChange(option.value);
                  close();
                  triggerRef.current?.focus();
                }}
              >
                {option.icon && <span className="ui-menu-icon" aria-hidden="true">{option.icon}</span>}
                <span className="ui-menu-copy">
                  <span className="ui-menu-label">{option.label}</span>
                  {option.detail && <span className="ui-menu-description">{option.detail}</span>}
                </span>
                <span className="ui-menu-check" aria-hidden="true">{option.value === value && <Check size={14} />}</span>
              </button>
              {onToggleFavorite && <ModelFavoriteStar model={option.value} label={option.label} favorite={favorites.includes(option.value)} onToggle={onToggleFavorite} />}
            </div>
          </Fragment>
        ))}
        {hidden > 0 && (
          <button type="button" className="ui-menu-item ui-select-show-all" onClick={() => setShowAll(true)}>
            <span className="ui-menu-label">Show all {filtered.length} options ({hidden} more)</span>
          </button>
        )}
        {visible.length === 0 && <p className="ui-menu-empty">{emptyMessage}</p>}
      </div>
    </div>
  ) : null;

  return (
    <div className={cx("app-select", open && "open", menuPlacement === "top" && "opens-up")} ref={rootRef} data-app-select-open={open || undefined}>
      <button
        ref={triggerRef}
        type="button"
        className={cx("app-select-trigger", "ui-select", selected?.detail && "is-detailed", open && "is-open")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {selected?.icon && <span className="ui-select-icon" aria-hidden="true">{selected.icon}</span>}
        <span className="ui-select-value">
          <span className={cx("ui-select-label", !selected && "is-placeholder")}>{selected?.label ?? placeholder}</span>
          {selected?.detail && <small>{selected.detail}</small>}
        </span>
        <ChevronDown size={14} className="ui-select-chevron" aria-hidden="true" />
      </button>

      {menu && portalHost ? createPortal(menu, portalHost) : menu}
    </div>
  );
}
