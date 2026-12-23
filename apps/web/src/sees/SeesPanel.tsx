// "What this agent sees" (PLAN.md §3, M3.6; product.md §2.18): exactly what this thread's agent was
// given when its session started, as the engine recorded it, with each layer's source and a note
// where the source changed since. The panel shows what the engine reports and infers nothing.
import { selectRelayStatus } from "@mythra/client";
import type { AgentContext, ProjectId, ThreadId } from "@mythra/protocol";
import { useEffect } from "react";
import { ACCESS, accessSub, agentName } from "../composer/binding.ts";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { useModels } from "../composer/useModels.ts";
import { useCommand } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { dayAndTime } from "../locale.ts";
import { useSettingsNav } from "../routes/nav.ts";
import { Button } from "../ui/Button.tsx";
import { LayerRow, McpRow, Section } from "./Layers.tsx";
import { bytes, clockTime, shortPath } from "./labels.ts";
import styles from "./Sees.module.css";
import { SkillPicker } from "./SkillPicker.tsx";
import { useAgentContext } from "./useAgentContext.ts";

const FILE_KINDS = new Set(["globalInstructions", "projectInstructions", "localInstructions"]);

function sessionMeta(c: AgentContext): string {
  if (!c.session) return "Not started yet · what the next run gets";
  if (c.session.idleClosedAt) return "Closed while idle · your next message resumes it";
  const at = clockTime(c.session.openedAt);
  const how = c.session.resumed ? "resumed" : "started";
  return c.session.live ? `Session ${how} ${at}` : `Session from ${at} has ended`;
}

function changed(c: AgentContext): boolean {
  return (
    c.bindingChanges.length > 0 ||
    [...c.layers, ...c.skills, ...c.mcpServers].some((x) => x.change !== "same")
  );
}

export function SeesPanel({
  threadId,
  projectId,
  open,
}: {
  threadId: ThreadId;
  projectId: ProjectId;
  open: boolean;
}) {
  const { state, reload } = useAgentContext(threadId, open);
  if (state.status === "loading") {
    return (
      <div className={styles.panel}>
        <Head meta="Reading…" />
        <p className={styles.none}>Asking the engine what this agent was given…</p>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className={styles.panel}>
        <Head />
        <p className={styles.problem}>Couldn't read it: {state.message}</p>
        <div className={styles.foot}>
          <Button size="sm" onClick={() => void reload()}>
            Try again
          </Button>
        </div>
      </div>
    );
  }
  return <Body context={state.context} projectId={projectId} reload={reload} />;
}

function Head({ meta }: { meta?: string }) {
  return (
    <div className={styles.head}>
      <span>What this agent sees</span>
      {meta && <span className={styles.meta}>{meta}</span>}
    </div>
  );
}

