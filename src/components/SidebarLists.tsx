import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject,
} from "react";
import { Archive, ChevronDown, ChevronRight, CircleAlert, CornerDownRight, EyeOff, Folder, FolderOpen, MessageSquare, MoreHorizontal, Pin, Plus } from "lucide-react";
import { IconButton, Menu, MenuItem, MenuSeparator, PixelStatus, type IconComponent } from "./ui";
import { ScheduledCountBadge } from "./ScheduledCountBadge";
import type { WorkspaceScheduledCounts } from "../lib/scheduledPromptCounts";

/*
 * The sidebar tree (01 P5): Chats, then every project, each a group of
 * thread cards. One flat list of `role="treeitem"` buttons with
 * `aria-level` (groups 1, threads 2, sub-agent rows 3–4), so paging,
 * nesting and drag-reorder never fight a nested DOM. Every machine (this
 * computer, a remote one) and the theme preview fill the same components.
 */

const visible = (item: HTMLElement) => !item.closest("[hidden], [inert]") && item.getClientRects().length > 0;
const TREE_ITEM = "[role='treeitem']";

/**
 * Tree keyboard model over one scope (both trees of a machine):
 * ↑/↓ move, Home/End jump, → expands a closed group or enters an open one,
 * ← collapses an open one or goes to the parent, Enter/Space activate,
 * Shift+F10 or the context-menu key opens the row's menu. The scope is one
 * Tab stop (roving tabindex); a row's own buttons (+, ···) are pointer-only
 * and stay out of the Tab order, their actions are in the row menu.
 */
export function useTreeKeyboard(scopeRef: RefObject<HTMLElement | null>) {
  const sync = useCallback(() => {
    const scope = scopeRef.current;
    if (!scope) return;
    const items = Array.from(scope.querySelectorAll<HTMLElement>(TREE_ITEM));
    const shown = items.filter(visible);
    // Writes are guarded: this runs on every render of a list that can hold
    // hundreds of rows, and an unchanged attribute must not touch the DOM.
    scope.querySelectorAll<HTMLElement>("[data-tree-action]").forEach((action) => { if (action.tabIndex !== -1) action.tabIndex = -1; });
    const keep = shown.find((item) => item === document.activeElement)
      ?? shown.find((item) => item.getAttribute("aria-current") === "page")
      ?? shown.find((item) => item.dataset.roving === "kept")
      ?? shown[0];
    for (const item of items) {
      const tabIndex = item === keep ? 0 : -1;
      if (item.tabIndex !== tabIndex) item.tabIndex = tabIndex;
      if (item === keep) { if (item.dataset.roving !== "kept") item.dataset.roving = "kept"; }
      else if (item.dataset.roving) delete item.dataset.roving;
    }
  }, [scopeRef]);

  useLayoutEffect(sync);
  useLayoutEffect(() => {
    const scope = scopeRef.current;
    if (!scope) return;
    const observer = new MutationObserver(sync);
    observer.observe(scope, { subtree: true, childList: true, attributeFilter: ["inert", "hidden"] });
    return () => observer.disconnect();
  }, [scopeRef, sync]);

  return useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    const scope = scopeRef.current;
    const target = event.target as HTMLElement;
    if (!scope || event.defaultPrevented || target.tagName === "INPUT" || !target.matches(TREE_ITEM)) return;
    const items = Array.from(scope.querySelectorAll<HTMLElement>(TREE_ITEM)).filter(visible);
    const index = items.indexOf(target);
    if (index < 0) return;
    const level = Number(target.getAttribute("aria-level") || 1);
    const expanded = target.getAttribute("aria-expanded");
    let next: HTMLElement | undefined;
    if (event.key === "ArrowDown") next = items[index + 1];
    else if (event.key === "ArrowUp") next = items[index - 1];
    else if (event.key === "Home") next = items[0];
    else if (event.key === "End") next = items[items.length - 1];
    else if (event.key === "ArrowRight") {
      if (expanded === "false") { event.preventDefault(); target.click(); return; }
      if (expanded === "true") next = items[index + 1];
      else return;
    } else if (event.key === "ArrowLeft") {
      if (expanded === "true") { event.preventDefault(); target.click(); return; }
      for (let cursor = index - 1; cursor >= 0; cursor--) {
        if (Number(items[cursor].getAttribute("aria-level") || 1) < level) { next = items[cursor]; break; }
      }
      if (!next) return;
    } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      target.closest("[data-tree-row]")?.querySelector<HTMLElement>("[data-tree-menu]")?.click();
      return;
    } else return;
    event.preventDefault();
    if (!next) return;
    for (const item of items) item.tabIndex = item === next ? 0 : -1;
    next.focus({ preventScroll: true });
    scrollTreeRowIntoView(next);
  }, [scopeRef]);
}

