import type { EntityOf } from "@mythra/client";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { AnimatedMythraLogo } from "../brand/AnimatedMythraLogo.tsx";
import { startsIn } from "../composer/startsIn.ts";
import { CHAT_NOTE, userProjects } from "../data/chats.ts";
import { useProjects } from "../data/hooks.ts";
import { useAddProject } from "../frame/AddProject.tsx";
import { bumpThreads } from "../frame/clock.ts";
import { armGlide, holdGlide } from "../frame/glide.ts";
import { initials } from "../frame/threads.ts";
import { NewThread } from "../NewThread.tsx";
import { BranchChip } from "../newthread/BranchChip.tsx";
import { type Start, useStart } from "../newthread/useStart.ts";
import { useOnboarding } from "../onboarding/progress.ts";
import { useCapability } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import styles from "./NewThreadPage.module.css";
import { threadPath } from "./nav.ts";

type Project = EntityOf<"project">;
const NO_COMMITS_TIP =
  "A worktree starts from a commit. After the first one, new threads get their own.";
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
 * animated mark, "What should we build?", the composer, and the context row: the project chip and
 * where it works. A chat has no project: it works in a private folder the engine makes
 * (decisions/0010). New thread chose between them (frame/NewThreadMenu.tsx, decisions/0017); with no
 * choice in the URL (Ctrl+N), it's the last one. With no projects: the welcome, Add project and
 * Start a chat.
 */
export function NewThreadPage() {
  const { project: wanted, chat: chatAsked } = useSearch({ from: "/new" });
  const { projects, status } = useProjects();
  const navigate = useNavigate();
  const addProject = useAddProject();
  const chatsOn = useCapability("chats");
  const setup = useOnboarding();
  const list = useMemo(() => userProjects(projects), [projects]);
  const pick = (id: string | null | undefined) => list.find((p) => p.id === id);
  const last = remembered();
  const chat = chatsOn && (chatAsked === true || (!wanted && last === CHAT));
  const project = pick(wanted) ?? pick(last) ?? list[0];
  const start = useStart(chat ? null : (project ?? null));
  const loading = status?.phase !== "live" && !list.length;
  const welcome = !chat && status?.phase === "live" && !list.length;

  // What was asked for by name is what Ctrl+N opens next time.
  const asked = chatAsked ? chatsOn && CHAT : pick(wanted)?.id;
  useEffect(() => {
    if (asked) remember(asked);
  }, [asked]);

  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = page.current;
    return () => holdGlide(el);
  }, []);

  // Picking Chat or a project (New thread's menu, the chip, Ctrl+N) leaves you ready to type. A frame
  // later, so it lands after the menu hands focus back to its opener.
  const choice = chat ? CHAT : project?.id;
  useEffect(() => {
    if (!choice) return;
    const frame = requestAnimationFrame(() => page.current?.querySelector("textarea")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [choice]);

  const choose = (p: Project) =>
    void navigate({ to: "/new", search: { project: p.id }, replace: true });
  const opened = (threadId: string, projectId: string) => {
    bumpThreads();
    // Only from here: the user may have gone elsewhere while the engine answered.
    if (page.current) armGlide(threadId);
    void navigate(threadPath(projectId, threadId));
  };

  return (
    <div ref={page} className={styles.scroll} data-composer-room="">
      <div className={styles.center} data-flip="new-thread" data-flip-x="center">
        <div data-glide-part="lift">
          <AnimatedMythraLogo className={styles.mark} />
        </div>
        {welcome ? (
          <>
            <h1 className={styles.title}>Welcome to Mythra Code</h1>
            <p className={styles.lead}>
              Add a project folder, and every thread, agent and check in it shows up here.
            </p>
            <div className={styles.actions}>
              {setup.at?.state === "later" && (
                <Button variant="key" size="lg" onClick={setup.resume}>
                  Finish setting up
                </Button>
              )}
              <Button
                variant={setup.at?.state === "later" ? "default" : "key"}
                size="lg"
                icon="folder-plus"
                onClick={addProject.open}
              >
                Add project
              </Button>
              {chatsOn && (
                <Button
                  size="lg"
                  icon="chat"
                  onClick={() =>
                    void navigate({ to: "/new", search: { chat: true }, replace: true })
                  }
                >
                  Start a chat
                </Button>
              )}
            </div>
          </>
        ) : (
          <>
            <h1 className={styles.title} data-glide-part="lift">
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
                project && (
                  <NewThread key={project.id} project={project} start={start} open={opened} />
                )
              )}
            </div>
            {(chat || project) && (
              <div className={styles.context} data-glide-part="clear">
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
                      start={start}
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

/** The project chip (switch project), where the thread works, its branch, and the project's folder. */
function ProjectContext({
  project,
  start,
  list,
  choose,
  add,
}: {
  project: Project;
  start: Start;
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
        {startsIn(project) === "newWorktree" ? "New worktree" : "Project folder"}
        {project.kind === "git" && project.hasCommit === false && (
          <span className={styles.why} data-tip={NO_COMMITS_TIP}>
            no commits yet
          </span>
        )}
      </span>
      {startsIn(project) === "newWorktree" && <BranchChip start={start} />}
      <span className={styles.path} data-tip-overflow="">
        {project.path}
      </span>
    </>
  );
}
