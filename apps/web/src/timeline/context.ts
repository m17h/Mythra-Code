// What every timeline row may need from the thread around it, and the per-view memory of which work
// logs and outputs are open. Rows unmount as they scroll out (virtualization), so that memory lives
// here and not in the rows (screens.md: "each view remembers its own open logs").
import type { TextLink } from "@mythra/protocol";
import { createContext, useContext, useSyncExternalStore } from "react";
import type { AskLink } from "./visuals/PageLinks.tsx";

export interface TimelineEnv {
  threadId: string;
  /** Where relative file links resolve (host.openInEditor). */
  checkoutId: string | null;
  /** Opens an http(s) URL in the user's browser (host.openUrl). */
  openUrl(url: string): void;
  /** Opens a detected link: a URL, or a file in the editor (host.openInEditor). */
  openLink(link: TextLink): void;
  openThread?: ((threadId: string) => void) | undefined;
  /** Opens the Agents panel on the sub-agents a turn started. */
  showAgents?: ((turnId: string) => void) | undefined;
  /** Sends a message to this thread's agent (turn.send); absent without the scope. */
  sendMessage?: ((text: string) => void) | undefined;
  /** Asks the user to open a link in an agent's page (visuals/PageLinks.tsx). */
  askLink?: AskLink | undefined;
  disclosure: Disclosure;
  viewer: Viewer;
  /** Set when the rows are drawn once, for a page without scripts (share/). */
  stills?: Stills | undefined;
}

/** What rows otherwise load or run while they're on screen, read beforehand. */
export interface Stills {
  /** Visuals and images, by their key in the gallery (visuals/gallery.ts). */
  pictures: ReadonlyMap<string, Still>;
  /** The end of each command's output, by output id. */
  outputs: ReadonlyMap<string, { tail: string; truncated: boolean }>;
}

/** A visual as it looked: a picture (`src`), or a page with its scripts taken out (`doc`). */
export type Still =
  | { src: string; width?: number | undefined; height?: number | undefined; mode: "light" | "dark" }
  | { doc: string; height: number; filled: boolean; mode: "light" | "dark" }
  | { error: string };

/** The still for a key; undefined on screen, where the visual itself is drawn. */
export function stillOf(env: TimelineEnv, key: string): Still | undefined {
  return env.stills && (env.stills.pictures.get(key) ?? { error: "It wasn't saved." });
}

export type ViewerTab = "preview" | "source";
export interface ViewerTarget {
  key: string;
  tab: ViewerTab;
}

/** Which visual is open full size, if any: one per timeline view. */
export class Viewer {
  current: ViewerTarget | null = null;
  private readonly listeners = new Set<() => void>();
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  open = (key: string, tab: ViewerTab = "preview") => this.set({ key, tab });
  close = () => this.set(null);
  private set(next: ViewerTarget | null) {
    this.current = next;
    for (const l of this.listeners) l();
  }
}

/** Open/closed flags by key, one store per timeline view. */
export class Disclosure {
  private readonly open = new Set<string>();
  private readonly listeners = new Set<() => void>();
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  isOpen = (key: string) => this.open.has(key);
  toggle = (key: string) => {
    if (!this.open.delete(key)) this.open.add(key);
    for (const l of this.listeners) l();
  };
}

export const TimelineContext = createContext<TimelineEnv | null>(null);

export function useTimelineEnv(): TimelineEnv {
  const env = useContext(TimelineContext);
  if (!env) throw new Error("Timeline rows need a TimelineContext");
  return env;
}

/** The visual open full size, or null. */
export function useViewer(): ViewerTarget | null {
  const { viewer } = useTimelineEnv();
  return useSyncExternalStore(viewer.subscribe, () => viewer.current);
}

/** Whether this visual is the one open full size (its inline frame then shows empty). */
export function useViewerOpen(key: string): boolean {
  const { viewer } = useTimelineEnv();
  return useSyncExternalStore(viewer.subscribe, () => viewer.current?.key === key);
}

/** Whether `key` is open in this view, and its toggle. */
export function useOpen(key: string): [boolean, () => void] {
  const { disclosure } = useTimelineEnv();
  const open = useSyncExternalStore(disclosure.subscribe, () => disclosure.isOpen(key));
  return [open, () => disclosure.toggle(key)];
}
