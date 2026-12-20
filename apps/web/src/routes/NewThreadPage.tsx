import type { EntityOf } from "@mythra/client";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useMemo } from "react";
import { AnimatedMythraLogo } from "../brand/AnimatedMythraLogo.tsx";
import { useProjects } from "../data/hooks.ts";
import { useAddProject } from "../frame/AddProject.tsx";
import { bumpThreads } from "../frame/clock.ts";
import { initials } from "../frame/threads.ts";
import { NewThread } from "../NewThread.tsx";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import styles from "./NewThreadPage.module.css";
import { threadPath } from "./nav.ts";

type Project = EntityOf<"project">;
const LAST_PROJECT = "mythra.newThread.project.v1";

function remembered(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT);
  } catch {
    return null;
  }
}

/**
 * New thread (screens.md › New thread): centred in the main area, nothing else on screen. The
 * animated mark, "What should we build?", the composer (M2.9 replaces the M1.8 form below it),
 * and the context row with the project. With no projects: the welcome and Add project.
 */
export function NewThreadPage() {
  const { project: wanted } = useSearch({ from: "/new" });
  const { projects, status } = useProjects();
  const navigate = useNavigate();
  const addProject = useAddProject();
  const list = useMemo(
    () =>
      [...projects.values()]
        .filter((p) => p.state !== "removed")
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)),
    [projects],
  );
  const pick = (id: string | null | undefined) => (id ? projects.get(id as never) : undefined);
  const project = pick(wanted) ?? pick(remembered()) ?? list[0];
  const loading = status?.phase !== "live" && !list.length;
  const welcome = status?.phase === "live" && !list.length;

  const choose = (p: Project) => {
    try {
      localStorage.setItem(LAST_PROJECT, p.id);
    } catch {
      // Storage blocked: the first project stays the default.
    }
    void navigate({ to: "/new", search: { project: p.id }, replace: true });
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
            </div>
          </>
        ) : (
          <>
            <h1 className={styles.title}>What should we build?</h1>
            <div className={styles.composer}>
              {loading && <div className={styles.skeleton} aria-busy="true" />}
              {status?.reason && !list.length && <p className={styles.error}>{status.reason}</p>}
              {project && (
                <NewThread
                  key={project.id}
                  project={project}
                  open={(threadId) => {
                    bumpThreads();
                    void navigate(threadPath(project.id, threadId));
                  }}
                />
              )}
            </div>
            {project && (
              <div className={styles.context}>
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
                  <MenuItem icon="folder-plus" onSelect={addProject.open}>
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
              </div>
            )}
          </>
        )}
      </div>
      {addProject.dialog}
    </div>
  );
}
