// A project's skills (M3.16, M3.18): what agents in it can reach for, from Agent Relay's library,
// the user's and the project's own. All are on unless listed in `skills.disabled` (decisions/0004).
import type { ProjectId } from "@mythra/protocol";
import { Switch } from "../ui/Switch.tsx";
import { useAgentConfig, useSkills } from "./data.ts";
import { Calm, Group, Loading, Problem, parts, Row, Rows, SectionHead } from "./parts.tsx";
import { useConfigWrite } from "./useConfigWrite.ts";

const ORIGIN: Record<string, string> = {
  relay: "Agent Relay",
  user: "Yours",
  project: "This project",
  builtin: "Built in",
};

export function SkillsList({ projectId }: { projectId: ProjectId }) {
  const skills = useSkills(projectId);
  const config = useAgentConfig(projectId);
  const writer = useConfigWrite(projectId, config, "project");
  const disabled = new Set(
    (config.data?.resolved.effective.skills.disabled ?? []).map((s) => String(s)),
  );
  const toggle = (name: string, on: boolean) => {
    const next = new Set(disabled);
    if (on) next.delete(name);
    else next.add(name);
    void writer.write({ skills: { disabled: [...next].sort() } });
  };
  if (skills.error) return <Problem text={skills.error} retry={skills.refresh} />;
  if (!skills.data && skills.loading) return <Loading />;
  if (!skills.data) return <Calm>No provider is ready, so there are no skills to show yet.</Calm>;
  if (!skills.data.length)
    return (
      <Calm>No skills found. Agent Relay's library and the project's own skills show here.</Calm>
    );
  return (
    <>
      <Rows>
        {skills.data.map((s) => (
          <Row
            key={s.name}
            title={
              <>
                <span className={parts.mono}>{s.name}</span>
                <span className={parts.tag}>{ORIGIN[s.origin] ?? s.origin}</span>
              </>
            }
            desc={s.description}
          >
            <Switch
              checked={!disabled.has(s.name)}
              label={`Let agents use ${s.name}`}
              disabled={writer.disabled}
              onChange={(on) => toggle(s.name, on)}
            />
          </Row>
        ))}
      </Rows>
      {writer.error && <Problem text={writer.error} />}
      <p className={parts.src}>
        A skill that's off is left out of what Mythra gives agents, and they're told not to use it.
      </p>
    </>
  );
}

export function SkillsSection({ projectId }: { projectId: ProjectId }) {
  return (
    <>
      <SectionHead
        title="Skills"
        sub="What agents in this project can reach for: your Agent Relay skills, plus this project's own."
      />
      <Group>
        <SkillsList projectId={projectId} />
      </Group>
    </>
  );
}