function Body({
  context: c,
  projectId,
  reload,
}: {
  context: AgentContext;
  projectId: ProjectId;
  reload: () => Promise<void>;
}) {
  const settings = useSettingsNav();
  const provider = useSelector((s) => s.entities.provider.get(c.provider));
  const name = providerName(provider ?? { id: c.provider });
  const models = useModels([String(c.provider)]);
  const model = agentName(models.get(String(c.provider)), c.model);
  const mode = provider?.capabilities.permissionModes.find((m) => m.id === c.permissionMode);
  const accessNote = accessSub({ level: c.accessLevel, enforcement: mode?.enforcement });
  const files = c.layers.filter((l) => FILE_KINDS.has(l.kind));
  const added = c.layers.filter((l) => !FILE_KINDS.has(l.kind));
  const moved = (f: AgentContext["bindingChanges"][number]) =>
    c.bindingChanges.includes(f) ? (
      <span className={styles.changeTag}>changed · next run</span>
    ) : null;
  return (
    <div className={styles.panel}>
      <Head meta={sessionMeta(c)} />
      {changed(c) && (
        <p className={styles.notice}>
          Some of this changed since the session started. Changes apply on the next run.
        </p>
      )}
      {c.problems.length > 0 && (
        <ul className={styles.problems}>
          {c.problems.map((p) => (
            <li key={`${p.kind}:${p.detail}`}>{p.detail}</li>
          ))}
        </ul>
      )}
      <dl className={styles.facts}>
        <dt>Model</dt>
        <dd className={styles.model}>
          <ProviderLogo provider={provider ?? { id: c.provider }} size={12} />
          <span>
            {name} · {model}
            {c.effort ? ` · ${c.effort} effort` : ""} {moved("model") ?? moved("effort")}
          </span>
        </dd>
        <dt>Access</dt>
        <dd>
          {ACCESS[c.accessLevel].label}
          {accessNote ? `, ${accessNote}` : ""} {moved("accessLevel") ?? moved("permissionMode")}
        </dd>
        <dt>Works in</dt>
        <dd>
          <span className={styles.path} title={c.cwd}>
            {shortPath(c.cwd, 2)}
          </span>{" "}
          {moved("cwd")}
        </dd>
        <dt>Setup</dt>
        <dd>
          {c.isolated
            ? `Isolated: none of your own ${name} settings`
            : `Your own ${name} settings and folders`}{" "}
          {moved("isolated")}
        </dd>
      </dl>

      <Section title="Instructions" meta={files.length ? `${files.length} files` : undefined}>
        {files.length === 0 && (
          <p className={styles.none}>
            No instruction files. AGENTS.md or CLAUDE.md would show here.
          </p>
        )}
        {files.map((l) => (
          <LayerRow key={l.id} layer={l} provider={name} />
        ))}
      </Section>

      <Section title="Mythra adds" meta={`${bytes(c.injectedBytes)} sent`}>
        {added.length === 0 && (
          <p className={styles.none}>Nothing. The agent runs as {name} alone.</p>
        )}
        {added.map((l) => (
          <LayerRow
            key={l.id}
            layer={l}
            provider={name}
            action={
              l.kind === "subagentGuidance" ? (
                <Button size="sm" variant="ghost" onClick={() => settings.open("subagents")}>
                  Edit
                </Button>
              ) : undefined
            }
          />
        ))}
      </Section>

      <SkillPicker
        skills={c.skills}
        projectId={projectId}
        provider={name}
        onChanged={() => void reload()}
      />

      <Section title="MCP servers">
        {c.mcpServers.length === 0 && (
          <p className={styles.none}>Mythra adds none to this session.</p>
        )}
        {c.mcpServers.map((s) => (
          <McpRow key={s.name} server={s} provider={name} isolated={c.isolated} />
        ))}
      </Section>

      <RelaySection onSynced={() => void reload()} />
    </div>
  );
}

/** Relay's status, each part on its own (PLAN.md §3); Sync now runs the helper only on click. */
function RelaySection({ onSynced }: { onSynced: () => void }) {
  const client = useClient();
  useEffect(() => client.subscribe("relay").unsubscribe, [client]);
  const relay = useSelector(selectRelayStatus);
  const sync = useCommand("relay.syncNow");
  if (!relay) return null;
  const last = relay.lastSync
    ? `last sync ${dayAndTime(new Date(relay.lastSync.at))}`
    : "never synced";
  return (
    <Section title="Agent Relay">
      <div className={styles.relay}>
        <span>{relay.configured ? "Set up" : "Not set up"}</span>
        <span>{relay.helperPresent ? "helper present" : "no helper"}</span>
        <span>{relay.deployedSkills} skills deployed</span>
        <span>{last}</span>
      </div>
      {relay.errors.map((e) => (
        <p key={e} className={styles.problem}>
          {e}
        </p>
      ))}
      {sync.error && <p className={styles.problem}>{sync.error}</p>}
      {relay.configured && (
        <div className={styles.foot}>
          <Button
            size="sm"
            busy={sync.pending}
            disabled={sync.disabled || !relay.helperPresent}
            onClick={async () => {
              if (await sync.run({})) onSynced();
            }}
          >
            Sync now
          </Button>
        </div>
      )}
    </Section>
  );
}
