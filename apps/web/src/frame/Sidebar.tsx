import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useMemo } from "react";
import { MythraMark } from "../brand/MythraMark.tsx";
import { userProjects } from "../data/chats.ts";
import { unseenWords, useInbox } from "../data/frame.ts";
import { useProjects } from "../data/hooks.ts";
import type { ThreadRows } from "../inbox/model.ts";
import { ResumeRow } from "../onboarding/ResumeRow.tsx";
import { openPalette } from "../palette/store.ts";
import { useSettingsNav } from "../routes/nav.ts";
import { NeedsCount } from "../ui/Badge.tsx";
import { IconButton, Kbd } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import type { TriggerProps } from "../ui/Menu.tsx";
import { UsageFooter } from "../usage/UsageFooter.tsx";
import { useAddProject } from "./AddProject.tsx";
import { ChatList } from "./ChatList.tsx";
import { EditHeader, RemoveBar } from "./cleanup/EditBar.tsx";
import { CleanupProvider, useCleanup } from "./cleanup/selection.tsx";
import { useCover } from "./cover.ts";
import { NewThreadMenu } from "./NewThreadMenu.tsx";
import { ProjectList } from "./ProjectList.tsx";
import { ProjectsGlide } from "./projectsGlide.tsx";
import { ResizeHandle } from "./ResizeHandle.tsx";
import styles from "./Sidebar.module.css";
import { SidebarInbox } from "./SidebarInbox.tsx";
import { useFrame, useSidebarPref } from "./state.tsx";
import { NOWHERE } from "./threads.ts";

/** The sidebar isn't the inbox, or not now. */
const NO_ROWS: ThreadRows = { waiting: [], working: [], threads: NOWHERE };

/**
 * The sidebar (layout.md, rule 13: Astra's order): brand · New thread, Inbox, Add project ·
 * project › thread, then Chats (threads with no project, decisions/0010) · Usage and Settings at
 * the foot. No machine grouping (decision 0008). The Inbox count is the only accent here. Edit
 * (bulk cleanup) swaps the nav for Select all and the foot for Remove N until it's done or Esc.
 */
export function Sidebar() {
  return (
    <CleanupProvider>
      <SidebarBody />
    </CleanupProvider>
  );
}

function SidebarBody() {
  const frame = useFrame();
  const cleanup = useCleanup();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { chat } = useSearch({ strict: false }) as { chat?: boolean };
  const cover = useCover();
  const { unseen, rows, status: desk } = useInbox();
  const [asInbox] = useSidebarPref("sidebarInbox");
  // Edit picks from the whole list, so there every thread is in its place.
  const up = asInbox && !cleanup.editing ? rows : NO_ROWS;
  const { projects, status } = useProjects();
  const addProject = useAddProject();
  const settingsNav = useSettingsNav();
  const state = frame.layout.sidebar;
  const here = (path: string) => !cover && pathname === path;
  const own = useMemo(() => userProjects(projects).map((p) => p.id as string), [projects]);
  const live = status?.phase === "live";
  const noProjects = live && own.length === 0;

  return (
    <aside
      ref={frame.sidebarEl}
      className={styles.sidebar}
      data-state={state}
      aria-label="Sidebar"
      inert={state === "closed"}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !cleanup.editing || e.defaultPrevented) return;
        e.preventDefault();
        cleanup.stop();
      }}
    >
      <div className={styles.brand} data-window-drag>
        <MythraMark size={18} />
        <span>Mythra Code</span>
        <IconButton
          icon="search"
          label="Search and commands"
          kbd="Ctrl+K"
          size="sm"
          className={styles.find}
          onClick={openPalette}
        />
      </div>
      {cleanup.editing ? (
        <EditHeader />
      ) : (
        <nav className={styles.nav} aria-label="Main">
          <NewThreadMenu
            trigger={(p) => (
              <NavRow
                icon="compose"
                label="New thread"
                kbd="Ctrl+N"
                current={here("/new") && (!noProjects || chat === true)}
                {...p}
              />
            )}
          />
          <NavRow
            icon="inbox"
            label="Inbox"
            current={here("/inbox")}
            onClick={() => void navigate({ to: "/inbox" })}
            end={<NeedsCount n={unseen} label={unseenWords(unseen)} />}
          />
          <NavRow
            icon="folder-plus"
            label="Add project"
            current={cover === "add"}
            onClick={addProject.open}
          />
        </nav>
      )}
      <ProjectsGlide className={styles.list} ids={live ? own : null}>
        {/* Around the lists also while it's empty: they'd start over, unfolded, inside a new parent. */}
        <SidebarInbox rows={up} ready={up === rows && desk?.phase === "live"}>
          <ProjectList elsewhere={up.threads} />
          <ChatList elsewhere={up.threads} />
        </SidebarInbox>
      </ProjectsGlide>
      {cleanup.editing ? (
        <RemoveBar />
      ) : (
        <div className={styles.foot}>
          <ResumeRow />
          <UsageFooter>
            {(figure) => (
              <NavRow
                icon="gauge"
                label="Usage"
                current={here("/usage")}
                onClick={() => void navigate({ to: "/usage" })}
                end={figure}
              />
            )}
          </UsageFooter>
          <NavRow
            icon="gear"
            label="Settings"
            kbd="Ctrl+,"
            current={cover === "settings"}
            onClick={() => settingsNav.open()}
          />
        </div>
      )}
      <ResizeHandle
        which="sidebarW"
        label="Resize the sidebar"
        target={() => frame.sidebarEl.current}
        min="sidebar-min"
        max="sidebar-max"
      />
      {addProject.dialog}
    </aside>
  );
}

function NavRow({
  icon,
  label,
  kbd,
  current,
  end,
  onClick,
  ...menu
}: {
  icon: Parameters<typeof Icon>[0]["name"];
  label: string;
  kbd?: string;
  current?: boolean;
  end?: ReactNode;
  onClick: () => void;
} & Partial<TriggerProps>) {
  return (
    <button
      {...menu}
      type="button"
      className={styles.navRow}
      aria-current={current ? "page" : undefined}
      onClick={onClick}
    >
      <Icon name={icon} size={16} />
      <span className={styles.navLabel}>{label}</span>
      {end && <span className={styles.end}>{end}</span>}
      {kbd && !end && <Kbd keys={kbd} className={styles.hoverKbd} />}
    </button>
  );
}
