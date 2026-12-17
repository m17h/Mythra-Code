import { useEffect, useRef, type ReactNode } from "react";
import { ArrowUpRight, Blocks, Check, ChevronRight, CircleStop, Info, UsersRound } from "lucide-react";
import type { SettingsSection } from "../../types";
import type { AgentRecord, McpView, SkillView } from "../StudioDock";
import { isActiveAgentRecord, subAgentStatusLabel, workerStatusFromAgentRecord } from "../../lib/subAgentActivity";
import { mcpServerConnected, mcpStatusLabel } from "../../lib/statusLabels";
import { modelLabel } from "../../lib/turnMeta";
import type { StudioSection } from "../../lib/studioTabs";
import { InfoPopover } from "../InfoPopover";
import { Switch } from "../Switch";
import { Button, IconButton, PixelStatus, type PixelState } from "../ui";
import { Empty, SectionHeading, ToolToolbar } from "./ToolFrame";

/** Display names for the model ids runs report, e.g. gpt-5.6-sol-mini → GPT-5.6 Sol Mini (the transcript's own labels). */
export function friendlyModelName(model: string): string {
  return modelLabel(model) ?? model;
}

const PIXEL_FOR_STATUS: Record<string, PixelState> = {
  working: "working", starting: "starting", completed: "done", cancelled: "stopped", failed: "failed", idle: "paused", unknown: "unknown",
};

/** "1 working · 2 done", only once there is something to count. */
export function agentSummary(agents: AgentRecord[]): string {
  const active = agents.filter((agent) => isActiveAgentRecord(agent.status)).length;
  const done = agents.filter((agent) => workerStatusFromAgentRecord(agent.status) === "completed").length;
  const parts = [active && `${active} working`, done && `${done} done`].filter(Boolean);
  return parts.length ? parts.join(" · ") : `${agents.length} sub-agent${agents.length === 1 ? "" : "s"}`;
}

function providerName(agent: AgentRecord): string {
  return agent.provider === "claude" ? "Claude" : "OpenAI";
}

/** One sub-agent: status mark, task, friendly model, and its actions. */
function SubAgentRow({ agent, onOpen, onStop, onAccept, detail }: {
  agent: AgentRecord;
  onOpen: (id: string) => void;
  onStop: (id: string) => void;
  onAccept?: (id: string) => void;
  detail?: ReactNode;
}) {
  const status = workerStatusFromAgentRecord(agent.status);
  const active = isActiveAgentRecord(agent.status);
  const model = agent.model ? friendlyModelName(agent.model) : agent.runtime ? providerName(agent) : "";
  const provenance = agent.model
    ? `${agent.modelSource === "configured" ? "Configured model" : "Reported model"}: ${agent.model}${agent.requestedModel ? ` · requested ${agent.requestedModel}` : ""} · ${agent.id.slice(0, 8)}`
    : `The provider chooses the model · ${agent.id.slice(0, 8)}`;
  const hasDetail = Boolean(agent.task || agent.progress || agent.result || detail);
  const name = agent.prompt || "Delegated task";
  // 06 B.7 #110: "Working · GPT-5.6 Sol · OpenAI" — status first, raw ids only in the tooltip.
  const meta = `${subAgentStatusLabel(status)}${model ? ` · ${model}` : ""}${agent.model ? ` · ${providerName(agent)}` : ""}`;
  return <li className={`subagent-row status-${status}`}>
    <PixelStatus className="subagent-row-mark" state={PIXEL_FOR_STATUS[status] ?? "unknown"} size="sm" label={subAgentStatusLabel(status)} />
    <div className="subagent-row-copy">
      {hasDetail ? (
        <details>
          {/* The meta line sits in the summary, so it shows while the row is closed. */}
          <summary title={name}>
            <span className="subagent-row-line"><span className="subagent-row-title">{name}</span><ChevronRight size={12} aria-hidden="true" className="lm-chevron" /></span>
            <span className="subagent-row-meta" title={provenance}>{meta}</span>
          </summary>
          <div className="subagent-row-detail">
            {agent.task && <div><small>Assigned task</small><p>{agent.task}</p></div>}
            {agent.progress && <div><small>Latest reported progress</small><p>{agent.progress}</p></div>}
            {agent.result && <div><small>Reported result</small><p>{agent.result}</p></div>}
            {agent.runtime && <div><small>Model</small><p>{provenance}</p></div>}
            {detail}
          </div>
        </details>
      ) : <>
        <span className="subagent-row-title" title={name}>{name}</span>
        <span className="subagent-row-meta" title={provenance}>{meta}</span>
      </>}
    </div>
    <div className="subagent-row-actions">
      {agent.canStop !== false && agent.runtime !== "claude" && active && <IconButton size="sm" className="danger" icon={CircleStop} label={`Stop sub-agent ${agent.id.slice(0, 8)}`} onClick={() => onStop(agent.id)} />}
      {agent.canAccept && onAccept && <IconButton size="sm" icon={Check} label={`Sign off sub-agent ${agent.id.slice(0, 8)}`} onClick={() => onAccept(agent.id)} />}
      {agent.canOpen !== false && agent.runtime !== "claude" && <IconButton size="sm" icon={ArrowUpRight} label="Open its conversation" onClick={() => onOpen(agent.id)} />}
    </div>
  </li>;
}

export type AgentsPanelProps = {
  agents: AgentRecord[];
  onOpenAgent: (id: string) => void;
  onStopAgent: (id: string) => void;
  onOpenSettings?: (section: SettingsSection, row?: string) => void;
  /** Sign off a finished worker. Only offered where the agent's record allows it. */
  onAcceptAgent?: (id: string) => void;
  /** Extra detail for one worker, shown with its task and progress. */
  agentDetail?: (id: string) => ReactNode;
  /** @deprecated Agents closes with the panel. */
  onClose?: () => void;
  /** @deprecated The machine shows in the Agents toolbar. */
  subtitle?: string;
};

