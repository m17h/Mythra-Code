// A project's page (rule 10; round 3.2 views-config.js projectPage): Instructions, Agents,
// Checks & Run, Skills and General, as a layer over the main area opened from the project's menu.
import type { ProjectId } from "@mythra/protocol";
import { useEffect, useRef } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Tabs } from "../ui/Tabs.tsx";
import { useToast } from "../ui/Toast.tsx";
import { AgentsSection } from "./Agents.tsx";
import { ChecksRunSection } from "./ChecksRun.tsx";
import { message, useProjectTopic } from "./data.ts";
import { GeneralSection } from "./General.tsx";
import { InstructionsSection } from "./Instructions.tsx";
import { PIcon } from "./icons.tsx";
import { LayerShell, ProjectTile } from "./LayerShell.tsx";
import { type ProjectSection, projectLayerClosed, useProjectNav } from "./nav.ts";
import { Calm } from "./parts.tsx";
import { SkillsSection } from "./Skills.tsx";

const SECTIONS = [
  { id: "instructions", label: "Instructions", icon: <PIcon name="book" size={16} /> },
  { id: "agents", label: "Agents", icon: "agents" as const },
  { id: "checks", label: "Checks & Run", icon: <PIcon name="checks" size={16} /> },
  { id: "skills", label: "Skills", icon: <PIcon name="sparkle" size={16} /> },
  { id: "general", label: "General", icon: "sliders" as const },
];

export function ProjectLayer({
  projectId,
  section,
}: {
  projectId: string | undefined;
  section: ProjectSection | undefined;
}) {
  const nav = useProjectNav();
  const open = projectId !== undefined;
  // While it plays its exit, the layer keeps showing what it closed on.
  const shown = useRef<{ id: string; section: ProjectSection }>({
    id: "",
    section: "instructions",
  });
  if (projectId) shown.current = { id: projectId, section: section ?? "instructions" };
  const id = shown.current.id as ProjectId;
  const current = shown.current.section;
  const { project } = useProjectTopic(id || undefined);
  const canOpen = useCanCall("host.openInEditor");
  const client = useClient();
  const toast = useToast();
  // An editor can take seconds to start, and often behind this window: say it's on its way.
  const openFolder = (path: string) =>
    client.call("host.openInEditor", { path }).then(
      () => toast({ text: "Opening in your editor. It may open behind this window" }),
      (err: unknown) => toast({ text: `Couldn't open it. ${message(err)}` }),
    );
  useEffect(() => {
    if (!open) projectLayerClosed();
  }, [open]);

  if (!id) return null;
  const Body = {
    instructions: InstructionsSection,
    agents: AgentsSection,
    checks: ChecksRunSection,
    skills: SkillsSection,
    general: GeneralSection,
  }[current];
  return (
    <LayerShell
      open={open}
      label={`${project?.name ?? "Project"} settings`}
      title={
        <>
          <ProjectTile name={project?.name ?? ""} />
          <span>{project?.name ?? "Project"}</span>
        </>
      }
      meta={project?.path}
      actions={
        project && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!canOpen}
            onClick={() => void openFolder(project.path)}
          >
            <Icon name="folder" size={14} />
            Open in editor
          </Button>
        )
      }
      nav={
        <Tabs
          label="Project sections"
          orientation="vertical"
          idPrefix="project"
          items={SECTIONS}
          value={current}
          onChange={(s) => nav.replace({ projectSettings: id, section: s as ProjectSection })}
        />
      }
      contentKey={`${id}:${current}`}
      wide={current === "instructions"}
      onClose={nav.close}
    >
      <div
        role="tabpanel"
        id={`project-panel-${current}`}
        aria-labelledby={`project-tab-${current}`}
      >
        {project?.state === "removed" ? (
          <Calm>This project was removed.</Calm>
        ) : (
          <Body projectId={id} />
        )}
      </div>
    </LayerShell>
  );
}
