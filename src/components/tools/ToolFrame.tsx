import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { Info, X, type LucideIcon } from "lucide-react";
import { PANE_BOUNDS, reviewWideFit } from "../../hooks/usePaneResize";
import { STUDIO_TAB_GROUPS, type StudioTab } from "../../lib/studioTabs";
import { toolShortcutFor } from "../../lib/toolShortcuts";
import { STUDIO_TAB_META } from "../studioTabMeta";
import { AppActionMenu, type AppActionMenuItem } from "../AppActionMenu";
import { InfoPopover } from "../InfoPopover";
import { Banner, EmptyState, IconButton, PixelWorkingMark, Tooltip, useWidthBucket } from "../ui";
import "./tools.css";

/** How long the panel keeps its content mounted while it slides closed. */
export const STUDIO_DOCK_EXIT_MS = 320;

/** The tab strip in order, each tool knowing its group (for the hairlines between groups). */
const TABS = STUDIO_TAB_GROUPS.flatMap((group, index) => group.tabs.map((id) => ({ id, ...STUDIO_TAB_META[id], group: index })));

/**
 * What a tab shows after its label (or over its icon when the label is
 * hidden). `label` is spoken with the tab's name.
 */
export interface ToolBadge {
  label: string;
  /** A short count or ↑2/↓1 text. */
  text?: string;
  /** A 6px status dot. */
  dot?: "success" | "warning" | "danger" | "info";
  /** Sub-agents are working: the dot-matrix working mark. */
  working?: boolean;
}
export type ToolBadges = Partial<Record<StudioTab, ToolBadge | null | undefined>>;

/** ⌥⌘ number for a tool (lib/toolShortcuts.ts: ⌥⌘1–6 in strip order). */
function tabShortcut(tab: StudioTab): string {
  return toolShortcutFor(tab);
}

const ToolMenuHostContext = createContext<HTMLElement | null>(null);

/**
 * The current tool's overflow menu. It renders into the `···` slot at the
 * right end of the tab strip, so every tool's secondary actions sit in the
 * same place.
 */
export function ToolMenu({ items, label = "More actions" }: { items: AppActionMenuItem[]; label?: string }) {
  const host = useContext(ToolMenuHostContext);
  if (!items.length) return null;
  const menu = <AppActionMenu compact ariaLabel={label} triggerTitle={label} items={items} className="tool-menu" />;
  return host ? createPortal(menu, host) : null;
}

/**
 * The 36px row under the tab strip: the tool's selector on the left (scope,
 * branch, path, session) and its actions on the right. `meta` is a quiet
 * line between them, such as the machine a remote panel reads.
 */
