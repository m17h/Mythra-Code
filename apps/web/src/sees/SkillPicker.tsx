// The skill picker (M3.6): every skill this provider can see, grouped by the folder it came from
// (Agent Relay's, yours, the project's), each with a switch. A switch turns the skill on or off for
// you in this project, from the next run. Mythra never writes to Relay's library or a skills folder.
import type { AgentContextSkill, ProjectId } from "@mythra/protocol";
import { ChangeNote, Section } from "./Layers.tsx";
import { byRoot, changeNote, SKILL_ORIGIN, shortPath, skillLoad } from "./labels.ts";
import styles from "./Sees.module.css";
import { useSkillToggle } from "./skills.ts";

function Switch({
  on,
  label,
  busy,
  disabled,
  onChange,
}: {
  on: boolean;
  label: string;
  busy: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-busy={busy || undefined}
      disabled={disabled}
      className={styles.switch}
      onClick={() => onChange(!on)}
    >
      <span className={styles.knob} />
    </button>
  );
}

export function SkillPicker({
  skills,
  projectId,
  provider,
  onChanged,
}: {
  skills: readonly AgentContextSkill[];
  projectId: ProjectId;
  provider: string;
  onChanged: () => void;
}) {
  const pick = useSkillToggle(projectId, onChanged);
  const present = skills.filter((s) => s.change !== "removed");
  const on = present.filter((s) => !s.disabled).length;
  const groups = byRoot(present);
  return (
    <Section
      title="Skills"
      meta={present.length ? `${on} on · ${present.length - on} off` : undefined}
    >
      {groups.length === 0 && (
        <p className={styles.none}>
          No skills. Skills in your Agent Relay library or the project's skills folders show here.
        </p>
      )}
      {groups.map(([root, list]) => (
        <div key={root} className={styles.group}>
          <div className={styles.groupHead} title={root}>
            <span className={styles.path}>{shortPath(root)}</span>
            <span>{SKILL_ORIGIN[list[0]?.origin ?? "user"]}</span>
          </div>
          {list.map((s) => (
            <div key={s.path} className={styles.row} data-change={s.change}>
              <div className={styles.rowMain}>
                <div className={styles.rowTitle}>
                  <span className={styles.mono}>{s.name}</span>
                  {s.invocation === "manual" && <span className={styles.scope}>by name</span>}
                </div>
                {s.description && <div className={styles.rowDetail}>{s.description}</div>}
                <div className={styles.rowDetail}>
                  <span>{skillLoad(s, provider)}</span>
                </div>
                {s.duplicateOf && (
                  <p className={styles.problem}>
                    Seen twice: also at <span className={styles.path}>{s.duplicateOf}</span>
                  </p>
                )}
                <ChangeNote text={changeNote(s.change)} />
              </div>
              <div className={styles.rowActs}>
                <Switch
                  on={!s.disabled}
                  label={`${s.name}: ${s.disabled ? "off" : "on"} for this project`}
                  busy={pick.busy === s.name}
                  disabled={pick.disabled || pick.busy !== null}
                  onChange={(next) => void pick.toggle(s.name, next)}
                />
              </div>
            </div>
          ))}
        </div>
      ))}
      {pick.error && <p className={styles.problem}>{pick.error}</p>}
      {present.length > 0 && (
        <p className={styles.note}>Switches apply to you in this project, from the next run.</p>
      )}
    </Section>
  );
}
