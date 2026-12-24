/**
 * What the frame remembers across threads and restarts (layout.md › Resizing): the sidebar and the
 * Agents panel open or hidden (Agents starts hidden on first run), whether the sidebar is the inbox
 * (Settings › General), the three resizable sizes (globally), and each thread's drawer, open or not
 * and on which tab.
 *
 * Kept in this webview's localStorage: it's this window's furniture, not engine state. Anything
 * unreadable falls back to the defaults, so a bad value can never break the frame.
 */
export interface DrawerPref {
  open: boolean;
  tab: string;
}

export interface FramePrefs {
  sidebarOpen: boolean;
  agentsOpen: boolean;
  /** The sidebar works as the inbox (sidebarInbox.ts). */
  sidebarInbox: boolean;
  /** Its Working group is unfolded. */
  sidebarWorking: boolean;
  /** null: the token's default (`--sidebar-w`, `--agents-w`, `--drawer-h`). */
  sidebarW: number | null;
  agentsW: number | null;
  drawerH: number | null;
  /** By thread id, most recently changed last. */
  drawers: Record<string, DrawerPref>;
}

const DEFAULT_PREFS: FramePrefs = {
  sidebarOpen: true,
  agentsOpen: false,
  sidebarInbox: false,
  sidebarWorking: false,
  sidebarW: null,
  agentsW: null,
  drawerH: null,
  drawers: {},
};

export const PREFS_KEY = "mythra.frame.v1";
/** Per-thread drawer memory is capped, oldest first out, so it never grows without bound. */
export const MAX_DRAWERS = 200;

const size = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

export function parsePrefs(raw: string | null): FramePrefs {
  let data: unknown;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }
  if (!data || typeof data !== "object") return { ...DEFAULT_PREFS, drawers: {} };
  const d = data as Record<string, unknown>;
  const drawers: Record<string, DrawerPref> = {};
  if (d.drawers && typeof d.drawers === "object") {
    for (const [id, v] of Object.entries(d.drawers as Record<string, unknown>)) {
      const p = v as Partial<DrawerPref> | null;
      if (p && typeof p.open === "boolean" && typeof p.tab === "string") {
        drawers[id] = { open: p.open, tab: p.tab };
      }
    }
  }
  return {
    sidebarOpen: bool(d.sidebarOpen, DEFAULT_PREFS.sidebarOpen),
    agentsOpen: bool(d.agentsOpen, DEFAULT_PREFS.agentsOpen),
    sidebarInbox: bool(d.sidebarInbox, DEFAULT_PREFS.sidebarInbox),
    sidebarWorking: bool(d.sidebarWorking, DEFAULT_PREFS.sidebarWorking),
    sidebarW: size(d.sidebarW),
    agentsW: size(d.agentsW),
    drawerH: size(d.drawerH),
    drawers: capDrawers(drawers),
  };
}

function capDrawers(drawers: Record<string, DrawerPref>): Record<string, DrawerPref> {
  const entries = Object.entries(drawers);
  return entries.length <= MAX_DRAWERS
    ? drawers
    : Object.fromEntries(entries.slice(entries.length - MAX_DRAWERS));
}

/** Records a thread's drawer as the most recent one. */
export function withDrawer(prefs: FramePrefs, threadId: string, pref: DrawerPref): FramePrefs {
  const { [threadId]: _old, ...rest } = prefs.drawers;
  return { ...prefs, drawers: capDrawers({ ...rest, [threadId]: pref }) };
}

export interface PrefsStore {
  get(): FramePrefs;
  set(update: (p: FramePrefs) => FramePrefs): void;
  subscribe(listener: () => void): () => void;
}

/** A tiny external store over a Storage, for useSyncExternalStore. Writes are synchronous. */
export function createPrefsStore(storage: Pick<Storage, "getItem" | "setItem"> | null): PrefsStore {
  let read: string | null = null;
  try {
    read = storage?.getItem(PREFS_KEY) ?? null;
  } catch {
    read = null;
  }
  let prefs = parsePrefs(read);
  const listeners = new Set<() => void>();
  return {
    get: () => prefs,
    set(update) {
      const next = update(prefs);
      if (next === prefs) return;
      prefs = next;
      try {
        storage?.setItem(PREFS_KEY, JSON.stringify(prefs));
      } catch {
        // Full or blocked storage: the frame still works for this session.
      }
      for (const l of listeners) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
