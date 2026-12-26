// What the palette searches (keyboard.md › Ctrl+K): threads in every project, agents at work,
// actions, projects and the Settings sections. With nothing typed it offers the recent threads,
// the usual actions and the projects, as the design's palette does.
import type { EntityOf } from "@mythra/client";
import { attemptTitle } from "@mythra/protocol";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useMemo } from "react";
import { useAllAtWork } from "../agents/data.ts";
import { AGENT_GLYPH, agentState } from "../agents/model.ts";
import { userProjects } from "../data/chats.ts";
import { useDeskByThread } from "../data/frame.ts";
import { useProjects } from "../data/hooks.ts";
import { useMinute } from "../frame/clock.ts";
import { age, initials, sidebarThreads, threadGlyph } from "../frame/threads.ts";
import { useProjectNav } from "../project/nav.ts";
import { receiptPath } from "../receipt/path.ts";
import { threadPath, useSettingsNav } from "../routes/nav.ts";
import {
  SECTION_META,
  SETTINGS_SECTIONS,
  type SettingsSection,
} from "../routes/settings-sections.ts";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { useActionItems } from "./actions.tsx";
import styles from "./Palette.module.css";
import { useAllThreads } from "./threads.ts";
import type { PaletteItem } from "./types.ts";

type Thread = EntityOf<"thread">;

/** How many recent threads show with nothing typed, and how many projects. */
const RECENT = 5;
const PROJECTS = 6;

/** Words that find a section without being its name (no provider names: capabilities only). */
const SECTION_WORDS: Record<SettingsSection, readonly string[]> = {
  general: ["close window", "thread titles", "tray"],
  appearance: ["theme", "accent", "font", "density", "dark", "light", "motion", "text size"],
  providers: ["models", "accounts", "sign in"],
  github: ["account", "sign in", "repository"],
  subagents: ["agents", "guidance", "delegation"],
  relay: ["skills", "instructions", "sync"],
  keyboard: ["shortcuts", "keys"],
  privacy: ["anonymous usage counts", "telemetry", "tracking", "data"],
  updates: ["check for updates", "new version", "upgrade", "agent programs"],
};

export function usePaletteItems(active: boolean) {
  const navigate = useNavigate();
  const projectNav = useProjectNav();
  const settings = useSettingsNav();
  const { projects } = useProjects();
  const desk = useDeskByThread();
  const agents = useAllAtWork();
  const now = useMinute();
  const { threadId: here } = useParams({ strict: false }) as { threadId?: string };
  const listed = useAllThreads(active);
  const actions = useActionItems();

  const found = useMemo(() => {
    const items: PaletteItem[] = [];
    const byId = new Map<string, Thread>(listed.threads.map((t) => [String(t.id), t]));
    const projectName = (id: unknown) => projects.get(id as never)?.name;

    let recent = 0;
    for (const t of sidebarThreads(listed.threads)) {
      const projectId = String(t.projectId);
      const id = String(t.id);
      const suggested = id !== here && recent < RECENT;
      if (suggested) recent++;
      items.push({
        id: `thread:${id}`,
        group: "Threads",
        label: attemptTitle(t),
        sub: projectName(t.projectId),
        suggested,
        icon: <StateGlyph kind={threadGlyph(t, desk.get(id))} />,
        meta: age(t.updatedAt, now),
        primary: { label: "open", run: () => void navigate(threadPath(projectId, id)) },
        second: t.latestReceiptId
          ? { label: "open its Receipt", run: () => void navigate(receiptPath(projectId, id)) }
          : undefined,
      });
    }

    // Agents at work in every thread, found by typing (the Agents panel lists the open thread's).
    for (const { child: c, parent: known } of agents) {
      const threadId = c.parentThreadId;
      const parent = known ?? byId.get(threadId);
      const projectId = String(parent?.projectId ?? byId.get(c.childThreadId)?.projectId ?? "");
      const state = agentState(c);
      const away = projectId ? undefined : "Its thread hasn't loaded yet";
      items.push({
        id: `agent:${c.id}`,
        group: "Agents",
        label: c.title,
        sub: `for ${parent?.title ?? "a thread"}`,
        icon: <StateGlyph kind={AGENT_GLYPH[state]} label="" />,
        meta: state,
        primary: {
          label: "open",
          disabled: away,
          run: () =>
            void navigate({
              to: "/projects/$projectId/threads/$threadId/agents/$agentId",
              params: { projectId, threadId, agentId: c.childThreadId },
            }),
        },
        second: {
          label: "open its thread",
          disabled: away,
          run: () => void navigate(threadPath(projectId, threadId)),
        },
      });
    }

    // Projects as the sidebar lists them (not the engine's chats project). Enter starts a new
    // thread there (switch project).
    userProjects(projects).forEach((p, i) => {
      const id = String(p.id);
      items.push({
        id: `project:${id}`,
        group: "Projects",
        label: p.name,
        sub: p.path,
        keywords: ["switch project", "project"],
        suggested: i < PROJECTS,
        icon: (
          <span className={styles.tile} aria-hidden="true">
            {initials(p.name)}
          </span>
        ),
        primary: {
          label: "start a thread here",
          run: () => void navigate({ to: "/new", search: { project: id } }),
        },
        second: { label: "open its settings", run: () => projectNav.openSettings(id) },
      });
    });

    for (const section of SETTINGS_SECTIONS) {
      const meta = SECTION_META[section];
      items.push({
        id: `settings:${section}`,
        group: "Settings",
        label: meta.label,
        keywords: ["settings", ...SECTION_WORDS[section]],
        icon: <Icon name={meta.icon} size={16} />,
        primary: { label: "open", run: () => settings.open(section) },
      });
    }
    return items;
  }, [listed.threads, agents, projects, desk, now, here, navigate, projectNav, settings]);

  // Actions sit between the agents and the projects (types.ts › GROUPS); rank.ts orders groups.
  const items = useMemo(() => [...found, ...actions], [found, actions]);
  return { items, loading: listed.loading, error: listed.error };
}
