import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Inbox, Search } from "lucide-react";
import { PixelStatus, Popover, Tooltip } from "../ui";
import { formatShortcut, withShortcut } from "../../lib/shortcuts";
import { activitySignals } from "../../lib/activityInbox";
import type { ActivityKind } from "../../lib/activityKinds";
import { useTaskStore } from "../../lib/taskStore";
import type { Thread } from "../../types";

/*
 * The sidebar's primary actions (01 P3, P4). The collapsed sidebar's
 * buttons live in the stage header (StageHeader's CollapsedSidebarControls). New thread keeps `.new-thread-button` (AppChrome) for
 * themes; Search opens the palette; Activity opens its anchored popover.
 */

/**
 * Looks like a search field and opens the command palette. Typing while it
 * has focus opens the palette with what was typed.
 */
export function SearchButton({ onOpen, compact = false }: { onOpen: (initial?: string) => void; compact?: boolean }) {
  return <button type="button" className={`sb-search${compact ? " compact" : ""}`} data-ct-control="sidebar-search"
    aria-label="Search threads, projects and commands" aria-keyshortcuts="Meta+K Control+K" title={withShortcut("Search", "palette")}
    onClick={() => onOpen()}
    onKeyDown={(event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.key.length !== 1 || event.key === " ") return;
      event.preventDefault();
      onOpen(event.key);
    }}>
    <Search size={16} aria-hidden="true" />
    <span className="sb-search-text">Search</span>
    <kbd aria-hidden="true">{formatShortcut("palette")}</kbd>
  </button>;
}

const ATTENTION: ReadonlySet<ActivityKind> = new Set(["approval", "question", "unknown", "paused", "failed", "delivery"]);
const LIVE: ReadonlySet<ActivityKind> = new Set(["starting", "working", "waiting"]);

export interface InboxCounts { attention: number; live: number; unread: number }

/**
 * What the Activity row's badges count on this computer: threads that need
 * you, threads at work, and unread results. Same sources as the Activity list
 * (remote computers are read only while Activity is open).
 */
export function useInboxCounts(known: Readonly<Record<string, Thread>>, archived: ReadonlySet<string>): InboxCounts {
  const statuses = useTaskStore((state) => state.statuses);
  const approvals = useTaskStore((state) => state.approvalQueryToken);
  const parents = useTaskStore((state) => state.parentRuns);
  const workflows = useTaskStore((state) => state.workflowOwners);
  const queue = useTaskStore((state) => state.queueRevision);
  const unreadKey = useTaskStore((state) => {
    let key = "";
    for (const [id, task] of Object.entries(state.tasks)) if (task.unread) key += `${id},`;
    return key;
  });
  // Asynchronous question answers live outside the task store.
  const [clock, setClock] = useState(0);
  useEffect(() => {
    const tick = () => { if (!document.hidden) setClock((value) => value + 1); };
    const timer = window.setInterval(tick, 6_000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);
  return useMemo(() => {
    const counts: InboxCounts = { attention: 0, live: 0, unread: 0 };
    for (const { threadId, kind } of activitySignals()) {
      if (!known[threadId] || archived.has(threadId)) continue;
      if (ATTENTION.has(kind)) counts.attention++;
      else if (LIVE.has(kind)) counts.live++;
      else if (kind === "review") counts.unread++;
    }
    return counts;
    // The store values are read through activitySignals(); they are listed so
    // the counts follow them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [known, archived, statuses, approvals, parents, workflows, queue, unreadKey, clock]);
}

export function inboxLabel({ attention, live, unread }: InboxCounts): string {
  return ["Activity",
    attention ? `${attention} need${attention === 1 ? "s" : ""} you` : "",
    live ? `${live} working` : "",
    unread ? `${unread} new result${unread === 1 ? "" : "s"}` : "",
  ].filter(Boolean).join(", ");
}

/** The app's Activity row: it counts its own badges, so their 6s clock
 * re-renders this row and not the whole app. */
export function LiveInboxNavRow({ known, archived, ...props }: {
  known: Readonly<Record<string, Thread>>;
  archived: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return <InboxNavRow counts={useInboxCounts(known, archived)} {...props} />;
}

/** The Activity nav row and its anchored popover (05 P20). */
export function InboxNavRow({ counts, open, onOpenChange, children }: {
  counts: InboxCounts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return <Popover label="Activity" size="lg" placement="right" align="start" className="inbox-popover" open={open} onOpenChange={onOpenChange}
    trigger={(props) => <Tooltip content="Activity" shortcut={formatShortcut("inbox")}>
      <button {...props} type="button" className={`sb-nav-row sb-inbox${open ? " is-open" : ""}`} data-ct-control="sidebar-inbox"
        aria-label={inboxLabel(counts)} aria-keyshortcuts="Meta+Shift+I Control+Shift+I">
        <Inbox size={16} aria-hidden="true" className="sb-nav-icon" />
        <span className="sb-nav-label">Activity</span>
        <span className="sb-inbox-badges" aria-hidden="true">
          {counts.live > 0 && <span className="sb-live-count"><PixelStatus state="working" size="sm" />{counts.live > 1 && <span className="ui-num">{counts.live}</span>}</span>}
          {counts.attention > 0 && <span className="sb-attention-pill ui-num">{counts.attention}</span>}
          {counts.unread > 0 && !counts.attention && <span className="sb-unread-dot" />}
        </span>
      </button>
    </Tooltip>}>
    {children}
  </Popover>;
}
