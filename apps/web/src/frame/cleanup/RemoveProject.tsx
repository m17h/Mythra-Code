// "Remove from Mythra…" on a project's ⋯ menu: the same removal as Edit in the sidebar
// (cleanup.preview, cleanup.remove), for one project with all its threads. It goes whole or not at
// all, so while an agent works in it, nothing is removed.
import type { CleanupTarget, ProjectId } from "@mythra/protocol";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useCommand } from "../../data/commands.ts";
import { useClient } from "../../data/hooks.ts";
import { message } from "../../project/data.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Spinner } from "../../ui/Icon.tsx";
import { useToast } from "../../ui/Toast.tsx";
import { bumpThreads } from "../clock.ts";
import { fadeViewTo } from "../viewFade.ts";
import styles from "./cleanup.module.css";
import { holdProjects, letProjectsGo } from "./removing.ts";
import { countText, lossText, type Preview, type Removal, WHY } from "./text.ts";

interface Asked {
  id: string;
  name: string;
}

let asked: Asked | null = null;
const listeners = new Set<() => void>();
function set(next: Asked | null) {
  asked = next;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const openRemoveProject = (project: Asked) => set({ id: project.id, name: project.name });
export const closeRemoveProject = () => set(null);

/** Mounted once, in the frame: the project's row, and its menu with it, go when it's removed. */
export function RemoveProjectHost() {
  const project = useSyncExternalStore(subscribe, () => asked);
  // The dialog plays its exit with what it showed.
  const [shown, setShown] = useState<{ project: Asked; n: number } | null>(null);
  if (project && project !== shown?.project) setShown({ project, n: (shown?.n ?? 0) + 1 });
  if (!shown) return null;
  return <RemoveProject key={shown.n} project={shown.project} open={project !== null} />;
}

function RemoveProject({ project, open }: { project: Asked; open: boolean }) {
  const client = useClient();
  const navigate = useNavigate();
  const params = useParams({ strict: false }) as { projectId?: string };
  const toast = useToast();
  const remove = useCommand("cleanup.remove");
  const [found, setFound] = useState<Preview["projects"][number] | null>(null);
  const [failed, setFailed] = useState<string>();
  const [stayed, setStayed] = useState<Removal["notRemoved"]>();

  useEffect(() => {
    let live = true;
    client.call("cleanup.preview", { projects: [project.id as ProjectId], threads: [] }).then(
      (p) => {
        if (!live) return;
        if (p.projects[0]) setFound(p.projects[0]);
        else setFailed("Mythra doesn't have this project any more.");
      },
      (err: unknown) => live && setFailed(message(err)),
    );
    return () => {
      live = false;
    };
  }, [client, project.id]);

  const threads = found?.threads ?? [];
  const working = threads.filter((t) => t.blocked);
  const losing = threads.filter((t) => t.loses);
  const run = async () => {
    if (!found || working.length > 0) return;
    const targets: CleanupTarget[] = [
      ...threads.map((t) => ({
        type: "thread" as const,
        id: t.id,
        rev: t.rev,
        ...(t.loses ? { discard: true } : {}),
      })),
      { type: "project", id: found.id, rev: found.rev },
    ];
    holdProjects([project.id]);
    const done = await remove.run({ targets });
    if (!done || done.result.notRemoved.length > 0) letProjectsGo();
    if (!done) return;
    bumpThreads();
    const { notRemoved, keptBranches } = done.result;
    // Something changed since the preview: say what's still here, and why.
    if (notRemoved.length > 0) return setStayed(notRemoved);
    closeRemoveProject();
    if (params.projectId === project.id) void fadeViewTo(() => navigate({ to: "/new" }));
    const kept = countText([[keptBranches.length, "branch", "branches"]]);
    toast({
      text: `Removed ${project.name} from Mythra${kept && `. Kept ${kept} with unmerged commits`}`,
    });
  };

  if (stayed) {
    const names = new Map<string, string>(threads.map((t) => [t.id, t.title]));
    return (
      <Dialog
        open={open}
        onClose={closeRemoveProject}
        alert
        title={`${project.name} is still in Mythra`}
        description="These changed while it was being removed. The rest of its threads are gone."
        actions={
          <Button variant="key" data-autofocus="" onClick={closeRemoveProject}>
            Done
          </Button>
        }
      >
        <ul className={`${styles.items} ${styles.sections}`}>
          {stayed.map((x) => (
            <li key={x.id}>
              <span className={styles.name} data-tip-overflow="">
                {names.get(x.id) ?? project.name}
              </span>
              <span className={styles.why}>{x.reason}</span>
            </li>
          ))}
        </ul>
      </Dialog>
    );
  }

  const count = countText([[threads.length, "thread"]]);
  return (
    <Dialog
      open={open}
      onClose={closeRemoveProject}
      alert
      title={`Remove ${project.name} from Mythra?`}
      description="Your project folder and its files stay on your computer, exactly as they are."
      actions={
        <>
          <Button data-autofocus="" onClick={closeRemoveProject}>
            Cancel
          </Button>
          <Button
            negative
            busy={remove.pending}
            disabled={!found || working.length > 0 || remove.disabled}
            onClick={() => void run()}
          >
            Remove project
          </Button>
        </>
      }
    >
      {!found && !failed && (
        <p className={styles.loading}>
          <Spinner /> Checking what's in it…
        </p>
      )}
      {failed && (
        <p className={styles.error} role="alert">
          Couldn't check the project. {failed}
        </p>
      )}
      {found && (
        <div className={styles.sections}>
          {working.length > 0 ? (
            <section>
              <h3 className={styles.heading}>Stop these first</h3>
              <Titles threads={working} why={(t) => WHY[t.blocked ?? ""] ?? "Busy"} />
              <p className={styles.note}>
                Mythra won't remove a project while something runs in it.
              </p>
            </section>
          ) : (
            <>
              <ul className={styles.facts}>
                <li>
                  {count
                    ? `Its ${count} and their history leave Mythra, archived ones too. You can't bring them back.`
                    : "It has no threads."}
                </li>
                {count && (
                  <li>
                    The worktrees Mythra made for them are deleted. Commits you haven't merged stay
                    on their branches.
                  </li>
                )}
                <li>
                  Mythra forgets that you trust it, its checks, its Run commands and your personal
                  settings for it. What's saved in the folder stays there.
                </li>
                <li>Add the folder again any time to start fresh.</li>
              </ul>
              {losing.length > 0 && (
                <section>
                  <h3 className={styles.heading}>Changes nobody kept</h3>
                  <Titles threads={losing} why={lossText} />
                  <p className={styles.note}>Removing the project deletes these changes.</p>
                </section>
              )}
            </>
          )}
          {remove.error && (
            <p className={styles.error} role="alert">
              Couldn't remove it. {remove.error}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

type Thread = Preview["threads"][number];

function Titles({ threads, why }: { threads: readonly Thread[]; why: (t: Thread) => string }) {
  return (
    <ul className={styles.items}>
      {threads.map((t) => (
        <li key={t.id}>
          <span className={styles.name} data-tip-overflow="">
            {t.title}
          </span>
          <span className={styles.why}>{why(t)}</span>
        </li>
      ))}
    </ul>
  );
}