export function ToolToolbar({ label, start, meta, children }: {
  label: string;
  start?: ReactNode;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  return <div className="tool-toolbar" role="group" aria-label={label}>
    {start && <div className="tool-toolbar-start">{start}</div>}
    {meta && <span className="tool-toolbar-meta">{meta}</span>}
    {children && <div className="tool-toolbar-actions">{children}</div>}
  </div>;
}

/** The one section heading style in every tool. */
export function SectionHeading({ children, id, action }: { children: ReactNode; id?: string; action?: ReactNode }) {
  if (!action) return <h3 className="tool-section-heading panel-label" id={id}>{children}</h3>;
  return <div className="tool-section-head"><h3 className="tool-section-heading panel-label" id={id}>{children}</h3>{action}</div>;
}

const NOTE_TONES = { info: "info", warning: "warning", error: "danger", success: "success" } as const;

/**
 * The one note style inside a tool: an inline banner with one short line and
 * the longer explanation behind an ⓘ.
 */
export function DockNote({ tone = "info", icon, info, role, children }: {
  tone?: "info" | "warning" | "error" | "success";
  icon?: LucideIcon;
  info?: ReactNode;
  role?: "status" | "alert";
  children: ReactNode;
}) {
  return <Banner
    tone={NOTE_TONES[tone]}
    icon={icon}
    role={role}
    className="dock-note"
    action={info ? <InfoPopover label="More about this" className="dock-note-info" triggerClassName="dock-note-info-trigger" trigger={<Info size={14} aria-hidden="true" />}>{info}</InfoPopover> : undefined}
  >{children}</Banner>;
}

/** One empty state for every tool: left aligned, at the top of the content. */
export function Empty({ icon, title, text, action, compact }: {
  icon: LucideIcon;
  title: string;
  text: ReactNode;
  action?: { label: string; onClick: () => void; icon?: LucideIcon };
  compact?: boolean;
}) {
  return <EmptyState className={`tool-empty${compact ? " compact" : ""}`} size="md" icon={icon} title={title} text={text} action={action} />;
}

function TabBadge({ badge }: { badge: ToolBadge }) {
  if (badge.working) return <PixelWorkingMark size="xs" className="tool-tab-badge working" />;
  if (badge.dot) return <span className={`tool-tab-badge tool-tab-dot ${badge.dot}`} aria-hidden="true" />;
  if (badge.text) return <span className="tool-tab-badge tool-tab-count" aria-hidden="true">{badge.text}</span>;
  return null;
}

/**
 * The Tools panel: its resize edge, a 48px header holding the tab strip
 * (aligned with the window's title row), the `···` and close buttons, and
 * the panel each tool fills. Local and remote panels both render through it.
 */
export function StudioDockFrame({ children, ...props }: {
  open: boolean;
  /** A modal (Settings, onboarding, voice input) covers the app: keep the panel out of reach. */
  covered?: boolean;
  rootRef?: Ref<HTMLElement>;
  onResizeStart?: (event: React.PointerEvent) => void;
  onResizeKeyDown?: (event: React.KeyboardEvent) => void;
  resizeValue?: number;
  /** The widest the panel may be dragged to in this window (defaults to the pane bound). */
  resizeMax?: number;
  tab: StudioTab;
  onTab: (tab: StudioTab) => void;
  /** Closes Tools (the same as the Tools button and ⌘B). */
  onClose?: () => void;
  /** Counts, dots and the working mark shown on the tabs. */
  badges?: ToolBadges;
  /** @deprecated Every tool now lays out as toolbar, scrolling content and an optional footer. */
  fillChanges?: boolean;
  /** Changes is in review mode: the panel takes most of the window until turned off. */
  wide?: boolean;
  /** Leaves review mode (a click on the dimmed strip of conversation beside it). */
  onExitWide?: () => void;
  /** How much wider (shell px) review mode would draw the panel in this window. */
  onWideRoom?: (gain: number) => void;
  children: ReactNode;
}) {
  const tabsRef = useRef<HTMLDivElement>(null);
  const ownRootRef = useRef<HTMLElement | null>(null);
  const forwardedRef = props.rootRef;
  const setRoot = useMemo(() => (node: HTMLElement | null) => {
    ownRootRef.current = node;
    if (typeof forwardedRef === "function") forwardedRef(node);
    else if (forwardedRef) (forwardedRef as { current: HTMLElement | null }).current = node;
  }, [forwardedRef]);
  const [menuHost, setMenuHost] = useState<HTMLElement | null>(null);
  // Width buckets, not raw widths, so a resize drag re-renders nothing until
  // a breakpoint is crossed (the drag itself only moves --dock-width).
  const size = useWidthBucket(ownRootRef, [420, 560]);
  const dockSize = size === "sm" ? "narrow" : size === "md" ? "medium" : "wide";
  const allLabels = size === "lg";

  // Closing the panel while focus is inside it (⌘B from the terminal, say)
  // would drop focus to the page. Hand it to the button that reopens it.
  useEffect(() => {
    if (props.open) return;
    const root = ownRootRef.current;
    if (!root || !root.contains(document.activeElement)) return;
    const trigger = document.querySelector<HTMLElement>(".workspace-tools-trigger:not(:disabled)")
      ?? document.querySelector<HTMLElement>(".composer textarea");
    trigger?.focus();
  }, [props.open]);
  // Review mode is a drawer that starts below the title row, so the app's
  // status, Run, Search and the Tools toggle stay visible and usable. Its top
  // edge follows the bar's real height and the dimmed strip beside it starts
  // where the chat column does.
  const wideShown = Boolean(props.wide && props.open);
  const [reviewEdge, setReviewEdge] = useState<{ top: number; left: number; strip: number } | null>(null);
  const onWideRoom = props.onWideRoom;
  const measuresWide = props.open && (wideShown || Boolean(onWideRoom));
  useLayoutEffect(() => {
    if (!measuresWide) { setReviewEdge(null); return; }
    const topbar = document.querySelector<HTMLElement>(".local-machine-surface > .topbar");
    const main = document.querySelector<HTMLElement>(".main-panel");
    const dock = ownRootRef.current;
    const measure = () => {
      // Layout pixels (offset*), so the values stay right under UI zoom.
      const top = topbar ? topbar.offsetTop + topbar.offsetHeight : 0;
      const left = main ? main.offsetLeft : 0;
      // In review mode the panel floats and the main panel runs to the edge.
      const docked = dock && !dock.classList.contains("review-wide") ? dock.offsetWidth : 0;
      const shellWidth = main ? main.offsetLeft + main.offsetWidth + docked : 0;
      const fit = reviewWideFit({ shellWidth, mainLeft: left, mainWidth: shellWidth - left });
      if (!wideShown && docked) onWideRoom?.(fit.width - docked);
      if (!wideShown) return;
      setReviewEdge((current) => current && current.top === top && current.left === left && current.strip === fit.strip ? current : { top, left, strip: fit.strip });
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (topbar) observer?.observe(topbar);
    if (main) observer?.observe(main);
    if (dock) observer?.observe(dock);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [measuresWide, wideShown, onWideRoom]);
  const reviewEdgeStyle = wideShown && reviewEdge
    ? { "--review-top": `${reviewEdge.top}px`, "--review-left": `${reviewEdge.left}px`, "--review-strip": `${reviewEdge.strip}px` } as CSSProperties
    : undefined;
  // Leaving review mode (Narrow, Escape, the dimmed strip, ⌘L) must not drop
  // focus onto the page: if it isn't somewhere useful, the toggle takes it.
  const wasWide = useRef(false);
  useEffect(() => {
    const leaving = wasWide.current && !wideShown;
    wasWide.current = wideShown;
    if (!leaving || !props.open) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== document.body && !active.closest("[inert]")) return;
      ownRootRef.current?.querySelector<HTMLElement>(".diff-wide-toggle")?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [wideShown, props.open]);
  // Opening and closing slide the panel's width. While it slides, the panel
  // keeps the width it settles at (dock.css, [data-sliding] and .closed), so
  // the content is laid out once instead of every frame: the terminal sends
  // one PTY resize rather than one per intermediate grid. The body's own fade
  // is kept for tab switches made while the panel is open.
  const [motion, setMotion] = useState({ open: props.open, tab: props.tab, sliding: false, tabSwitched: false });
  if (motion.open !== props.open || motion.tab !== props.tab) {
    setMotion({
      open: props.open,
      tab: props.tab,
      sliding: motion.open !== props.open || motion.sliding,
      tabSwitched: props.open && (motion.tabSwitched || (motion.open && motion.tab !== props.tab)),
    });
  }
  const sliding = motion.sliding;
  useEffect(() => {
    if (!sliding) return;
    const root = ownRootRef.current;
    const settle = () => setMotion((current) => (current.sliding ? { ...current, sliding: false } : current));
    const onEnd = (event: TransitionEvent) => { if (event.target === root && event.propertyName === "width") settle(); };
    root?.addEventListener("transitionend", onEnd);
    // Reduced motion, the overlay sheet (which slides by transform) and
    // themes without the width transition never send a width transitionend.
    const timer = window.setTimeout(settle, STUDIO_DOCK_EXIT_MS);
    return () => { root?.removeEventListener("transitionend", onEnd); window.clearTimeout(timer); };
  }, [sliding, props.open]);
  // `inert` already keeps a closed or covered panel out of reach; the
  // explicit tab stops below also hold where inert isn't supported.
  const reachable = props.open && !props.covered;
  const idPrefix = useId();
  const tabId = (tab: StudioTab) => `${idPrefix}-tab-${tab}`;
  const panelId = `${idPrefix}-panel`;

  // The selected fill travels to the selected tab. It is measured only when
  // the tab, the label mode or a badge changes, never during a resize drag.
  const badgeKey = TABS.map(({ id }) => { const badge = props.badges?.[id]; return badge ? `${badge.text ?? ""}${badge.dot ?? ""}${badge.working ? "w" : ""}` : ""; }).join("|");
  useLayoutEffect(() => {
    const list = tabsRef.current;
    const active = list?.querySelector<HTMLElement>(`[data-studio-tab="${props.tab}"]`);
    if (!list || !active) return;
    list.style.setProperty("--tab-x", `${active.offsetLeft}px`);
    list.style.setProperty("--tab-w", `${active.offsetWidth}px`);
  }, [props.tab, allLabels, badgeKey, props.open]);

  // Horizontal tablist: arrows move between tools and select as they go,
  // Home and End jump to the ends. Focus follows selection.
  const moveTab = (offset: number, absolute?: "first" | "last") => {
    const index = TABS.findIndex((entry) => entry.id === props.tab);
    const next = absolute === "first" ? 0 : absolute === "last" ? TABS.length - 1 : (index + offset + TABS.length) % TABS.length;
    const target = TABS[next];
    props.onTab(target.id);
    tabsRef.current?.querySelector<HTMLButtonElement>(`[data-studio-tab="${target.id}"]`)?.focus();
  };

  return (<>
    <aside ref={setRoot} className={`studio-dock ${props.open ? "open" : "closed"}${wideShown ? " review-wide" : ""}`} style={reviewEdgeStyle} data-sliding={sliding || undefined} data-dock-size={dockSize} aria-label="Tools" aria-hidden={!reachable || undefined} inert={!reachable ? true : undefined}>
      {props.onResizeStart && (
        <div
          className="pane-resize dock-resize"
          onPointerDown={props.onResizeStart}
          onKeyDown={reachable ? props.onResizeKeyDown : undefined}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Tools"
          title="Drag to resize Tools (or use the arrow keys)"
          aria-valuemin={PANE_BOUNDS.dock.min}
          aria-valuemax={props.resizeMax ?? PANE_BOUNDS.dock.max}
          aria-valuenow={props.resizeValue === undefined ? undefined : Math.round(props.resizeValue)}
          tabIndex={reachable ? 0 : -1}
        />
      )}
      {/* With the overlay title bar (macOS) the header row is window chrome:
          its empty space drags the window. The attribute applies only to the
          element that carries it, so the tab strip's gaps get it too. */}
      <div className="tools-header" data-tauri-drag-region>
        <div
          className="studio-tabs"
          data-tauri-drag-region
          role="tablist"
          aria-orientation="horizontal"
          aria-label="Tools"
          ref={tabsRef}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" || event.key === "ArrowDown") { event.preventDefault(); moveTab(1); }
            else if (event.key === "ArrowLeft" || event.key === "ArrowUp") { event.preventDefault(); moveTab(-1); }
            else if (event.key === "Home") { event.preventDefault(); moveTab(0, "first"); }
            else if (event.key === "End") { event.preventDefault(); moveTab(0, "last"); }
          }}
        >
          <span className="studio-tab-indicator" aria-hidden="true" />
          {TABS.map(({ id, label, icon: Icon, group }, index) => {
            const active = props.tab === id;
            const showLabel = allLabels || active;
            const badge = props.badges?.[id] ?? null;
            const shortcut = tabShortcut(id);
            const button = (
              <button
                key={id}
                id={tabId(id)}
                type="button"
                data-studio-tab={id}
                data-studio-group={group}
                data-ct-control="tools-tab"
                role="tab"
                className={`${active ? "active" : ""}${showLabel ? " labelled" : " icon-only"}`}
                onClick={() => props.onTab(id)}
                aria-label={badge ? `${label}, ${badge.label}` : label}
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={reachable && active ? 0 : -1}
              >
                <Icon size={16} aria-hidden="true" />
                {showLabel && <span className="tool-tab-label">{label}</span>}
                {badge && <TabBadge badge={badge} />}
              </button>
            );
            return [
              index > 0 && TABS[index - 1].group !== group && <span key={`group-${group}`} className="studio-tab-separator" aria-hidden="true" />,
              showLabel && !badge ? button : <Tooltip key={id} content={badge ? `${label} · ${badge.label}` : label} shortcut={shortcut || undefined}>{button}</Tooltip>,
            ];
          })}
        </div>
        <span className="tools-header-menu" ref={setMenuHost} />
        {props.onClose && <IconButton className="tools-close" label="Close Tools" icon={X} size="sm" shortcut="toggleWorkspace" onClick={props.onClose} tabIndex={reachable ? 0 : -1} />}
      </div>
      <ToolMenuHostContext.Provider value={menuHost}>
        <div className={`studio-panel tool-panel tool-${props.tab}${motion.tabSwitched ? " tab-motion" : ""}`} role="tabpanel" id={panelId} aria-labelledby={tabId(props.tab)} tabIndex={reachable ? 0 : -1}>
          {children}
        </div>
      </ToolMenuHostContext.Provider>
    </aside>
    {/* The conversation beside review mode is dimmed and inert (App), and a
        click on it returns Tools to its usual width. Pointer only: keyboard
        users have Narrow and Escape. */}
    {wideShown && !props.covered && (
      <div
        className="review-wide-scrim"
        style={reviewEdgeStyle}
        aria-hidden="true"
        title="Return Tools to its usual width"
        onPointerDown={(event) => { if (event.button === 0) { event.preventDefault(); props.onExitWide?.(); } }}
      />
    )}
  </>);
}

/** Content that scrolls under a tool's toolbar. */
export function ToolBody({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return <div className={`tool-body${className ? ` ${className}` : ""}`} aria-label={label}>{children}</div>;
}