/** Agents › Sub-agents: every worker this thread handed work to. */
export function AgentsPanel(props: AgentsPanelProps) {
  const settings = props.onOpenSettings;
  return <section className="agents-section" data-agents-section="subagents" aria-labelledby="agents-subagents-heading">
    <SectionHeading id="agents-subagents-heading" action={settings ? <Button variant="ghost" size="sm" onClick={() => settings("agents")}>Defaults</Button> : undefined}>
      Sub-agents{props.agents.length > 0 && <span className="tool-section-count" role="status"> · {agentSummary(props.agents)}</span>}
    </SectionHeading>
    {props.agents.length
      ? <ul className="subagent-list">{props.agents.map((agent) => <SubAgentRow key={agent.id} agent={agent} onOpen={props.onOpenAgent} onStop={props.onStopAgent} onAccept={props.onAcceptAgent} detail={props.agentDetail?.(agent.id)} />)}</ul>
      : <Empty compact icon={UsersRound} title="No sub-agents in this thread" text="They appear when the agent hands off part of the work." />}
  </section>;
}

/** Agents › Skills & MCP: what this thread can call, with a link to manage it in Settings. */
export function CapabilitiesSummary({ skills, mcpServers, onToggleSkill, onConnectMcp, onOpenSettings, readOnlyReason }: {
  skills: SkillView[];
  mcpServers: McpView[];
  onToggleSkill?: (path: string) => void;
  onConnectMcp?: (server: McpView) => void;
  onOpenSettings?: (section: SettingsSection, row?: string) => void;
  /** Set where switches can't change anything (another device's view). */
  readOnlyReason?: string;
}) {
  return <section className="agents-section" data-agents-section="capabilities" aria-labelledby="agents-capabilities-heading">
    <SectionHeading
      id="agents-capabilities-heading"
      action={<span className="tool-section-actions">
        <InfoPopover label="About access" className="dock-note-info" triggerClassName="dock-note-info-trigger" trigger={<Info size={14} aria-hidden="true" />}>
          MCP servers and skills follow this thread&rsquo;s access setting. Annotated destructive MCP actions still ask for approval.
        </InfoPopover>
        {onOpenSettings && <Button variant="ghost" size="sm" onClick={() => onOpenSettings("skills")}>Settings</Button>}
      </span>}
    >Skills &amp; MCP <span className="tool-section-count">· app-wide</span></SectionHeading>
    {skills.length === 0 && mcpServers.length === 0
      ? <Empty compact icon={Blocks} title="No skills or MCP servers" text="Add skills and MCP servers in Settings › Skills & MCP." action={onOpenSettings ? { label: "Open Skills & MCP", onClick: () => onOpenSettings("skills") } : undefined} />
      : <ul className="capability-list">
        {skills.map((skill) => <li key={`${skill.name}-${skill.path}`} className={`capability-row${skill.enabled === false ? " off" : ""}`}>
          <span className="capability-copy">
            <span className="capability-name">@{skill.name}</span>
            <span className="capability-detail" title={skill.description || skill.path}>{skill.description || "Reusable workflow"}</span>
          </span>
          {onToggleSkill
            ? <Switch size="sm" checked={skill.enabled !== false} onChange={() => onToggleSkill(skill.path)} title={skill.enabled === false ? "Off in every project. Turn on to let the agent use it." : "On in every project. Turn off to hide it from the agent."} label={`@${skill.name}, on in every project`} />
            : <span className="capability-state" title={readOnlyReason}>{skill.enabled === false ? "Off" : "On"}</span>}
        </li>)}
        {mcpServers.map((server) => {
          const connected = mcpServerConnected(server.status);
          return <li key={server.name} className="capability-row mcp">
            <span className={`capability-dot ${connected ? "on" : server.status}`} aria-hidden="true" />
            <span className="capability-copy">
              <span className="capability-name">{server.name}</span>
              <span className="capability-detail">{mcpStatusLabel(server.status)} · {server.tools} tool{server.tools === 1 ? "" : "s"}</span>
            </span>
            {!connected && onConnectMcp && <Button variant="ghost" size="sm" onClick={() => onConnectMcp(server)} aria-label={`Connect ${server.name}`}>Connect</Button>}
          </li>;
        })}
      </ul>}
  </section>;
}

/**
 * The Agents tool: facts about this thread's agent in three sections.
 * A request for a section (⌥⌘8–0, the palette, an old saved tab) scrolls it
 * into view.
 */
export function AgentsTool({ summary, meta, actions, section, sectionNonce, children }: {
  /** A read-only line for the toolbar: the thread's model and access, or the machine. */
  summary?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  section?: StudioSection | null;
  sectionNonce?: number;
  children: ReactNode;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!section || !sectionNonce) return;
    const reveal = () => {
      const body = bodyRef.current;
      const target = body?.querySelector<HTMLElement>(`[data-agents-section="${section}"]`);
      if (!body || !target) return;
      body.scrollTop += target.getBoundingClientRect().top - body.getBoundingClientRect().top;
    };
    // Usage rows load after the tool mounts and push the section down; aim
    // again once they have had a moment to arrive.
    const frame = requestAnimationFrame(reveal);
    const late = window.setTimeout(reveal, 300);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(late); };
  }, [section, sectionNonce]);
  return <>
    <ToolToolbar label="Agents" start={summary ? <span className="tool-toolbar-summary">{summary}</span> : undefined} meta={meta}>{actions}</ToolToolbar>
    <div className="tool-body agents-body" ref={bodyRef}>{children}</div>
  </>;
}
