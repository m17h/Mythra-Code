import { useNavigate, useRouter } from "@tanstack/react-router";
import { useCallback } from "react";
import type { SettingsSection } from "./settings-sections.ts";

/** Whether the open Settings layer added its own history entry (so closing can step back over it). */
let pushedSettings = false;

/** The layer calls this whenever it is closed, however that happened (Back, a link, a reload). */
export function settingsClosed() {
  pushedSettings = false;
}

/**
 * Settings is a layer over whatever is on screen, named in the URL (`?settings=appearance`), so the
 * view under it stays mounted and its place is kept. Opening pushes one history entry, changing
 * section replaces it, and closing steps back over it, so Back neither reopens what you just closed
 * nor lands on the same screen twice. Opened from a reload or a link, closing just drops the search.
 */
export function useSettingsNav() {
  const navigate = useNavigate();
  const router = useRouter();
  const set = useCallback(
    (section: SettingsSection | undefined, replace: boolean) =>
      void navigate({
        to: ".",
        replace,
        search: (({ settings: _old, ...rest }: Record<string, unknown>) =>
          section ? { ...rest, settings: section } : rest) as never,
      }),
    [navigate],
  );
  const open = useCallback(
    (section: SettingsSection = "general") => {
      const already = (router.state.location.search as { settings?: string }).settings;
      if (!already) pushedSettings = true;
      set(section, Boolean(already));
    },
    [router, set],
  );
  const go = useCallback((section: SettingsSection) => set(section, true), [set]);
  const close = useCallback(() => {
    if (pushedSettings) {
      pushedSettings = false;
      router.history.back();
    } else set(undefined, true);
  }, [router, set]);
  return { open, go, close };
}

/** Where a thread lives in the URL. */
export function threadPath(projectId: string, threadId: string) {
  return { to: "/projects/$projectId/threads/$threadId", params: { projectId, threadId } } as const;
}

/** A sub-agent's thread, over the thread that started it, where Back goes. */
export function agentPath(projectId: string, threadId: string, agentId: string) {
  return {
    to: "/projects/$projectId/threads/$threadId/agents/$agentId",
    params: { projectId, threadId, agentId },
  } as const;
}
