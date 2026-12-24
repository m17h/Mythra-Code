// The way on right where Git was refused something because the project isn't trusted (GIT-053).
import type { ProjectId } from "@mythra/protocol";
import { useCommand } from "../data/commands.ts";
import { Button } from "../ui/Button.tsx";
import { useProjectTopic } from "./data.ts";
import { Problem } from "./parts.tsx";

/** `onTrusted` runs once the project is trusted, so what was refused can be looked at again. */
export function TrustHere({
  projectId,
  onTrusted,
}: {
  projectId: ProjectId;
  onTrusted?: () => void;
}) {
  const { project } = useProjectTopic(projectId);
  const trust = useCommand("project.trust");
  if (!project || project.trusted) return null;
  return (
    <>
      <Button
        size="sm"
        disabled={trust.disabled}
        onClick={() =>
          void trust.run({ projectId, trusted: true }).then((done) => {
            if (done) onTrusted?.();
          })
        }
      >
        Trust this project
      </Button>
      {trust.error && <Problem text={trust.error} />}
    </>
  );
}
