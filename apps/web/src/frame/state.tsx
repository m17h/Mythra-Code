import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { readNumber } from "../theme/tokens.ts";
import { useCover } from "./cover.ts";
import { flip } from "./flip.ts";
import { type FrameLayout, frameLayout, peekHolds, toggleSidebar } from "./layout.ts";
import { createPrefsStore, type DrawerPref, type FramePrefs, withDrawer } from "./prefs.ts";

/**
 * The frame's state: what the user asked for (remembered, prefs.ts), the live widths, and the
 * layout the 520 px rule derives from them (layout.ts). Every open and close goes through FLIP, so
 * what a panel uncovers moves in the same frames as the panel (motion.md).
 */
function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
const prefsStore = createPrefsStore(storage());

/** One of the sidebar's remembered switches, for Settings too. */
export function useSidebarPref(
  key: "sidebarInbox" | "sidebarWorking",
): [on: boolean, set: (on: boolean) => void] {
  const on = useSyncExternalStore(prefsStore.subscribe, () => prefsStore.get()[key]);
  const set = useCallback(
    (next: boolean) => prefsStore.set((p) => (p[key] === next ? p : { ...p, [key]: next })),
    [key],
  );
  return [on, set];
}

const CLOSED_DRAWER: DrawerPref = { open: false, tab: "run" };

export type SizeKey = "sidebarW" | "agentsW" | "drawerH";

export interface Frame {
  root: RefObject<HTMLDivElement | null>;
  sidebarEl: RefObject<HTMLElement | null>;
  agentsEl: RefObject<HTMLElement | null>;
  prefs: FramePrefs;
  layout: FrameLayout;
  toggleSidebar(): void;
  closePeek(): void;
  toggleAgents(): void;
  /**
   * Shows or hides a thread's drawer; `open` forces a side, and `tab` picks the tab it shows
   * ("run", "term:<id>", or "terminal" for whichever terminal the drawer resolves).
   */
  toggleDrawer(threadId: string, open?: boolean, tab?: string): void;
  drawer(threadId: string): DrawerPref;
  /** Commits a resized width or height (null: back to the token's default). */
  setSize(key: SizeKey, px: number | null): void;
}

const FrameContext = createContext<Frame | null>(null);

export function useFrame(): Frame {
  const frame = useContext(FrameContext);
  if (!frame) throw new Error("Missing frame");
  return frame;
}

export function FrameProvider({ children }: { children: ReactNode }) {
  const prefs = useSyncExternalStore(prefsStore.subscribe, prefsStore.get);
  const root = useRef<HTMLDivElement>(null);
  const sidebarEl = useRef<HTMLElement>(null);
  const agentsEl = useRef<HTMLElement>(null);
  const covered = useCover() !== undefined;
  const [peek, setPeek] = useState(false);
  const [sizes, setSizes] = useState({
    width: 0,
    sidebarW: 256,
    agentsW: 280,
    convMin: 520,
    layerMin: 560,
  });

  // Live widths: the window (the frame root), and the panels as their tokens resolve them (the
  // Agents panel's default is a clamp on the window's width). Measured after layout, before paint.
  useLayoutEffect(() => {
    const els = [root.current, sidebarEl.current, agentsEl.current];
    const measure = () =>
      setSizes((s) => {
        const next = {
          width: root.current?.clientWidth ?? s.width,
          sidebarW: sidebarEl.current?.offsetWidth || s.sidebarW,
          agentsW: agentsEl.current?.offsetWidth || s.agentsW,
          convMin: readNumber("conv-min") || s.convMin,
          layerMin: readNumber("layer-min") || s.layerMin,
        };
        return Object.entries(next).every(([k, v]) => s[k as keyof typeof s] === v) ? s : next;
      });
    measure();
    const ro = new ResizeObserver(measure);
    for (const el of els) if (el) ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout = useMemo(
    () =>
      frameLayout({
        ...sizes,
        layerMin: covered ? sizes.layerMin : 0,
        sidebarOpen: prefs.sidebarOpen,
        agentsOpen: prefs.agentsOpen,
        peek,
      }),
    [sizes, covered, prefs.sidebarOpen, prefs.agentsOpen, peek],
  );

  if (peek && !peekHolds(layout, peek)) setPeek(false);

  // A move is one layout change, made synchronously inside the FLIP.
  const move = useCallback((change: () => void) => {
    const el = root.current;
    if (!el) return change();
    flip(el, () => flushSync(change));
  }, []);

  // The same function for good: going somewhere closes the peek (Frame.tsx), opening it must not.
  const closePeek = useCallback(() => setPeek(false), []);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const frame = useMemo<Frame>(
    () => ({
      root,
      sidebarEl,
      agentsEl,
      prefs,
      layout,
      toggleSidebar: () => {
        const focused = sidebarEl.current?.contains(document.activeElement);
        move(() => {
          const next = toggleSidebar(layoutRef.current, {
            sidebarOpen: prefsStore.get().sidebarOpen,
            peek,
          });
          setPeek(next.peek);
          prefsStore.set((p) =>
            p.sidebarOpen === next.sidebarOpen ? p : { ...p, sidebarOpen: next.sidebarOpen },
          );
        });
        // Closed, it can't hold the focus: its toggle takes it (a layer's own, with one open).
        if (focused)
          [...document.querySelectorAll<HTMLElement>("[data-sidebar-toggle]")]
            .find((el) => !el.closest("[inert]"))
            ?.focus({ preventScroll: true });
      },
      closePeek,
      toggleAgents: () => move(() => prefsStore.set((p) => ({ ...p, agentsOpen: !p.agentsOpen }))),
      drawer: (threadId) => prefs.drawers[threadId] ?? CLOSED_DRAWER,
      toggleDrawer: (threadId, open, tab) => {
        const change = () =>
          prefsStore.set((p) => {
            const was = p.drawers[threadId] ?? CLOSED_DRAWER;
            const want = open ?? !was.open;
            const next = tab ?? was.tab;
            return want === was.open && next === was.tab
              ? p
              : withDrawer(p, threadId, { open: want, tab: next });
          });
        // Changing tabs in an open drawer moves nothing, so it needs no FLIP.
        const was = prefsStore.get().drawers[threadId] ?? CLOSED_DRAWER;
        if ((open ?? !was.open) === was.open) change();
        else move(change);
      },
      setSize: (key, px) => prefsStore.set((p) => (p[key] === px ? p : { ...p, [key]: px })),
    }),
    [prefs, layout, peek, move, closePeek],
  );

  // The peeked sidebar closes on an outside click (Esc is handled with the other keys).
  useEffect(() => {
    if (layout.sidebar !== "peek") return;
    const outside = (e: PointerEvent) => {
      const t = e.target as Element;
      // The toolbar's toggle closes it itself; closing here too would reopen it on click.
      if (sidebarEl.current?.contains(t) || t.closest?.("[data-sidebar-toggle]")) return;
      setPeek(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [layout.sidebar]);

  return <FrameContext value={frame}>{children}</FrameContext>;
}
