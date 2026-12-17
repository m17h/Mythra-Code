import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, CircleAlert, Info, TriangleAlert, X } from "lucide-react";
import { cx } from "./cx";
import type { IconComponent } from "./Icon";
import { PixelStatus } from "./PixelStatus";
import { supportsTopLayer } from "./anchor";

/**
 * Toasts (02 P9.14, 05 P17): one queue for the whole app.
 *
 *   toast.success("Thread archived")
 *   toast.show({ kind: "info", title: "Theme changed to Aurora", detail: "By Claude", actions: [{ label: "Undo", run }] })
 *   const id = toast.progress("Pushing to GitHub…"); … toast.update(id, { kind: "success", title: "Pushed" })
 *
 * - Kinds: info (4s), success (3s), warning (6s), error (stays until closed,
 *   announced assertively), progress (working mark; stays until updated).
 *   Toasts with actions stay 7s. Hover, focus and a blurred window pause the
 *   timer.
 * - Top-right of the window, 12px below the title row, 16px from the right
 *   edge (plus `--toast-inset-right`, which the shell sets to the Tools
 *   panel's width while it is open, so toasts never cover a toolbar).
 * - Newest on top, at most 3 visible; older ones collapse into "+N more".
 *   A `pinned` toast (a request that is still waiting) has no close button,
 *   sits above the others and never folds; only its actions or code end it.
 * - The same message twice refreshes the visible toast instead of stacking.
 * - Rendered in the top layer, exempt from modal inertness, so Undo stays
 *   reachable over dialogs. Class prefix `app-toast` (protected for themes).
 * - Copy: past tense, no final period for one-liners ("Thread archived").
 */
export type ToastKind = "info" | "success" | "warning" | "error" | "progress";
export interface ToastAction { label: string; run: () => void }
/** Why a toast left: one of its actions, the close button (or code), or its timer. */
export type ToastCloseReason = "action" | "dismiss" | "timeout";
export interface ToastInput {
  kind?: ToastKind;
  title: string;
  detail?: string;
  actions?: ToastAction[];
  /** Override the kind's default lifetime (0 = stay until closed). */
  durationMs?: number;
  /** Called once when the toast leaves the queue, before an action's own `run`. */
  onClose?: (reason: ToastCloseReason) => void;
  /** No close button, always visible above the others (use with durationMs 0). */
  pinned?: boolean;
}
export interface ToastEntry extends Required<Pick<ToastInput, "kind" | "title">> {
  id: string;
  detail?: string;
  actions?: ToastAction[];
  durationMs: number;
  onClose?: (reason: ToastCloseReason) => void;
  pinned?: boolean;
  /** Bumped when the same toast is shown again, restarting its timer. */
  revision: number;
}

const DEFAULT_MS: Record<ToastKind, number> = { info: 4_000, success: 3_000, warning: 6_000, error: 0, progress: 0 };
const ACTION_MS = 7_000;
const VISIBLE = 3;

let entries: ToastEntry[] = [];
let counter = 0;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => entries;

function lifetime(kind: ToastKind, actions: ToastAction[] | undefined, override: number | undefined): number {
  if (override !== undefined) return override;
  if (kind === "error" || kind === "progress") return 0;
  return actions?.length ? ACTION_MS : DEFAULT_MS[kind];
}

function show(input: ToastInput | string, kind?: ToastKind): string {
  const value: ToastInput = typeof input === "string" ? { title: input, kind } : input;
  const resolvedKind = value.kind ?? kind ?? "info";
  const actions = value.actions?.length ? value.actions : undefined;
  const same = entries.find((entry) => entry.title === value.title && entry.kind === resolvedKind && entry.detail === value.detail);
  if (same) {
    entries = [{ ...same, actions, onClose: value.onClose ?? same.onClose, pinned: value.pinned ?? same.pinned, durationMs: lifetime(resolvedKind, actions, value.durationMs), revision: same.revision + 1 }, ...entries.filter((entry) => entry !== same)];
    emit();
    return same.id;
  }
  const id = `toast-${++counter}`;
  entries = [{ id, kind: resolvedKind, title: value.title, detail: value.detail, actions, onClose: value.onClose, pinned: value.pinned, durationMs: lifetime(resolvedKind, actions, value.durationMs), revision: 0 }, ...entries];
  emit();
  return id;
}

function update(id: string, patch: Partial<ToastInput>): void {
  let found = false;
  entries = entries.map((entry) => {
    if (entry.id !== id) return entry;
    found = true;
    const kind = patch.kind ?? entry.kind;
    const actions = patch.actions !== undefined ? (patch.actions.length ? patch.actions : undefined) : entry.actions;
    return { ...entry, ...patch, kind, actions, durationMs: lifetime(kind, actions, patch.durationMs), revision: entry.revision + 1 };
  });
  if (found) emit();
}

function dismiss(id: string, reason: ToastCloseReason = "dismiss"): void {
  const leaving = entries.find((entry) => entry.id === id);
  if (!leaving) return;
  entries = entries.filter((entry) => entry !== leaving);
  emit();
  leaving.onClose?.(reason);
}

