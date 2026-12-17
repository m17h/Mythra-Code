// The stage header (01 P9, 06 A.5): one 48px row that says what is on the
// stage and what it is doing. Left: the project crumb, the thread title
// (rename in place) and contextual chips. Right: a status readout when not
// idle, Run, the thread "…" menu and the Tools toggle. Written once and used
// by the app, the remote-device stage and the hidden theme preview, so all
// three draw exactly this markup.
//
// Width is handled without measuring content: useWidthBucket writes
// data-size="sm|md|lg" on the header and chrome.css hides the crumb, then
// labels, by bucket. Every hidden label keeps its text in a tooltip or an
// aria-label, and the status region is announced at every width.

import {
  useEffect, useLayoutEffect, useRef, useState,
  type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref,
} from "react";
import { CircleAlert, GitBranch, GitFork, Hand, PanelLeftOpen, PanelRight, Plus, Wrench } from "lucide-react";
import { IconButton, PixelStatus, Tooltip, useWidthBucket, type PixelState } from "./ui";
import { ThreadTitle } from "./ThreadTitle";
import { formatShortcut } from "../lib/shortcuts";

/** Header width buckets: below 560 is sm, below 760 md, else lg. */
export const STAGE_HEADER_BREAKPOINTS = [560, 760] as const;

export interface StageHeaderProps {
  /** Buttons that stand in for a hidden sidebar (show sidebar, new thread). */
  leading?: ReactNode;
  /** The project (or "Chats"); hidden when the header is narrow. */
  crumb?: ReactNode;
  title: ReactNode;
  chips?: ReactNode;
  status?: ReactNode;
  run?: ReactNode;
  menu?: ReactNode;
  tools?: ReactNode;
  /** The open thread is working: draws the signal line under the row. */
  busy?: boolean;
  /** The sidebar is hidden, so the row starts after the macOS traffic lights. */
  edge?: boolean;
  className?: string;
  ref?: Ref<HTMLElement>;
  /** Extra attributes for the root (remote stage, preview). */
  label?: string;
}

/**
 * The 48px title row of the stage. Empty space in it drags the window on
 * macOS (data-tauri-drag-region applies only to the element that carries it,
 * never to the buttons inside).
 */
export function StageHeader({ leading, crumb, title, chips, status, run, menu, tools, busy = false, edge = false, className, ref, label }: StageHeaderProps) {
  const ownRef = useRef<HTMLElement | null>(null);
  useWidthBucket(ownRef, STAGE_HEADER_BREAKPOINTS);
  return (
    <header
      ref={(node) => {
        ownRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) (ref as { current: HTMLElement | null }).current = node;
      }}
      className={className ? `topbar stage-header ${className}` : "topbar stage-header"}
      data-region="stage-header"
      data-busy={busy || undefined}
      data-edge={edge || undefined}
      aria-label={label}
      data-tauri-drag-region
    >
      <div className="topbar-left" data-tauri-drag-region>
        {leading && <div className="stage-leading">{leading}</div>}
        <div className="project-heading stage-heading" data-tauri-drag-region>
          {crumb && <>{crumb}<span className="stage-crumb-sep" aria-hidden="true">/</span></>}
          {title}
        </div>
        {chips && <div className="stage-chips">{chips}</div>}
      </div>
      <div className="topbar-right" data-tauri-drag-region>
        {status}
        {run}
        {menu}
        {tools}
      </div>
      <span className="stage-signal" aria-hidden="true" />
    </header>
  );
}

/** The project crumb: a quiet button that reveals the project in the sidebar. */
export function StageCrumb({ label, title, onReveal }: { label: string; title?: string; onReveal?: () => void }) {
  if (!onReveal) return <span className="stage-crumb" title={title}><span className="ui-truncate">{label}</span></span>;
  return (
    <Tooltip content={title ? `${title} · Show in sidebar` : "Show in sidebar"}>
      <button type="button" className="stage-crumb" onClick={onReveal} aria-label={`${label}, show in sidebar`}>
        <span className="ui-truncate">{label}</span>
      </button>
    </Tooltip>
  );
}

/**
 * The thread title. Double-click or F2 (or "Rename" in the menu) turns it into
 * an input in the same place and font; Enter or leaving the field saves,
 * Escape cancels. The pending fog for automatic titles is ThreadTitle's.
 */
