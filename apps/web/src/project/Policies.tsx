// Permissions, sub-agent limits and follow-up policy for a project (M3.18). Each control writes
// one field through `useConfigWrite`; what is shown is always the engine's resolved value.
import type { AccessLevel, EffectiveAgentSettings, ResolvedAgentConfig } from "@mythra/protocol";
import { type CardOption, Choices } from "../settings/parts.tsx";
import { Button } from "../ui/Button.tsx";
import { Segmented } from "../ui/Field.tsx";
import { Switch } from "../ui/Switch.tsx";
import { depthFor, originLabel, type Patch, shownDepth } from "./config.ts";
import { Group, parts, Row, Rows, Stepper } from "./parts.tsx";

interface Props {
  effective: EffectiveAgentSettings;
  resolved: ResolvedAgentConfig;
  presetNames: ReadonlyMap<string, string>;
  write: (patch: Patch) => void;
  /** Takes the looser level or limits the repository's file asks for, for this user only. */
  allow: (patch: Patch) => void;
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
              <Button size="sm" disabled={allowDisabled} onClick={() => allow({ access: refused })}>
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

/** Limits the repository's file asks for that don't apply, with one click to take them. */
function RefusedLimits({ asks, patch, props }: { asks: string[]; patch: Patch; props: Props }) {
  if (!asks.length) return null;
  return (
    <div className={parts.notice}>
      <Rows>
        <Row
          title={`This repository's settings ask for ${asks.join(", ")}`}
          desc="Mythra only allows that if you choose it here."
        >
          <Button size="sm" disabled={props.allowDisabled} onClick={() => props.allow(patch)}>
            Allow
          </Button>
        </Row>
      </Rows>
    </div>
  );
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A row's text, and where its value came from when that isn't Mythra's default. */
function from(desc: string, path: string, { resolved, presetNames }: Props): string {
  const origin = originLabel(resolved, path, presetNames);
  return origin && origin !== "Default" ? `${desc} · ${origin}` : desc;
}

/** What a project's own limit starts at. */
const OWN_AT_ONCE = 3;

export function SubagentGroup(props: Props) {
  const { effective, resolved, write, disabled } = props;
  const s = effective.subagents;
  const on = shownDepth(s.maxDepth) === 1;
  const refused = resolved.refusedLimits?.subagents;
  const asks = refused
    ? [
        ...(refused.maxDepth ? ["sub-agents"] : []),
        ...(refused.maxActiveChildren ? [`${refused.maxActiveChildren} at once`] : []),
        ...(refused.maxLaunchesPerRun
          ? [count(refused.maxLaunchesPerRun, "launch per turn", "launches per turn")]
          : []),
        ...(refused.allowedTargets ? ["more models for sub-agents"] : []),
        ...(refused.paidLaunch ? ["paid sub-agents without asking"] : []),
      ]
    : [];
  return (
    <Group title="Sub-agents">
      <Rows>
        <Row
          title="Agents may start sub-agents"
          desc={from(
            "One level deep: a sub-agent can't start sub-agents of its own.",
            "subagents.maxDepth",
            props,
          )}
        >
          <Switch
            checked={on}
            label="Agents may start sub-agents"
            disabled={disabled}
            onChange={(v) => write({ subagents: { maxDepth: depthFor(v) } })}
          />
        </Row>
        {on && (
          <>
            <Row
              title="At most at once"
              desc={from(
                "Per thread. More wait until one finishes. The limits in Settings hold here too.",
                "subagents.maxActiveChildren",
                props,
              )}
            >
              {s.maxActiveChildren === undefined ? (
                <span className={parts.tag}>As in Settings</span>
              ) : (
                <Stepper
                  label="Sub-agents at once"
                  value={s.maxActiveChildren}
                  min={1}
                  max={99}
                  disabled={disabled}
                  onChange={(n) => write({ subagents: { maxActiveChildren: n } })}
                />
              )}
              <button
                type="button"
                className={parts.linkBtn}
                disabled={disabled}
                onClick={() =>
                  write({
                    subagents: {
                      maxActiveChildren: s.maxActiveChildren === undefined ? OWN_AT_ONCE : null,
                    },
                  })
                }
              >
                {s.maxActiveChildren === undefined ? "Set a lower number" : "As in Settings"}
              </button>
            </Row>
            <Row
              title="Launches per turn"
              desc={from(
                "How many an agent may start in one turn.",
                "subagents.maxLaunchesPerRun",
                props,
              )}
            >
              <Stepper
                label="Sub-agent launches per turn"
                value={s.maxLaunchesPerRun}
                min={1}
                max={200}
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
      <RefusedLimits asks={asks} patch={{ subagents: refused as Patch }} props={props} />
    </Group>
  );
}

const WHEN = [
  { value: "finished", label: "It finishes" },
  { value: "checksPassed", label: "Checks pass" },
  { value: "afterDelay", label: "After a while" },
] as const;

export function FollowUpGroup(props: Props) {
  const { effective, resolved, write, disabled } = props;
  const f = effective.followUps;
  const refused = resolved.refusedLimits?.followUps;
  const asks = refused
    ? [
        ...(refused.agentsMayLaunch ? ["agents starting threads"] : []),
        ...(refused.maxPending
          ? [count(refused.maxPending, "follow-up waiting at once", "follow-ups waiting at once")]
          : []),
      ]
    : [];
  return (
    <Group title="Follow-ups">
      <Rows>
        <Row
          title="Agents may start threads"
          desc={from(
            "When you ask, an agent can start a new thread here, or a chat, and follow up on it.",
            "followUps.agentsMayLaunch",
            props,
          )}
        >
          <Switch
            checked={f.agentsMayLaunch}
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
            <Row
              title="Waiting at once"
              desc={from("Follow-ups one thread can have open.", "followUps.maxPending", props)}
            >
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
      <RefusedLimits asks={asks} patch={{ followUps: refused as Patch }} props={props} />
    </Group>
  );
}