export const toast = {
  show,
  update,
  dismiss,
  clear: () => {
    const leaving = entries;
    entries = [];
    emit();
    for (const entry of leaving) entry.onClose?.("dismiss");
  },
  info: (title: string, options?: Omit<ToastInput, "title" | "kind">) => show({ ...options, title, kind: "info" }),
  success: (title: string, options?: Omit<ToastInput, "title" | "kind">) => show({ ...options, title, kind: "success" }),
  warning: (title: string, options?: Omit<ToastInput, "title" | "kind">) => show({ ...options, title, kind: "warning" }),
  error: (title: string, options?: Omit<ToastInput, "title" | "kind">) => show({ ...options, title, kind: "error" }),
  progress: (title: string, options?: Omit<ToastInput, "title" | "kind">) => show({ ...options, title, kind: "progress" }),
};

export function useToasts(): ToastEntry[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

const ICONS: Record<Exclude<ToastKind, "progress">, IconComponent> = { info: Info, success: Check, warning: TriangleAlert, error: CircleAlert };

function ToastItem({ entry }: { entry: ToastEntry }) {
  const [paused, setPaused] = useState(false);
  const remaining = useRef(entry.durationMs);
  const startedAt = useRef(0);
  useEffect(() => { remaining.current = entry.durationMs; }, [entry.durationMs, entry.revision]);
  useEffect(() => {
    if (!entry.durationMs || paused) return;
    startedAt.current = Date.now();
    const timer = window.setTimeout(() => dismiss(entry.id, "timeout"), Math.max(0, remaining.current));
    return () => {
      window.clearTimeout(timer);
      remaining.current -= Date.now() - startedAt.current;
    };
  }, [entry.durationMs, entry.id, entry.revision, paused]);
  useEffect(() => {
    const onBlur = () => setPaused(true);
    const onFocus = () => setPaused(false);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => { window.removeEventListener("blur", onBlur); window.removeEventListener("focus", onFocus); };
  }, []);
  const Glyph = entry.kind === "progress" ? null : ICONS[entry.kind];
  const urgent = entry.kind === "error";
  return (
    <div
      className={cx("app-toast", "ui-toast", entry.kind)}
      role={urgent ? "alert" : "status"}
      aria-live={urgent ? "assertive" : "polite"}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false); }}
    >
      <span className="app-toast-icon ui-toast-icon">{Glyph ? <Glyph size={16} aria-hidden="true" /> : <PixelStatus state="working" size="sm" tone="current" />}</span>
      <div className="ui-toast-copy">
        <span className="ui-toast-title">{entry.title}</span>
        {entry.detail && <span className="ui-toast-detail">{entry.detail}</span>}
        {entry.actions && <span className="app-toast-actions ui-toast-actions">
          {entry.actions.map((action) => <button type="button" key={action.label} className="ui-button ui-button-ghost ui-button-sm" onClick={() => { dismiss(entry.id, "action"); action.run(); }}><span className="ui-button-label">{action.label}</span></button>)}
        </span>}
      </div>
      {!entry.pinned && <button type="button" className="ui-toast-close" onClick={() => dismiss(entry.id)} aria-label="Dismiss notification">
        <X size={14} aria-hidden="true" />
      </button>}
    </div>
  );
}

/** Mount once inside the shell (App does). Renders nothing when the queue is empty. */
export function ToastViewport() {
  const list = useToasts();
  const [expanded, setExpanded] = useState(false);
  const regionRef = useRef<HTMLElement | null>(null);
  const newest = list[0]?.id;
  const newestRevision = list[0]?.revision;
  useEffect(() => { if (list.length <= VISIBLE) setExpanded(false); }, [list.length]);
  // A new toast re-enters the top layer so it sits above a menu opened since.
  useEffect(() => {
    const region = regionRef.current;
    if (!region || !supportsTopLayer || !region.hasAttribute("popover")) return;
    try {
      if (region.matches(":popover-open")) region.hidePopover();
      region.showPopover();
    } catch { /* detached */ }
  }, [newest, newestRevision]);
  if (!list.length) return null;
  const pinned = list.filter((entry) => entry.pinned);
  const rest = pinned.length ? list.filter((entry) => !entry.pinned) : list;
  const shown = expanded ? [...pinned, ...rest] : [...pinned, ...rest.slice(0, Math.max(0, VISIBLE - pinned.length))];
  const hidden = list.length - shown.length;
  return (
    <section
      ref={regionRef}
      className="app-toast-region ui-toast-region"
      aria-label="Notifications"
      popover={supportsTopLayer ? "manual" : undefined}
      data-overlay-exempt=""
    >
      {shown.map((entry) => <ToastItem key={entry.id} entry={entry} />)}
      {hidden > 0 && <button type="button" className="ui-toast-more" onClick={() => setExpanded(true)}>+{hidden} more</button>}
    </section>
  );
}
