// The first project, with Add project's own folder form (project/SetupFolder.tsx). The rest of its
// setup (instructions, access, checks, skills) has a home in the project's settings.
import type { EntityOf } from "@mythra/client";
import { useRef, useState } from "react";
import { userProjects } from "../data/chats.ts";
import { useProjects } from "../data/hooks.ts";
import { ProjectTile } from "../project/LayerShell.tsx";
import { FolderStep, type StepHandle } from "../project/SetupFolder.tsx";
import { GitHubOutcome, type GitHubResult } from "../project/SetupGitHub.tsx";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useFlow } from "./flow.ts";
import styles from "./Onboarding.module.css";
import { Actions, Head } from "./parts.tsx";

const kindOf = (p: EntityOf<"project">) => (p.kind === "git" ? "Git repository" : "Plain folder");

export function ProjectStep({ current }: { current: boolean }) {
  const { next, returning } = useFlow();
  const { projects } = useProjects();
  const list = userProjects(projects);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  /** Added in this step. */
  const [added, setAdded] = useState(false);
  const [outcome, setOutcome] = useState<GitHubResult>();
  const handle = useRef<StepHandle | null>(null);

  const had = returning && !added;
  if (list.length && !more) {
    return (
      <div className={styles.inner}>
        <Head
          title={
            had
              ? `You already have ${list.length === 1 ? "a project" : `${list.length} projects`}`
              : list.length === 1
                ? `${list[0]?.name} is ready`
                : "Your projects are ready"
          }
          lead={
            had
              ? "Nothing to do here. Add another now, or whenever you like."
              : "Instructions, access and checks are in a project's settings, for when you want them."
          }
        />
        {outcome?.problem && <GitHubOutcome outcome={outcome} />}
        <ul className={styles.projects}>
          {list.map((p) => (
            <li key={p.id}>
              <ProjectTile name={p.name} />
              <span className={styles.projectName}>{p.name}</span>
              <span className={styles.projectPath} data-tip-overflow="">
                {p.path}
              </span>
              <span className={styles.projectKind}>
                <Icon name="check-circle" size={14} />
                {kindOf(p)}
              </span>
            </li>
          ))}
        </ul>
        <div className={styles.under}>
          <Button variant="ghost" icon="folder-plus" onClick={() => setMore(true)}>
            Add another
          </Button>
        </div>
        <Actions current={current}>
          <Button variant="key" size="lg" data-primary="" onClick={next}>
            Continue
          </Button>
        </Actions>
      </div>
    );
  }
  return (
    <div className={styles.inner}>
      <Head
        title={
          more ? "Add another project" : returning ? "Add a project" : "Add your first project"
        }
        lead={
          returning && !more
            ? "Coming from 1.x? Your projects don't come along, but their folders haven't changed. Add one again here, or do it later."
            : "A project is a folder you work in. In a Git repository each thread gets its own copy to work on. A plain folder works too."
        }
      />
      <FolderStep
        bare
        projectId={undefined}
        github={undefined}
        handle={handle}
        setBusy={setBusy}
        onAdded={(_id, github) => {
          setAdded(true);
          setOutcome(github);
          setMore(false);
        }}
      />
      <Actions
        current={current}
        skip={
          more
            ? { label: "Cancel", run: () => setMore(false) }
            : { label: "Skip for now", run: next }
        }
      >
        <Button
          variant="key"
          size="lg"
          type="submit"
          form="setup-folder"
          busy={busy}
          data-primary=""
        >
          Add project
        </Button>
      </Actions>
    </div>
  );
}
