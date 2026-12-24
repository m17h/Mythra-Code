import type { ProjectId } from "@mythra/protocol";
import { useCommand } from "../data/commands.ts";
import { Button } from "../ui/Button.tsx";
import { EditableCommand } from "./Commands.tsx";
import { useAgentConfig, useProjectTopic } from "./data.ts";
import { GitHubGroup } from "./GitHubGroup.tsx";
import { useProjectNav } from "./nav.ts";
import { accessTitle } from "./Policies.tsx";
import { Group, Problem, parts, Row, Rows, SectionHead } from "./parts.tsx";
import { TrustRow } from "./Trust.tsx";

export function GeneralSection({ projectId }: { projectId: ProjectId }) {
  const { project } = useProjectTopic(projectId);
  const update = useCommand("project.update");
  const nav = useProjectNav();
  const agents = useAgentConfig(projectId).data?.resolved;
  return (
    <>
      <SectionHead title="General" />
      <Group>
        <Rows>
          <EditableCommand
            title="Name"
            empty=""
            disabled={!project || update.disabled}
            fields={[{ key: "name", label: "Name", value: project?.name, placeholder: "my-app" }]}
            onSave={async (v) =>
              v.name ? Boolean(await update.run({ projectId, patch: { name: v.name } })) : false
            }
          />
          <Row title="Folder" desc={<span className={parts.mono}>{project?.path ?? "…"}</span>}>
            <span className={parts.tag}>
              {project?.kind === "git" ? "Git repository" : "Folder"}
            </span>
          </Row>
          <TrustRow projectId={projectId} />
          {project?.state === "missing" && (
            <Row
              title="The folder is missing"
              desc="Mythra can't find it. Move it back, or remove the project."
            />
          )}
        </Rows>
        {update.error && <Problem text={update.error} />}
      </Group>
      {project && <GitHubGroup project={project} />}
      <Group title="Agents">
        <Rows>
          <Row
            title="How agents work here"
            desc="What new threads in this project start with. Threads you already have keep their access."
          >
            {agents && (
              <span className={parts.tag}>
                {[agents.preset?.label, accessTitle(agents.effective.access)]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            )}
            <Button
              size="sm"
              onClick={() => nav.replace({ projectSettings: projectId, section: "agents" })}
            >
              Change
            </Button>
          </Row>
        </Rows>
      </Group>
      <Group title="Setup">
        <Rows>
          <Row
            title="Set up this project again"
            desc="Instructions, agents, checks, Run and skills, one step at a time. Every step can be skipped."
          >
            <Button size="sm" onClick={() => nav.openSetup(projectId, "instructions")}>
              Set up again
            </Button>
          </Row>
        </Rows>
      </Group>
    </>
  );
}