export function StageTitle({
  title, pending = false, muted = false, editing = false, onEditingChange, onRename, threadKey,
}: {
  title: string;
  pending?: boolean;
  /** Placeholder titles ("New thread") are drawn quieter. */
  muted?: boolean;
  editing?: boolean;
  /** Omit to make the title read-only. */
  onEditingChange?: (editing: boolean) => void;
  onRename?: (name: string) => void;
  /** Remounts the title (and its reveal) per thread. */
  threadKey?: string;
}) {
  const editable = Boolean(onEditingChange && onRename) && !pending;
  if (editing && editable) {
    return <StageTitleEditor initial={title} onDone={(name) => {
      onEditingChange!(false);
      if (name !== null) onRename!(name);
    }} />;
  }
  return (
    <span
      className={`stage-title${muted ? " muted" : ""}`}
      title={pending ? undefined : title}
      onDoubleClick={editable ? () => onEditingChange!(true) : undefined}
    >
      <ThreadTitle key={threadKey} title={title} pending={pending} />
    </span>
  );
}

function StageTitleEditor({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const [draft, setDraft] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);
  const settled = useRef(false);
  const finish = (name: string | null) => {
    if (settled.current) return;
    settled.current = true;
    onDone(name);
  };
  useLayoutEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") { event.preventDefault(); finish(draft.trim() || null); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(null); }
  };
  // The sizer and the field share one grid cell, so the field is exactly as
  // wide as its text (plus room for the caret) without measuring.
  return (
    <span className="stage-title-editor">
      <span className="stage-title-sizer" aria-hidden="true">{draft || " "}</span>
      <input
        ref={inputRef}
        value={draft}
        aria-label="Thread name"
        spellCheck={false}
        maxLength={200}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => finish(draft.trim() || null)}
      />
    </span>
  );
}

/** Keeps the end of a branch name, which is usually the part that differs: "ada/…sync-retry". */
export function truncateMiddle(text: string, max = 28): string {
  if (text.length <= max) return text;
  const slash = text.indexOf("/");
  const head = slash > 0 && slash < max / 2 ? slash + 1 : Math.ceil((max - 1) / 3);
  return `${text.slice(0, head)}…${text.slice(text.length - (max - head - 1))}`;
}

/** A header chip (22px): worktree branch, handoff source, parent conversation. */
export function StageChip({ icon, label, tooltip, onClick, mono = false, className, ariaLabel }: {
  icon: ReactNode;
  label: string;
  tooltip: string;
  onClick: () => void;
  mono?: boolean;
  className?: string;
  ariaLabel?: string;
}) {
  const body = <>
    <span className="stage-chip-icon" aria-hidden="true">{icon}</span>
    <span className={`stage-chip-text${mono ? " mono" : ""}`}>{label}</span>
  </>;
  const classes = `stage-chip${className ? ` ${className}` : ""}`;
  return (
    <Tooltip content={tooltip}>
      <button type="button" className={classes} onClick={onClick} aria-label={ariaLabel ?? tooltip}>{body}</button>
    </Tooltip>
  );
}

export function WorktreeChip({ branch, path, onClick, actionLabel = "Show in folder" }: { branch: string | null; path: string; onClick: () => void; actionLabel?: string }) {
  const name = branch || "Worktree";
  return <StageChip className="isolation-chip" icon={<GitBranch size={12} />} label={truncateMiddle(name)} mono={Boolean(branch)}
    tooltip={`Isolated worktree${branch ? ` on ${branch}` : ""} · ${path} · ${actionLabel}`} onClick={onClick} />;
}

export function HandoffChip({ label, tooltip, onClick, parent = false }: { label: string; tooltip: string; onClick: () => void; parent?: boolean }) {
  return <StageChip className={parent ? "handoff-chip parent-chip" : "handoff-chip"} icon={<GitFork size={12} />} label={label} tooltip={tooltip} onClick={onClick} />;
}

// ---- Status ------------------------------------------------------------------

export type StageStatusKind = "idle" | "working" | "paused" | "approval" | "setup" | "unavailable" | "unknown" | "other" | "offline";

const STATUS_GLYPH: Partial<Record<StageStatusKind, PixelState>> = {
  working: "working",
  paused: "paused",
  unknown: "unknown",
  other: "starting",
  offline: "stopped",
};

