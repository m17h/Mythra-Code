// Permissions, sub-agent limits and follow-up policy for a project (M3.18). Each control writes
// one field through `useConfigWrite`; what is shown is always the engine's resolved value.
import type { AccessLevel, EffectiveAgentSettings, ResolvedAgentConfig } from "@mythra/protocol";
import { Button } from "../ui/Button.tsx";
import { Segmented } from "../ui/Field.tsx";
import { depthFor, originLabel, type Patch, shownDepth } from "./config.ts";
import { type CardOption, Choices, Group, parts, Row, Rows, Stepper, Switch } from "./parts.tsx";

interface Props {
  effective: EffectiveAgentSettings;
  resolved: ResolvedAgentConfig;
  presetNames: ReadonlyMap<string, string>;
  write: (patch: Patch) => void;
  /** Takes the looser level the repository's file asks for, for this user only. */
  allow: (access: AccessLevel) => void;
  allowDisabled: boolean;
  disabled: boolean;
}

// The same words for every provider: what each one enforces is in the composer's Access picker,
// read from its capabilities.
const ACCESS: readonly CardOption<AccessLevel>[] = [
  {
    value: "readOnly",
    title: "Read only",
    desc: "Agents read and answer. They don't change your files.",
  },
  {
    value: "ask",
    title: "Ask first",
    desc: "Agents ask you before each edit and each command that could change something.",
  },
  {
    value: "autoEdit",
    title: "Edit files",
    desc: "Agents edit files without asking. Commands ask first, or run in a sandbox if the agent has one.",
  },
  {
    value: "full",
    title: "Full access",
    desc: "Agents edit and run commands without asking, with no sandbox: anything your account can do.",
  },
];

export const accessTitle = (level: string) => ACCESS.find((a) => a.value === level)?.title;

export function AccessGroup(props: Props) {
  const { effective, resolved, presetNames, write, allow, allowDisabled, disabled } = props;
  const refused = resolved.refusedAccess;
  const level = refused && accessTitle(refused);
  return (
    <Group title="Permissions" meta={originLabel(resolved, "access", presetNames)}>
      <Choices
        label="What agents may do without asking"
        options={ACCESS}
        value={effective.access as AccessLevel}
        disabled={disabled}
        onChange={(access) => write({ access })}
      />
      {refused && level && (
        <div className={parts.notice}>
          <Rows>
            <Row
              title={`This repository's settings ask for ${level}`}
              desc="Mythra only allows that if you choose it here."
            >
              <Button size="sm" disabled={allowDisabled} onClick={() => allow(refused)}>
                Allow {level}
              </Button>
            </Row>
          </Rows>
        </div>
      )}
      <p className={parts.src}>
        New threads here start on this, unless you pick another below the message box. Threads you
        already have keep the access they have; change it in the thread. Edit files and Full access
        count only on a computer where someone chose them in Mythra.
      </p>
      <p className={parts.src}>
        Sub-agents get the same access as the agent that starts them, never more. Their requests go
        to that agent, not to you.
      </p>
    </Group>
  );
}

export function SubagentGroup({ effective, write, disabled }: Props) {
  const s = effective.subagents;
  const on = shownDepth(s.maxDepth) === 1;
  return (
    <Group title="Sub-agents">
      <Rows>
        <Row
          title="Agents may start sub-agents"
          desc={
            s.maxDepth > 1
              ? `The project file asks for ${s.maxDepth} levels. Sub-agents go one level deep, so they can't start their own.`
              : "One level deep: a sub-agent can't start sub-agents of its own."
          }
        >
          <Switch
            on={on}
            label="Agents may start sub-agents"
            disabled={disabled}
            onChange={(v) => write({ subagents: { maxDepth: depthFor(v) } })}
          />
        </Row>
        {on && (
          <>
            <Row title="At most at once" desc="Per thread. More wait until one finishes.">
              <Stepper
                label="Sub-agents at once"
                value={s.maxActiveChildren}
                min={1}
                max={16}
                disabled={disabled}
                onChange={(n) => write({ subagents: { maxActiveChildren: n } })}
              />
            </Row>
            <Row title="Launches per turn" desc="How many an agent may start in one turn.">
              <Stepper
                label="Sub-agent launches per turn"
                value={s.maxLaunchesPerRun}
                min={1}
                max={50}
                disabled={disabled}
                onChange={(n) => write({ subagents: { maxLaunchesPerRun: n } })}
              />
            </Row>
            <Row
              title="Paid sub-agents"
              desc="A sub-agent on an API key launches and shows what it costs. Spending limits in Settings stop paid launches at your budget."
            >
              {s.paidLaunch === "confirm" ? (
                <>
                  <span className={parts.tag}>Asks first</span>
                  <button
                    type="button"
                    className={parts.linkBtn}
                    disabled={disabled}
                    onClick={() => write({ subagents: { paidLaunch: "notify" } })}
                  >
                    Launch and show the cost
                  </button>
                </>
              ) : (
                <span className={parts.tag}>Launch and show the cost</span>
              )}
            </Row>
          </>
        )}
      </Rows>
    </Group>
  );
}

const WHEN = [
  { value: "finished", label: "It finishes" },
  { value: "checksPassed", label: "Checks pass" },
  { value: "afterDelay", label: "After a while" },
] as const;

export function FollowUpGroup({ effective, write, disabled }: Props) {
  const f = effective.followUps;
  return (
    <Group title="Follow-ups">
      <Rows>
        <Row
          title="Agents may start threads"
          desc="An agent can start a new thread in this project and follow up on it."
        >
          <Switch
            on={f.agentsMayLaunch}
            label="Agents may start threads"
            disabled={disabled}
            onChange={(v) => write({ followUps: { agentsMayLaunch: v } })}
          />
        </Row>
        {f.agentsMayLaunch && (
          <>
            <Row title="Wake the agent when" desc="When the thread it started is ready to look at.">
              <div className={parts.segWide}>
                <Segmented
                  label="Wake the agent when"
                  options={WHEN}
                  value={f.defaultWhen as (typeof WHEN)[number]["value"]}
                  onChange={(v) => !disabled && write({ followUps: { defaultWhen: v } })}
                />
              </div>
            </Row>
            {f.defaultWhen === "afterDelay" && (
              <Row title="After" desc="Minutes after the thread starts.">
                <Stepper
                  label="Minutes"
                  value={f.delayMinutes}
                  min={5}
                  max={24 * 60}
                  step={5}
                  disabled={disabled}
                  onChange={(n) => write({ followUps: { delayMinutes: n } })}
                />
              </Row>
            )}
            <Row title="Waiting at once" desc="Follow-ups one thread can have open.">
              <Stepper
                label="Follow-ups waiting at once"
                value={f.maxPending}
                min={1}
                max={50}
                disabled={disabled}
                onChange={(n) => write({ followUps: { maxPending: n } })}
              />
            </Row>
          </>
        )}
      </Rows>
    </Group>
  );
}
