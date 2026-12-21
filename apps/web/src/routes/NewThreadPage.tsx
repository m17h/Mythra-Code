import type { EntityOf } from "@mythra/client";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useMemo } from "react";
import { AnimatedMythraLogo } from "../brand/AnimatedMythraLogo.tsx";
import { CHAT_NOTE, userProjects } from "../data/chats.ts";
import { useProjects } from "../data/hooks.ts";
import { useAddProject } from "../frame/AddProject.tsx";
import { bumpThreads } from "../frame/clock.ts";
import { initials } from "../frame/threads.ts";
import { NewThread } from "../NewThread.tsx";
import { useCapability } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Segmented } from "../ui/Field.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import styles from "./NewThreadPage.module.css";
import { threadPath } from "./nav.ts";

type Project = EntityOf<"project">;
const LAST_PROJECT = "mythra.newThread.project.v1";
/** What LAST_PROJECT holds when the last new thread was a chat. */
const CHAT = "chat";

function remembered(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT);
  } catch {
    return null;
  }
}

function remember(choice: string): void {
  try {
    localStorage.setItem(LAST_PROJECT, choice);
  } catch {
    // Storage blocked: the first project stays the default.
  }
}

/**
 * New thread (screens.md › New thread): centred in the main area, nothing else on screen. The
 * animated mark, "What should we build?", the composer, and the context row: Project or Chat, then
 * the project. A chat has no project: it works in a private folder the engine makes (decisions/0010).
 * With no projects: the welcome, Add project and Start a chat.
 */
export function NewThreadPage() {
  const { project: wanted, chat: chatAsked } = useSearch({ from: "/new" });
  const { projects, status } = useProjects();
  const navigate = useNavigate();
  const addProject = useAddProject();
  const chatsOn = useCapability("chats");
  const list = useMemo(() => userProjects(projects), [projects]);
  const pick = (id: string | null | undefined) => list.find((p) => p.id === id);
  const last = remembered();
  const chat = chatsOn && (chatAsked === true || (!wanted && last === CHAT));
  const project = pick(wanted) ?? pick(last) ?? list[0];
  const loading = status?.phase !== "live" && !list.length;
  const welcome = !chat && status?.phase === "live" && !list.length;

  const choose = (p: Project) => {
    remember(p.id);
    void navigate({ to: "/new", search: { project: p.id }, replace: true });
  };
  const toChat = (on: boolean) => {
    if (on) remember(CHAT);
    else if (project) remember(project.id);
    void navigate({
      to: "/new",
      search: on ? { chat: true } : project ? { project: project.id } : {},
      replace: true,
    });
  };
  const opened = (threadId: string, projectId: string) => {
    bumpThreads();
    void navigate(threadPath(projectId, threadId));
  };

  return (
    <div className={styles.scroll}>
      <div className={styles.center} data-flip="new-thread" data-flip-x="center">
        <AnimatedMythraLogo className={styles.mark} />
        {welcome ? (
          <>
            <h1 className={styles.title}>Welcome to Mythra Code</h1>
            <p className={styles.lead}>
              Add a project folder, and every thread, agent and check in it shows up here.
            </p>
            <div className={styles.actions}>
              <Button variant="key" size="lg" icon="folder-plus" onClick={addProject.open}>
                Add project
              </Button>
              {chatsOn && (
                <Button size="lg" icon="chat" onClick={() => toChat(true)}>
                  Start a chat
                </Button>
              )}
            </div>
          </>
        ) : (
          <>
            <h1 className={styles.title}>
              {chat ? "What should we talk about?" : "What should we build?"}
            </h1>
            <div className={styles.composer}>
              {!chat && loading && <div className={styles.skeleton} aria-busy="true" />}
              {!chat && status?.reason && !list.length && (
                <p className={styles.error}>{status.reason}</p>
              )}
              {chat ? (
                <NewThread key="chat" project={null} open={opened} />
              ) : (
                project && <NewThread key={project.id} project={project} open={opened} />
              )}
            </div>
            {(chat || project) && (
              <div className={styles.context}>
                {chatsOn && (
                  <Segmented
                    label="Start"
                    options={[
                      { value: "project", label: "Project" },
                      { value: "chat", label: "Chat" },
                    ]}
                    value={chat ? "chat" : "project"}
                    onChange={(v) => toChat(v === "chat")}
                  />
                )}
                {chat ? (
                  <>
                    <span className={styles.where}>
                      <Icon name="chat" size={14} />
                      Its own private folder
                    </span>
                    <span className={styles.path} data-tip-overflow="">
                      {CHAT_NOTE}
                    </span>
                  </>
                ) : (
                  project && (
                    <ProjectContext
                      project={project}
                      list={list}
                      choose={choose}
                      add={addProject.open}
                    />
                  )
                )}
              </div>
            )}
          </>
        )}
      </div>
      {addProject.dialog}
    </div>
  );
}

/** The project chip (switch project), where the thread works, and the project's folder. */
function ProjectContext({
  project,
  list,
  choose,
  add,
}: {
  project: Project;
  list: readonly Project[];
  choose: (p: Project) => void;
  add: () => void;
}) {
  return (
    <>
      <Menu
        label="Project"
        trigger={(p) => (
          <button
            {...p}
            type="button"
            className={styles.chip}
            aria-label={`Project: ${project.name}`}
          >
            <span className={styles.tile} aria-hidden="true">
              {initials(project.name)}
            </span>
            <span>{project.name}</span>
            <Icon name="chevron-down" size={12} className={styles.chev} />
          </button>
        )}
      >
        {list.map((p) => (
          <MenuItem
            key={p.id}
            checked={p.id === project.id}
            icon={
              <span className={styles.tile} aria-hidden="true">
                {initials(p.name)}
              </span>
            }
            onSelect={() => choose(p)}
          >
            {p.name}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem icon="folder-plus" onSelect={add}>
          Add project…
        </MenuItem>
      </Menu>
      <span className={styles.where}>
        <Icon name="folder" size={14} />
        {project.kind === "git" ? "New worktree" : "The project folder"}
      </span>
      <span className={styles.path} data-tip-overflow="">
        {project.path}
      </span>
    </>
  );
}