/**
 * Bring a row into view by scrolling only its tree's scroller. scrollIntoView
 * would also scroll the sidebar itself (overflow: hidden still scrolls), which
 * slides the header and the footer out of place.
 */
export function scrollTreeRowIntoView(row: HTMLElement | null | undefined) {
  const scroller = row?.closest<HTMLElement>(".sb-scroll");
  if (!row || !scroller) return;
  const box = scroller.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  const pad = 8;
  if (rect.top < box.top + pad) scroller.scrollTop -= box.top + pad - rect.top;
  else if (rect.bottom > box.bottom - pad) scroller.scrollTop += Math.min(rect.bottom - (box.bottom - pad), rect.top - (box.top + pad));
}

/** One scrollable region holding a machine's trees, with the shared keyboard model. */
export function SidebarTreeScope({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const onKeyDown = useTreeKeyboard(ref);
  const [edges, setEdges] = useState({ top: false, bottom: false });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    // The fades say "there is more"; they are computed, not always drawn.
    const update = () => {
      const top = node.scrollTop > 1;
      const bottom = node.scrollTop + node.clientHeight < node.scrollHeight - 1;
      setEdges((current) => current.top === top && current.bottom === bottom ? current : { top, bottom });
    };
    update();
    node.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    observer?.observe(node);
    if (node.firstElementChild) observer?.observe(node.firstElementChild);
    return () => { node.removeEventListener("scroll", update); observer?.disconnect(); };
  }, []);
  return <div ref={ref} className={["sb-scroll", className].filter(Boolean).join(" ")} role="group" aria-label={label}
    data-fade-top={edges.top || undefined} data-fade-bottom={edges.bottom || undefined} onKeyDown={onKeyDown}>
    <div className="sb-scroll-content">{children}</div>
  </div>;
}

/** A tree (Chats, Projects). Groups inside it are flat siblings. */
export function SidebarTree({ label, children, className, dropList = false }: { label: string; children: ReactNode; className?: string; dropList?: boolean }) {
  return <div role="tree" aria-label={label} className={["sb-tree", className].filter(Boolean).join(" ")} data-project-drop-list={dropList || undefined}>{children}</div>;
}

/** "Projects  +" between the Chats group and the projects. */
export function TreeSectionHeader({ label, action }: { label: string; action?: ReactNode }) {
  return <div className="sb-section-head">
    <span className="sb-section-label">{label}</span>
    {action}
  </div>;
}

/** A row menu item. `icon` is a lucide component. */
export interface TreeMenuItem {
  label: string;
  icon?: IconComponent;
  description?: string;
  shortcut?: string;
  /** Current value, after the label ("None", "Off"). */
  value?: string;
  checked?: boolean;
  danger?: boolean;
  /** Says why it can't be used; the item stays listed. */
  disabledReason?: string;
  separatorBefore?: boolean;
  onSelect: () => void;
}

/**
 * The `···` of a tree row, on the Menu primitive. Items are built only while
 * the menu is open (a tree can hold hundreds of rows). Right-clicking the row
 * opens the same menu (see `TreeRow`).
 */
