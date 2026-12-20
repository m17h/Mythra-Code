import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useCallback } from "react";

/**
 * Where a project's layers live in the URL, beside Settings' `?settings=`:
 *
 *   ?projectSettings=<projectId>&section=<section>   the project's settings (M3.17, M3.18)
 *   ?setup=new&step=folder                           Add project
 *   ?setup=<projectId>&step=<step>                   setting up a project, or doing it again
 *
 * Each is a layer over whatever is on screen, so the view under it stays mounted. Opening pushes
 * one history entry and closing steps back over it, as Settings does (routes/nav.ts).
 */
export const PROJECT_SECTIONS = ["instructions", "agents", "checks", "skills", "general"] as const;
export type ProjectSection = (typeof PROJECT_SECTIONS)[number];

export const SETUP_STEPS = ["folder", "instructions", "agents", "checks", "skills"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export interface ProjectSearch {
  projectSettings?: string;
  section?: ProjectSection;
  setup?: string;
  step?: SetupStep;
}

const one = <T extends string>(list: readonly T[], v: unknown): T | undefined =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined;

/** The router's root `validateSearch` keeps these keys (and drops anything malformed). */
export function parseProjectSearch(search: Record<string, unknown>): ProjectSearch {
  const out: ProjectSearch = {};
  if (typeof search.projectSettings === "string" && search.projectSettings) {
    out.projectSettings = search.projectSettings;
    const section = one(PROJECT_SECTIONS, search.section);
    if (section) out.section = section;
  }
  if (typeof search.setup === "string" && search.setup) {
    out.setup = search.setup;
    const step = one(SETUP_STEPS, search.step);
    if (step) out.step = step;
  }
  return out;
}

const KEYS = ["projectSettings", "section", "setup", "step"] as const;

/** Whether a project layer covers the main area (the view under it is inert). */
export function useProjectLayerOpen(): boolean {
  const s = useSearch({ strict: false }) as ProjectSearch;
  return Boolean(s.projectSettings || s.setup);
}

let pushed = false;

const layerOpen = (search: unknown) => {
  const s = search as ProjectSearch;
  return Boolean(s.projectSettings || s.setup);
};

export function useProjectNav() {
  const navigate = useNavigate();
  const router = useRouter();
  const set = useCallback(
    (next: ProjectSearch, replace: boolean) =>
      void navigate({
        to: ".",
        replace,
        search: ((old: Record<string, unknown>) => {
          const rest: Record<string, unknown> = { ...old };
          for (const k of KEYS) delete rest[k];
          delete rest.settings;
          return { ...rest, ...next };
        }) as never,
      }),
    [navigate],
  );
  const openSettings = useCallback(
    (projectId: string, section: ProjectSection = "instructions") => {
      const already = layerOpen(router.state.location.search);
      if (!already) pushed = true;
      set({ projectSettings: projectId, section }, already);
    },
    [router, set],
  );
  const openSetup = useCallback(
    (projectId: string | "new", step?: SetupStep) => {
      const already = layerOpen(router.state.location.search);
      if (!already) pushed = true;
      set(
        { setup: projectId, step: step ?? (projectId === "new" ? "folder" : "instructions") },
        already,
      );
    },
    [router, set],
  );
  /** Moves within the open layer without a new history entry. */
  const replace = useCallback((next: ProjectSearch) => set(next, true), [set]);
  const close = useCallback(() => {
    if (pushed) {
      pushed = false;
      router.history.back();
    } else set({}, true);
  }, [router, set]);
  return { openSettings, openSetup, replace, close };
}

/** The layer calls this when it closes however that happened, so a later close doesn't step back. */
export function projectLayerClosed() {
  pushed = false;
}
