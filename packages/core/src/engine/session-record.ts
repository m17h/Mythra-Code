// The record of what a provider session was handed when it opened (M3.6). The runner keeps it in
// memory; `thread.agentContext` (agent-context.ts) compares it with what the next run would get.
import { createHash } from "node:crypto";
import type { AgentContextLayer, Binding } from "@mythra/protocol";
import type { ActorIo } from "./io.ts";
import type { AgentSessionProfile, AgentToolsPreview, SessionContext } from "./ports.ts";
import type { ThreadView } from "./view.ts";

export type Layer = Omit<AgentContextLayer, "change">;

/** Everything a session was handed at open, minus credentials. */
export interface SessionRecord {
  openedAt: string;
  generation: number;
  resumed: boolean;
  binding: Binding;
  cwd: string;
  profile: AgentSessionProfile;
  layers: Layer[];
  skills: NonNullable<SessionContext["skills"]>;
  mcpServers: AgentToolsPreview["mcpServers"];
  injectedBytes: number;
  problems: NonNullable<SessionContext["problems"]>;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function engineBlock(
  id: string,
  kind: Layer["kind"],
  source: Layer["source"],
  text: string,
): Layer {
  return {
    id,
    kind,
    source,
    origin: "injected",
    bytes: new TextEncoder().encode(text).length,
    digest: sha256(text),
    truncated: false,
    text,
  };
}

/**
 * The layers in the order the session's instructions get them: Relay's (native files, injected
 * files, the skills index), then Mythra's tool instructions, then the sub-agent guidance.
 */
export function sessionLayers(
  context: SessionContext | null,
  tools: Pick<AgentToolsPreview, "instructions"> | null,
  guidance: string | null,
): Layer[] {
  const layers = [...(context?.layers ?? [])];
  const toolText = tools?.instructions.join("\n\n") ?? "";
  if (toolText) {
    layers.push(engineBlock("mythra:agent-tools", "agentTools", { type: "mythra" }, toolText));
  }
  if (guidance) {
    const source = { type: "setting", setting: "subagentGuidance" } as const;
    layers.push(engineBlock("mythra:subagent-guidance", "subagentGuidance", source, guidance));
  }
  return layers;
}

export function recordSession(o: {
  at: string;
  generation: number;
  resumed: boolean;
  view: ThreadView;
  cwd: string;
  profile: AgentSessionProfile;
  context: SessionContext | null;
  tools: AgentToolsPreview | null;
  guidance: string | null;
}): SessionRecord {
  const layers = sessionLayers(o.context, o.tools, o.guidance);
  return {
    openedAt: o.at,
    generation: o.generation,
    resumed: o.resumed,
    binding: o.view.thread.binding,
    cwd: o.cwd,
    profile: o.profile,
    layers,
    skills: o.context?.skills ?? [],
    mcpServers: (o.tools?.mcpServers ?? []).map(({ name, url, toolTimeoutSec, alwaysLoad }) => ({
      name,
      url,
      ...(toolTimeoutSec ? { toolTimeoutSec } : {}),
      ...(alwaysLoad ? { alwaysLoad } : {}),
    })),
    injectedBytes: layers.reduce((n, l) => n + (l.origin === "injected" ? l.bytes : 0), 0),
    problems: o.context?.problems ?? [],
  };
}

/** What the engine injects (Relay); a failure to resolve it never blocks the turn. */
export async function sessionContext(
  io: Pick<ActorIo, "ports">,
  v: ThreadView,
  cwd: string,
  log: (message: string, err?: unknown) => void,
): Promise<SessionContext | null> {
  const relay = io.ports.features.relay;
  if (!relay.sessionContext) return null;
  const b = v.thread.binding;
  try {
    return await relay.sessionContext.call(relay, {
      provider: b.provider,
      cwd,
      isolated: b.isolated,
      projectId: v.project.id,
      projectPath: v.project.path,
    });
  } catch (err) {
    log("resolving the injected context failed", err);
    return null;
  }
}