export function TreeRowMenu({ label, items, className }: { label: string; items: () => TreeMenuItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  return <Menu label={label} open={open} onOpenChange={setOpen} placement="bottom" align="end" minWidth={208}
    trigger={(props) => <IconButton {...props} label={label} icon={MoreHorizontal} size="sm" tooltip={false}
      className={["sb-row-menu-trigger", className].filter(Boolean).join(" ")} data-tree-action="" data-tree-menu="" tabIndex={-1} />}>
    {open && items().map((item) => [
      item.separatorBefore ? <MenuSeparator key={`${item.label}-separator`} /> : null,
      <MenuItem key={item.label} icon={item.icon} description={item.description} shortcut={item.shortcut} value={item.value}
        checked={item.checked} danger={item.danger} disabled={Boolean(item.disabledReason)} reason={item.disabledReason} onSelect={item.onSelect}>
        {item.label}
      </MenuItem>,
    ])}
  </Menu>;
}

/** Right-click on a row opens its `···` menu, where the pointer is. */
function openRowMenu(event: ReactMouseEvent<HTMLElement>) {
  const trigger = event.currentTarget.querySelector<HTMLElement>("[data-tree-menu]");
  if (!trigger) return;
  event.preventDefault();
  trigger.click();
}

/** The live and waiting counts a collapsed group shows instead of its rows. */
export function GroupSummary({ working = 0, attention = 0, scheduled }: { working?: number; attention?: number; scheduled?: Partial<WorkspaceScheduledCounts> }) {
  return <span className="sb-group-summary" aria-hidden="true">
    <ScheduledCountBadge {...scheduled} />
    {working > 0 && <span className="sb-live-count" title={`${working} working`}><PixelStatus state="working" size="sm" />{working > 1 && <span className="ui-num">{working}</span>}</span>}
    {attention > 0 && <span className="sb-attention-pill ui-num" title={`${attention} need${attention === 1 ? "s" : ""} you`}>{attention}</span>}
  </span>;
}

/**
 * A group header: Chats or a project. Clicking toggles it; it never changes
 * what the stage shows (the group's `+` starts a thread there). The folder
 * opens with the group, and the chevron takes the icon's place on hover.
 */
export function TreeGroup({
  name, kind = "project", title, label, expanded, holdsCurrent = false, pinned = false, error,
  summary, onToggle, newThread, menuLabel, menu, posinset, setsize, wrapProps, className, children,
}: {
  name: string;
  kind?: "chats" | "project";
  /** Tooltip: the folder path. */
  title?: string;
  /** Accessible name with counts ("mythra-web, 1 needs approval, 2 working"). */
  label: string;
  expanded: boolean;
  /** The open thread or landing is in this group. */
  holdsCurrent?: boolean;
  pinned?: boolean;
  /** The project failed to load; shown instead of its folder icon. */
  error?: string;
  /** Shown while the group is collapsed. */
  summary?: ReactNode;
  onToggle: () => void;
  newThread?: { label: string; onClick: () => void; disabledReason?: string };
  menuLabel: string;
  menu?: () => TreeMenuItem[];
  posinset?: number;
  setsize?: number;
  wrapProps?: HTMLAttributes<HTMLDivElement> & { [data: `data-${string}`]: string | undefined };
  className?: string;
  children?: ReactNode;
}) {
  const Icon = error ? CircleAlert : kind === "chats" ? MessageSquare : expanded ? FolderOpen : Folder;
  return <div role="none" {...wrapProps} className={["sb-group", "workspace-row-wrap", expanded ? "is-open" : "", holdsCurrent ? "active" : "", className].filter(Boolean).join(" ")}>
    <div role="none" className="sb-group-head" data-tree-row="" onContextMenu={menu ? openRowMenu : undefined}>
      <button type="button" role="treeitem" aria-level={1} aria-expanded={expanded} aria-posinset={posinset} aria-setsize={setsize}
        aria-label={label} title={error ?? title} className={["sb-group-row", "workspace-row", kind === "chats" ? "chat" : ""].filter(Boolean).join(" ")} onClick={onToggle}>
        <span className={`sb-group-icon${error ? " is-error" : ""}`} aria-hidden="true">
          <Icon size={16} className="sb-group-glyph" />
          <ChevronRight size={12} className="sb-group-chevron" />
        </span>
        <span className="sb-group-name workspace-name">{name}</span>
        {pinned && <Pin size={12} className="sb-group-pin" aria-hidden="true" />}
        {!expanded && summary}
      </button>
      <div className="sb-group-actions">
        {newThread && <IconButton label={newThread.disabledReason ?? newThread.label} icon={Plus} size="sm" data-tree-action="" tabIndex={-1}
          disabled={Boolean(newThread.disabledReason)} onClick={newThread.onClick} className="sb-group-new" />}
        {menu && <TreeRowMenu label={menuLabel} items={menu} />}
      </div>
    </div>
    {expanded && <div role="none" className="sb-group-rows">{children}</div>}
  </div>;
}

/** One thread row: the card plus its `···`, and its nested rows (sub-agents). */
export function ThreadTreeRow({ current, card, menuLabel, menu, className, children }: {
  current: boolean;
  card: ReactNode;
  menuLabel: string;
  menu?: () => TreeMenuItem[];
  className?: string;
  children?: ReactNode;
}) {
  return <>
    <div role="none" className={["thread-row-wrap", current ? "active" : "", className].filter(Boolean).join(" ")} data-tree-row="" onContextMenu={menu ? openRowMenu : undefined}>
      {card}
      {menu && <TreeRowMenu label={menuLabel} items={menu} className="sb-card-menu" />}
    </div>
    {children}
  </>;
}

/** "↳ 2 sub-agents · 1 working" under a parent card; expands its children in place. */
export function SubAgentDisclosure({ count, working, attention = 0, expanded, onToggle, level }: {
  count: number; working: number; attention?: number; expanded: boolean; onToggle: () => void; level: number;
}) {
  const words = `${count} sub-agent${count === 1 ? "" : "s"}${attention ? ` · ${attention} need${attention === 1 ? "s" : ""} you` : working ? ` · ${working} working` : ""}`;
  return <button type="button" role="treeitem" aria-level={level} aria-expanded={expanded} className="sb-subagents-row" onClick={onToggle}>
    <CornerDownRight size={12} aria-hidden="true" className="sb-subagents-icon" />
    {working > 0 && <PixelStatus state="working" size="sm" />}
    <span className="ui-truncate">{words}</span>
    <ChevronDown size={12} aria-hidden="true" className="sb-subagents-chevron" />
  </button>;
}

/** "Show 9 more" / "Show less" at the end of a paged group. */
export function TreeShowMore({ hidden, expanded, onClick, level = 2 }: { hidden: number; expanded: boolean; onClick: () => void; level?: number }) {
  return <button type="button" role="treeitem" aria-level={level} className="sb-more-row" onClick={onClick}>
    {expanded ? "Show less" : `Show ${hidden} more`}
  </button>;
}

/**
 * "5 hidden projects · Show" at the end of the project list while unpinned
 * projects are hidden. One click shows them all again; what's going on in
 * the hidden ones (working, needs you, scheduled) stays visible here.
 */
export function HiddenProjectsRow({ count, summary, summaryLabel, onShow }: { count: number; summary?: ReactNode; summaryLabel?: string; onShow: () => void }) {
  const words = `${count} hidden project${count === 1 ? "" : "s"}`;
  return <button type="button" role="treeitem" aria-level={1} className="sb-hidden-projects-row" onClick={onShow}
    aria-label={[words, summaryLabel, "Show all projects"].filter(Boolean).join(", ")} title="Show all projects">
    <span className="sb-group-icon" aria-hidden="true"><EyeOff size={14} /></span>
    <span className="sb-hidden-projects-words ui-truncate">{words}<span className="sb-hidden-projects-show"> · Show</span></span>
    {summary}
  </button>;
}

/** A quiet line in an empty group ("No chats yet"). Not a tree item. */
export function TreeEmptyRow({ children }: { children: ReactNode }) {
  return <div role="none" className="sb-empty-row">{children}</div>;
}

/** "Archived · 4" at the end of a group whose archived threads are shown. */
export function ArchivedDisclosure({ count, expanded, onToggle, scheduledLabel }: { count: number; expanded: boolean; onToggle: () => void; scheduledLabel?: string }) {
  return <button type="button" role="treeitem" aria-level={2} aria-expanded={expanded} className="sb-archived-row archived-toggle" onClick={onToggle}
    aria-label={`Archived, ${count} thread${count === 1 ? "" : "s"}${scheduledLabel ? `, ${scheduledLabel}` : ""}`}>
    <Archive size={12} aria-hidden="true" />
    <span>Archived</span>
    <span className="sb-archived-count ui-num">{count}</span>
    <ChevronDown size={12} aria-hidden="true" className="sb-archived-chevron" />
  </button>;
}

/** An archived thread: Enter or a click opens its menu (Restore, Delete forever). */
export function ArchivedTreeRow({ title, detail, label, menuLabel, menu, extra }: { title: string; detail?: string; label: string; menuLabel: string; menu: () => TreeMenuItem[]; extra?: ReactNode }) {
  return <div role="none" className="thread-row-wrap archived sb-archived-thread" data-tree-row="" onContextMenu={openRowMenu}>
    <button type="button" role="treeitem" aria-level={3} aria-label={label} title={detail} className="thread-row archived-label"
      onClick={(event) => event.currentTarget.parentElement?.querySelector<HTMLElement>("[data-tree-menu]")?.click()}>
      <span className="archived-thread-title ui-truncate">{title}</span>
      {extra}
    </button>
    <TreeRowMenu label={menuLabel} items={menu} className="sb-card-menu" />
  </div>;
}

/** First run: no projects yet. Chats stays above it, so chatting works right away. */
export function NoProjectsCard({ onOpen, disabledReason }: { onOpen: () => void; disabledReason?: string }) {
  return <button type="button" className="sb-no-projects empty-project-button" onClick={onOpen} disabled={Boolean(disabledReason)} title={disabledReason}>
    <FolderOpen size={16} aria-hidden="true" />
    <span className="sb-no-projects-copy">
      <strong>Open a project folder</strong>
      <span>Agents work inside a folder on this computer.</span>
    </span>
  </button>;
}

export function ThreadRenameInput({ initial, onCommit, onCancel }: { initial: string; onCommit: (name: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(initial);
  const cancelled = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.select(); }, []);
  return <div className="thread-rename-row" role="none">
    <input
      ref={ref}
      autoFocus
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => { if (!cancelled.current) onCommit(draft); }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") onCommit(draft);
        if (event.key === "Escape") {
          cancelled.current = true;
          onCancel();
        }
      }}
      aria-label="Thread name"
    />
  </div>;
}
