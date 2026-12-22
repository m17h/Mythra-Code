// A project's Agents section (M3.18): presets, role defaults, permissions, sub-agent limits and
// follow-ups. Shared settings go to `.mythra/project.json`; "Only me" goes to the user's own
// override in the engine (decisions/0004). Everything shown is the engine's resolved config.
import type { AccessLevel, AgentRole, AgentSettingsLayer, ProjectId } from "@mythra/protocol";
import { useMemo, useState } from "react";
import { useModels } from "../composer/useModels.ts";
import { useCanCall } from "../data/commands.ts";
import { Segmented } from "../ui/Field.tsx";
import { clearPaths, originLabel, overridesInLayer, type Patch, ROLES } from "./config.ts";
import { useAgentConfig, usePresets, useReadyProviders } from "./data.ts";
import { AccessGroup, FollowUpGroup, SubagentGroup } from "./Policies.tsx";
import { Calm, Cards, Group, Loading, Problem, parts, Row, Rows, SectionHead } from "./parts.tsx";
import { RolePicker } from "./RolePicker.tsx";
import { RemovePreset, SavePreset } from "./SavePreset.tsx";
import { type Scope, useConfigWrite } from "./useConfigWrite.ts";

/** Everything the Agents controls need, for one project and one scope. */
export function useAgents(projectId: ProjectId, scope: Scope) {
  const config = useAgentConfig(projectId);
  const presets = usePresets();
  const writer = useConfigWrite(projectId, config, scope);
  const providers = useReadyProviders();
  const models = useModels(providers.map((p) => p.id));
  const presetNames = useMemo(
    () => new Map((presets.data?.presets ?? []).map((p) => [p.id, p.label])),
    [presets.data],
  );
  const layer: AgentSettingsLayer | null | undefined =
    scope === "project"
      ? (config.data?.file.settings as AgentSettingsLayer | undefined)
      : (config.data?.personal.layer as AgentSettingsLayer | null | undefined);
  return { config, presets, writer, providers, models, presetNames, layer };
}

type Model = ReturnType<typeof useAgents>;

export function PresetGroup({ m }: { m: Model }) {
  const resolved = m.config.data?.resolved;
  const list = m.presets.data?.presets ?? [];
  const overrides = overridesInLayer(m.layer);
  const chosen = resolved?.preset?.id;
  const userPreset = list.find((p) => p.id === chosen && !p.builtin);
  return (
    <Group
      title="How agents work here"
      meta={resolved && <SavePreset effective={resolved.effective} onSaved={m.presets.refresh} />}
    >
      {m.presets.error && <Problem text={m.presets.error} retry={m.presets.refresh} />}
      <Cards
        label="Preset"
        value={chosen}
        disabled={m.writer.disabled}
        options={list.map((p) => ({
          value: p.id,
          title: p.label,
          desc: p.description || "Your own preset.",
          tag: p.builtin ? undefined : "Yours",
        }))}
        onChange={(preset) => void m.writer.write({ preset })}
      />
      <p className={parts.src}>
        {chosen ? (
          <button
            type="button"
            className={parts.linkBtn}
            disabled={m.writer.disabled}
            onClick={() => void m.writer.write({ preset: null })}
          >
            Use no preset
          </button>
        ) : (
          <span>No preset: Mythra's defaults, then the settings below.</span>
        )}
        {overrides.length > 0 && (
          <>
            <span>
              · {overrides.length === 1 ? "1 setting" : `${overrides.length} settings`} below
              {" win over the preset"}
            </span>
            <button
              type="button"
              className={parts.linkBtn}
              disabled={m.writer.disabled}
              onClick={() => void m.writer.write(clearPaths(overrides))}
            >
              Use the preset's values
            </button>
          </>
        )}
        {userPreset && <RemovePreset id={userPreset.id} onRemoved={m.presets.refresh} />}
      </p>
      <p className={parts.src}>
        A preset sets what new threads start with: access, model and effort. Threads you already
        have keep theirs. Its limits on sub-agents and follow-ups count in every thread here from
        now on.
      </p>
    </Group>
  );
}

