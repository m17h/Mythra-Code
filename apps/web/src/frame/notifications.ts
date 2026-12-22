// The page's part in notifications (product.md §2.8). The shell shows them, so they also come while the
// window is closed. The page tells it which thread is on screen, because that one needs none, and
// goes to what a clicked one is about (opening.ts).
import {
  SHELL_COMMANDS,
  SHELL_EVENTS,
  type ShellActiveThread,
  ShellNavigate,
} from "@mythra/protocol";
import { useLocation, useParams, useSearch } from "@tanstack/react-router";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useSyncExternalStore } from "react";
import { useProjectLayerOpen } from "../project/nav.ts";

/** The notification clicked last, until the page is where it leads. */
let clicked: ShellNavigate | null = null;
/** How often the shell is being asked for one right now. */
let asking = 0;
const listeners = new Set<() => void>();
const changed = () => {
  for (const l of listeners) l();
};

async function ask(answer: () => Promise<unknown>): Promise<void> {
  asking++;
  changed();
  try {
    // It's handed out once, so of two questions that cross, one gets nothing.
    clicked = ShellNavigate.safeParse(await answer()).data ?? clicked;
  } catch {
    // The window is open, just not on it.
  } finally {
    asking--;
    changed();
  }
}

/**
 * From now on the page hears about clicks. The shell keeps the last one until it's taken, also one from
 * before there was a page: that click opened this window.
 */
export function followClicks(): Promise<void> {
  const take = () => invoke(SHELL_COMMANDS.takeNavigation);
  return ask(async () => {
    await listen(SHELL_EVENTS.navigate, () => void ask(take));
    return take();
  });
}

/** What a click leads to, until the page is there; undefined while that's being asked. */
export function useClicked(): ShellNavigate | null | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => clicked ?? (asking > 0 ? undefined : null),
  );
}

export function clickFollowed(target: ShellNavigate): void {
  // Another one may have been clicked meanwhile.
  if (clicked !== target) return;
  clicked = null;
  changed();
}

/**
 * Tells the shell which thread is on screen: a sub-agent's while it lies over its parent's, and none
 * under Settings or a project's page. Draws nothing.
 */
export function OnScreen() {
  const params = useParams({ strict: false }) as { threadId?: string; agentId?: string };
  const { settings } = useSearch({ strict: false }) as { settings?: string };
  const receipt = useLocation().pathname.endsWith("/receipt");
  const covered = useProjectLayerOpen() || settings !== undefined;
  const threadId = covered ? null : (params.agentId ?? params.threadId ?? null);
  useEffect(() => {
    if (!isTauri()) return;
    const now = { threadId, receipt } as ShellActiveThread;
    // Untold, it notifies more than it has to.
    invoke(SHELL_COMMANDS.setActiveThread, now).catch(() => {});
  }, [threadId, receipt]);
  return null;
}
