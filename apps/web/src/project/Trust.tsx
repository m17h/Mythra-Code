// Project trust. The engine runs a project's own commands (Run, checks, worktree setup) only in a
// trusted project, so Checks & Run asks for it first and General keeps the switch.
import type { ProjectId } from "@mythra/protocol";
import { useCommand } from "../data/commands.ts";
import { Button } from "../ui/Button.tsx";
import { Switch } from "../ui/Switch.tsx";
import { useProjectTopic } from "./data.ts";
import { Group, Problem, Row, Rows } from "./parts.tsx";

const WHY =
  "Run, checks and worktree setup run commands from this folder on your PC. Trust it only if you know where its code comes from.";

/** Shown above Checks & Run while the project isn't trusted; nothing once it is. */
export function TrustAsk({ projectId }: { projectId: ProjectId }) {
  const { project } = useProjectTopic(projectId);
  const trust = useCommand("project.trust");
  if (!project || project.trusted) return null;
  return (
    <Group>
      <Rows>
        <Row title="Trust this project to run its commands" desc={WHY}>
          <Button
            size="sm"
            variant="key"
            disabled={trust.disabled}
            onClick={() => void trust.run({ projectId, trusted: true })}
          >
            Trust
          </Button>
        </Row>
      </Rows>
      {trust.error && <Problem text={trust.error} />}
    </Group>
  );
}

/** The switch in General. */
export function TrustRow({ projectId }: { projectId: ProjectId }) {
  const { project } = useProjectTopic(projectId);
  const trust = useCommand("project.trust");
  return (
    <>
      <Row title="Trust this project" desc={WHY}>
        <Switch
          checked={project?.trusted ?? false}
          label="Trust this project"
          disabled={!project || trust.disabled}
          onChange={(on) => void trust.run({ projectId, trusted: on })}
        />
      </Row>
      {trust.error && <Problem text={trust.error} />}
    </>
  );
}
