// Add project and "Set up again" (M3.16; round 3.2 views-config.js setup): the folder, then
// instructions, agents, checks and Run, and skills, each prefilled from what the engine found and
// each skippable. Changes apply as they're made, so leaving at any step keeps what was done.
import type { ProjectId } from "@mythra/protocol";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useToast } from "../ui/Toast.tsx";
import { PresetGroup, RolesGroup, useAgents } from "./Agents.tsx";
import { ChecksGroup, RunGroup } from "./ChecksRun.tsx";
import { useProjectTopic } from "./data.ts";
import { needsReading } from "./GitSetupOutcome.tsx";
import { type GitAdded, setupText } from "./gitSetup.ts";
import styles from "./Layer.module.css";
import { LayerShell } from "./LayerShell.tsx";
import { projectLayerClosed, SETUP_STEPS, type SetupStep, useProjectNav } from "./nav.ts";
import { Group, SectionHead } from "./parts.tsx";
import { FolderStep, type StepHandle } from "./SetupFolder.tsx";
import type { GitHubResult } from "./SetupGitHub.tsx";
import { InstructionsStep } from "./SetupInstructions.tsx";
import { SkillsList } from "./Skills.tsx";
import { TrustAsk } from "./Trust.tsx";

const LABEL: Record<SetupStep, string> = {
  folder: "Folder",
  instructions: "Instructions",
  agents: "Agents",
  checks: "Checks & Run",
  skills: "Skills",
};

export function SetupLayer({
  setup,
  step,
}: {
  setup: string | undefined;
  step: SetupStep | undefined;
}) {
  const nav = useProjectNav();
  const navigate = useNavigate();
  const open = setup !== undefined;
  const shown = useRef<{ setup: string; step: SetupStep }>({ setup: "new", step: "folder" });
  if (setup) shown.current = { setup, step: step ?? (setup === "new" ? "folder" : "instructions") };
  const isNew = shown.current.setup === "new";
  const projectId = (isNew ? undefined : shown.current.setup) as ProjectId | undefined;
  const current: SetupStep = isNew ? "folder" : shown.current.step;
  const at = SETUP_STEPS.indexOf(current);
  const next = SETUP_STEPS[at + 1];
  const { project } = useProjectTopic(projectId);
  const [visited, setVisited] = useState<ReadonlySet<SetupStep>>(new Set());
  const handle = useRef<StepHandle | null>(null);
  const [busy, setBusy] = useState(false);
  const [github, setGithub] = useState<{ id: string; outcome: GitHubResult }>();
  const [git, setGit] = useState<{ id: string; added: GitAdded }>();
  const toast = useToast();

  // What the user should know about the repository is said on the Folder step, before the others.
  const added = (id: string, outcome?: GitHubResult, forGit?: GitAdded) => {
    if (forGit && needsReading(forGit)) {
      setGit({ id, added: forGit });
      nav.replace({ setup: id, step: "folder" });
      return;
    }
    if (forGit?.setup) toast({ text: setupText(forGit.setup) });
    if (outcome?.problem) {
      setGithub({ id, outcome });
      nav.replace({ setup: id, step: "folder" });
      return;
    }
    if (outcome) toast({ text: "Private GitHub repository made" });
    nav.replace({ setup: id, step: "instructions" });
  };

  useEffect(() => {
    if (!open) {
      projectLayerClosed();
      setVisited(new Set());
      setGithub(undefined);
      setGit(undefined);
    }
  }, [open]);

  const go = async (to: SetupStep, save: boolean) => {
    if (save && handle.current) {
      setBusy(true);
      const ok = await handle.current.beforeLeave();
      setBusy(false);
      if (!ok) return;
    }
    setVisited((v) => new Set(v).add(current));
    if (projectId) nav.replace({ setup: projectId, step: to });
  };

  const done = async () => {
    if (handle.current) {
      setBusy(true);
      const ok = await handle.current.beforeLeave();
      setBusy(false);
      if (!ok) return;
    }
    projectLayerClosed();
    if (projectId) void navigate({ to: "/new", search: { project: projectId } });
    else nav.close();
  };

  const steps = (
    <div className={styles.steps}>
      {SETUP_STEPS.map((s, i) => {
        const doneStep = visited.has(s) || (s === "folder" && !isNew);
        return (
          <button
            key={s}
            type="button"
            className={styles.step}
            aria-current={s === current ? "step" : undefined}
            data-done={doneStep && s !== current ? "" : undefined}
            disabled={isNew && s !== "folder"}
            onClick={() => s !== current && s !== "folder" && void go(s, false)}
          >
            <span className={styles.stepN}>
              {doneStep && s !== current ? <Icon name="check" size={12} /> : i + 1}
            </span>
            <span>{LABEL[s]}</span>
          </button>
        );
      })}
    </div>
  );

  const foot = (
    <>
      {at > 0 && !isNew && (
        <Button variant="ghost" onClick={() => void go(SETUP_STEPS[at - 1] as SetupStep, false)}>
          Back
        </Button>
      )}
      <span className={styles.footNote}>
        Every step can be skipped, and everything here can change later in the project's settings.
      </span>
      {isNew ? (
        <Button variant="key" type="submit" form="setup-folder" busy={busy}>
          Add project
        </Button>
      ) : (
        <>
          {next && (
            <Button busy={busy} onClick={() => void go(next, true)}>
              Next: {LABEL[next]}
            </Button>
          )}
          <Button variant="key" busy={busy && !next} onClick={() => void done()}>
            Done
          </Button>
        </>
      )}
    </>
  );

  return (
    <LayerShell
      open={open}
      label={isNew ? "Add project" : `Set up ${project?.name ?? "project"}`}
      title={isNew ? "Add project" : `Set up ${project?.name ?? "project"}`}
      meta={project?.path}
      nav={steps}
      contentKey={`${shown.current.setup}:${current}`}
      foot={foot}
      onClose={nav.close}
    >
      {current === "folder" && (
        <FolderStep
          projectId={projectId}
          handle={handle}
          github={github && github.id === projectId ? github.outcome : undefined}
          git={git && git.id === projectId ? git.added : undefined}
          onAdded={added}
          setBusy={setBusy}
        />
      )}
      {projectId && current === "instructions" && (
        <InstructionsStep projectId={projectId} handle={handle} />
      )}
      {projectId && current === "agents" && <AgentsStep projectId={projectId} />}
      {projectId && current === "checks" && (
        <>
          <SectionHead
            title="Checks & Run"
            sub="Run starts your app from a thread's toolbar. Checks run before a thread lands in your Inbox."
          />
          <TrustAsk projectId={projectId} />
          <RunGroup projectId={projectId} />
          <ChecksGroup projectId={projectId} />
        </>
      )}
      {projectId && current === "skills" && (
        <>
          <SectionHead
            title="Skills"
            sub="From your Agent Relay library and the project. Turn off what doesn't fit this project."
          />
          <Group>
            <SkillsList projectId={projectId} />
          </Group>
        </>
      )}
    </LayerShell>
  );
}

function AgentsStep({ projectId }: { projectId: ProjectId }) {
  const m = useAgents(projectId, "project");
  return (
    <>
      <SectionHead
        title="Agents"
        sub="Pick how much agents may do on their own, and which model starts each thread. You can change it later: press ⋯ beside the project's name and choose Agents."
      />
      <PresetGroup m={m} />
      <RolesGroup m={m} only={["main", "general"]} />
    </>
  );
}