/** "2:14", "1:02:09": a run timer in tabular figures. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

/** Ticks once a second on its own, so the rest of the header never re-renders for it. */
export function ElapsedTime({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  return <span className="stage-status-time ui-num">{formatElapsed(now - since)}</span>;
}

/**
 * When the current run started: the task's own start time when it has one,
 * otherwise the moment this window first saw the thread busy (sub-agents
 * still working after the root turn ended, for instance). Null while idle.
 */
export function useRunClock(busy: boolean, startedAt?: number | null, scope?: string | null): number | null {
  const seen = useRef<{ scope: string | null | undefined; at: number } | null>(null);
  if (!busy) { seen.current = null; return null; }
  if (startedAt && startedAt <= Date.now()) return startedAt;
  if (!seen.current || seen.current.scope !== scope) seen.current = { scope, at: Date.now() };
  return seen.current.at;
}

/** The one status region: says the full state at every width, including "Ready". */
export function StatusAnnouncement({ word, detail }: { word: string; detail?: string }) {
  return <span className="sr-only" role="status">Status: {word}.{detail && detail !== word ? ` ${detail}` : ""}</span>;
}

/**
 * Status, shown only when it isn't idle (06 A.3, A.5): a PixelStatus glyph,
 * the word and, while working, the run timer ("Working · 2:14"). States that
 * ask something of the person (approval, setup) are buttons. Idle draws
 * nothing but still announces "Ready".
 */
export function StageStatus({ kind, word, detail, since, onAction, actionLabel, actionShortcut }: {
  kind: StageStatusKind;
  word: string;
  detail?: string;
  /** Start of the current run (ms), for the timer. */
  since?: number;
  onAction?: () => void;
  actionLabel?: string;
  actionShortcut?: string;
}) {
  const announced = <StatusAnnouncement word={word} detail={detail} />;
  if (kind === "idle") return <span className="stage-status-slot" data-status="idle">{announced}</span>;
  if ((kind === "approval" || kind === "setup") && onAction) {
    const Icon = kind === "approval" ? Hand : Wrench;
    return (
      <span className="stage-status-slot" data-status={kind}>
        {announced}
        <Tooltip content={detail ?? word} shortcut={actionShortcut}>
          <button type="button" className={`stage-status-action runtime-status-action ${kind === "approval" ? "attention" : "setup"}`}
            aria-label={actionLabel ?? word} onClick={onAction}>
            <Icon size={14} aria-hidden="true" />
            <span className="stage-status-word">{word}</span>
          </button>
        </Tooltip>
      </span>
    );
  }
  const glyph = STATUS_GLYPH[kind];
  return (
    <span className="stage-status-slot" data-status={kind}>
      {announced}
      <Tooltip content={detail ?? word}>
        <span className={`stage-status runtime-status ${kind}`} aria-hidden="true">
          <span className="stage-status-glyph">
            {kind === "unavailable" ? <CircleAlert size={14} /> : glyph ? <PixelStatus state={glyph} size="md" /> : null}
          </span>
          <span className="stage-status-word">{word}</span>
          {kind === "working" && since ? <><span className="stage-status-dot">·</span><ElapsedTime since={since} /></> : null}
        </span>
      </Tooltip>
    </span>
  );
}

// ---- Controls ------------------------------------------------------------------

/**
 * Show sidebar and New thread, at the start of the row while the sidebar is
 * hidden (01 P19), so neither disappears with it.
 */
export function CollapsedSidebarControls({ tucked = false, onShow, onNewThread, newThreadDisabled }: {
  tucked?: boolean;
  onShow: () => void;
  onNewThread?: () => void;
  newThreadDisabled?: boolean;
}) {
  return <>
    <IconButton className="sidebar-show-button" icon={PanelLeftOpen} label={tucked ? "Show sidebar over the chat" : "Show sidebar"}
      shortcut={formatShortcut("toggleSidebar")} onClick={onShow} aria-keyshortcuts="Meta+Backslash Control+Backslash" />
    {onNewThread && <IconButton className="stage-new-thread" icon={Plus} label="New thread" shortcut={formatShortcut("newThread")}
      onClick={onNewThread} disabled={newThreadDisabled} aria-keyshortcuts="Meta+N Control+N" />}
  </>;
}

/**
 * The Tools toggle, always at the far right of the row. A small count of
 * changed files shows on it while the panel is closed, so "3 files changed"
 * is visible without opening Tools.
 */
export function ToolsToggle({ open, onClick, changedFiles, where }: { open: boolean; onClick: () => void; changedFiles?: number | null; where?: string }) {
  const keys = formatShortcut("toggleWorkspace");
  const count = !open && changedFiles ? changedFiles : 0;
  const name = `${open ? "Hide" : "Show"} Tools${where ? ` on ${where}` : ""}`;
  const label = count ? `${name}, ${count} changed file${count === 1 ? "" : "s"}` : name;
  return (
    <Tooltip content={count ? `${name} · ${count} changed file${count === 1 ? "" : "s"}` : name} shortcut={keys}>
      <button type="button" className={`workspace-tools-trigger studio-toggle stage-tools-toggle${open ? " active" : ""}`} data-ct-control="tools-toggle"
        onClick={onClick} aria-label={label} aria-expanded={open} aria-keyshortcuts="Meta+B Control+B">
        <PanelRight size={16} aria-hidden="true" />
        <span className="stage-tools-label">Tools</span>
        {count > 0 && <span className="stage-tools-badge ui-num" aria-hidden="true">{count > 99 ? "99+" : count}</span>}
      </button>
    </Tooltip>
  );
}