export function RolesGroup({ m, only }: { m: Model; only?: readonly AgentRole[] }) {
  const resolved = m.config.data?.resolved;
  if (!resolved) return null;
  const roles = only ? ROLES.filter((r) => only.includes(r.id)) : ROLES;
  const write = (role: AgentRole, change: Record<string, string | null>) =>
    void m.writer.write({ roles: { [role]: change } } as Patch);
  return (
    <Group title="Roles">
      <Rows>
        {roles.map((r) => {
          const value = resolved.effective.roles[r.id] ?? {};
          const own = m.layer?.roles?.[r.id];
          const origin = originLabel(resolved, `roles.${r.id}.model`, m.presetNames);
          return (
            <Row
              key={r.id}
              title={r.label}
              desc={origin && origin !== "Default" ? `${r.desc} · ${origin}` : r.desc}
            >
              <RolePicker
                label={r.label}
                value={value}
                own={Boolean(own?.provider || own?.model)}
                providers={m.providers}
                models={m.models}
                inheritLabel={r.id === "main" ? "Your default model" : "Same as Threads"}
                disabled={m.writer.disabled}
                onChange={(c) => write(r.id, c as Record<string, string | null>)}
              />
            </Row>
          );
        })}
      </Rows>
      {!m.providers.length && (
        <Calm>No provider is ready yet, so there are no models to pick.</Calm>
      )}
    </Group>
  );
}

const SCOPES = [
  { value: "project", label: "Everyone on the project" },
  { value: "personal", label: "Only me" },
] as const;

export function AgentsSection({ projectId }: { projectId: ProjectId }) {
  const [scope, setScope] = useState<Scope>("project");
  const m = useAgents(projectId, scope);
  const canPersonal = useCanCall("projectConfig.setPersonal");
  const data = m.config.data;
  const props = data && {
    effective: data.resolved.effective,
    resolved: data.resolved,
    presetNames: m.presetNames,
    write: (p: Patch) => void m.writer.write(p),
    allow: (access: AccessLevel) => void m.writer.write({ access }, "personal"),
    allowDisabled: m.writer.pending || !canPersonal,
    disabled: m.writer.disabled,
  };
  const personalCount = overridesInLayer(data?.personal.layer as AgentSettingsLayer | null).length;
  return (
    <>
      <SectionHead
        title="Agents"
        sub="Which model does what in this project, and what agents may do without asking."
      />
      <Group>
        <Rows>
          <Row
            title="Changes apply to"
            desc={
              scope === "project"
                ? "Saved in .mythra/project.json, shared with everyone who works on the repo."
                : "Saved on this PC for you only. It wins over the project's settings."
            }
          >
            <div className={parts.scope}>
              <Segmented
                label="Changes apply to"
                options={SCOPES}
                value={scope}
                onChange={setScope}
              />
            </div>
          </Row>
        </Rows>
        {m.writer.error && <Problem text={m.writer.error} />}
        {data?.file.newer && (
          <Calm>
            A newer Mythra wrote this project's settings. They apply, but can't be changed here.
          </Calm>
        )}
        {data?.file.status === "unreadable" && (
          <Problem text=".mythra/project.json can't be read, so Mythra's defaults apply." />
        )}
      </Group>
      {m.config.error && <Problem text={m.config.error} retry={m.config.refresh} />}
      {!data && !m.config.error && <Loading />}
      {data && props && (
        <>
          <PresetGroup m={m} />
          <RolesGroup m={m} />
          <AccessGroup {...props} />
          <SubagentGroup {...props} />
          <FollowUpGroup {...props} />
          <p className={parts.src}>
            <span>
              Shared with the repo in <span className={parts.mono}>.mythra/project.json</span>
            </span>
            {personalCount > 0 && (
              <>
                <span>
                  · {personalCount === 1 ? "1 setting" : `${personalCount} settings`} only for you
                  on this PC
                </span>
                <button
                  type="button"
                  className={parts.linkBtn}
                  disabled={m.writer.pending}
                  onClick={() => void m.writer.clearPersonal()}
                >
                  Clear mine
                </button>
              </>
            )}
          </p>
        </>
      )}
    </>
  );
}
