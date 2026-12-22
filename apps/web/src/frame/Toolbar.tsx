import { type EntityOf, selectThread } from "@mythra/client";
import { useLocation, useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { goBack } from "../agents/back.ts";
import { useAgentsAtWork } from "../agents/data.ts";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { userProjects } from "../data/chats.ts";
import { useDeskByThread, useInbox } from "../data/frame.ts";
import { useProjects, useSelector, useThreadUnavailable } from "../data/hooks.ts";
import { threadPath } from "../routes/nav.ts";
import { TitleButton } from "../thread-about/TitleButton.tsx";
import { CountPill } from "../ui/Badge.tsx";
import { IconButton } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { NewThreadMenu } from "./NewThreadMenu.tsx";
import { useFrame } from "./state.tsx";
import { ThreadControls } from "./ThreadControls.tsx";
import styles from "./Toolbar.module.css";
import { threadGlyph } from "./threads.ts";

/**
 * The toolbar (layout.md): spans the conversation and the Agents panel, so showing the panel moves
 * no button. Sidebar toggle · crumb · the view's own controls · | · Agents. Nothing sits between it
 * and the conversation (rule 18). Its left group FLIPs with the sidebar.
 */
export function Toolbar() {
  const frame = useFrame();
  const navigate = useNavigate();
  const { needs } = useInbox();
  const params = useParams({ strict: false }) as {
    projectId?: string;
    threadId?: string;
    agentId?: string;
  };
  const agents = useAgentsAtWork(params.threadId);
  const open = frame.layout.sidebar !== "closed";
  const sidebarLabel = open ? "Hide sidebar" : "Show sidebar";

  return (
    <header className={styles.toolbar} data-sidebar={frame.layout.sidebar} data-window-drag>
      <div className={styles.left} data-flip="toolbar-left">
        <IconButton
          icon="sidebar"
          label={sidebarLabel}
          kbd="Ctrl+B"
          data-sidebar-toggle=""
          onClick={frame.toggleSidebar}
        />
        {!open && (
          <>
            <NewThreadMenu
              trigger={(p) => (
                <IconButton
                  className={styles.arrive}
                  icon="compose"
                  label="New thread"
                  kbd="Ctrl+N"
                  {...p}
                />
              )}
            />
            <IconButton
              className={styles.arrive}
              icon="inbox"
              label={needs.length ? `Inbox, ${needs.length} need you` : "Inbox"}
              tip="Inbox"
              kbd="Ctrl+1"
              onClick={() => void navigate({ to: "/inbox" })}
            >
              {needs.length > 0 && (
                <span key={needs.length} className={styles.badge}>
                  {needs.length}
                </span>
              )}
            </IconButton>
          </>
        )}
        <span className={styles.gap} />
        <Crumb params={params} />
      </div>
      <div className={styles.right}>
        {params.threadId && params.projectId && (
          <ThreadControls
            key={params.agentId ?? params.threadId}
            projectId={params.projectId}
            threadId={params.agentId ?? params.threadId}
            drawerOf={params.threadId}
            agent={params.agentId !== undefined}
          />
        )}
        <button
          type="button"
          className={styles.agents}
          aria-pressed={frame.prefs.agentsOpen}
          aria-label={agents ? `Agents: ${agents} at work` : "Agents: none at work"}
          data-tip={frame.prefs.agentsOpen ? "Hide agents" : "Show agents"}
          data-kbd="Ctrl+Shift+A"
          onClick={frame.toggleAgents}
        >
          <Icon name="agents" size={16} />
          <span>Agents</span>
          <CountPill n={agents} />
        </button>
      </div>
    </header>
  );
}

function Crumb({
  params,
}: {
  params: { projectId?: string; threadId?: string; agentId?: string };
}) {
  const { pathname } = useLocation();
  const { chat } = useSearch({ strict: false }) as { chat?: boolean };
  const { projects, status } = useProjects();
  const thread = useSelector((s) =>
    params.threadId ? selectThread(s, params.threadId) : undefined,
  );
  const agent = useSelector((s) => (params.agentId ? selectThread(s, params.agentId) : undefined));
  const missing = useThreadUnavailable(params.threadId);
  const desk = useDeskByThread();
  const router = useRouter();

  let inner: ReactNode = null;
  if (params.agentId && params.threadId && params.projectId) {
    // Rule 20: one obvious way back, always visible, named after where it goes.
    const back = thread?.title ?? "its thread";
    const needs = thread && threadGlyph(thread, desk.get(thread.id)) === "needs";
    inner = (
      <>
        <button
          type="button"
          className={styles.back}
          aria-label={`Back to ${back}`}
          data-tip={`Back to ${back}`}
          data-kbd="Esc"
          onClick={() => goBack(router.history)}
        >
          <Icon name="arrow-left" size={14} />
          {needs && <span className={styles.needsDot} role="img" aria-label="Needs you" />}
          <span className={styles.ell}>{back}</span>
        </button>
        {agent && (
          <ProviderLogo
            provider={{ id: agent.binding.provider } as Pick<EntityOf<"provider">, "id">}
          />
        )}
        <span className={styles.here} data-tip-overflow="">
          {agent?.title ?? "Sub-agent"}
        </span>
      </>
    );
  } else if (params.threadId) {
    const project = params.projectId ? projects.get(params.projectId as never) : undefined;
    inner = (
      <>
        {project && (
          <>
            <span className={styles.up}>{project.name}</span>
            {!missing && <span className={styles.slash}>/</span>}
          </>
        )}
        {/* The title opens About this thread (screens.md › Running thread › Toolbar). */}
        {!missing && <TitleButton threadId={params.threadId} />}
      </>
    );
  } else if (params.projectId) {
    const project = projects.get(params.projectId as never);
    inner = (
      <>
        {project && (
          <>
            <span className={styles.up}>{project.name}</span>
            <span className={styles.slash}>/</span>
          </>
        )}
        <span className={styles.here}>Plan</span>
      </>
    );
  } else {
    const noProjects = status?.phase === "live" && userProjects(projects).length === 0;
    const title =
      pathname === "/inbox"
        ? "Inbox"
        : pathname === "/usage"
          ? "Usage"
          : pathname === "/new"
            ? chat
              ? "New chat"
              : noProjects
                ? "Welcome"
                : "New thread"
            : "";
    inner = <span className={styles.here}>{title}</span>;
  }
  return (
    <nav className={styles.crumb} aria-label="You are here">
      {inner}
    </nav>
  );
}
