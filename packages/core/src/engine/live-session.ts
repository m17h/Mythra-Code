// A thread's live provider session: what its next turn needs, and opening (or resuming) one that
// gives it. The runner keeps it and decides when it's reused or let go.
import { type Binding, MAIN_ACCOUNT, type ProviderId } from "@mythra/protocol";
import type { TokenUsage } from "@mythra/provider-kit";
import { guidanceBlock, readGuidance } from "../delegation/guidance.ts";
import { sessionProfile } from "../delegation/profile.ts";
import { sessionPlan } from "./account-session.ts";
import { ensureChatFolder } from "./chats.ts";
import type { ActorIo } from "./io.ts";
import type { AgentSessionTools, OpenedSession } from "./ports.ts";
import { recordSession, type SessionRecord, sessionContext } from "./session-record.ts";
import { iso } from "./support.ts";
import { type ThreadView, workDir } from "./view.ts";

export interface LiveSession {
  /** What the session was opened for; empty once it mustn't be used for another turn. */
  key: string;
  provider: ProviderId;
  /** The sign-in it runs on. */
  account: string;
  generation: number;
  /** The mode it was opened in: what the user allows in it counts for that one only. */
  permissionMode: string;
  opened: OpenedSession;
  closed: boolean;
  usage: TokenUsage | null;
  /** Its `/mcp` tools and their credential; null without them, and once the session ended. */
  tools: AgentSessionTools | null;
}

export function endSession(live: LiveSession): void {
  live.closed = true;
  live.tools?.release();
  live.tools = null;
}

interface Wanted {
  key: string;
  binding: Binding;
  cwd: string;
  context: Awaited<ReturnType<typeof sessionContext>>;
  guidance: Awaited<ReturnType<typeof readGuidance>>;
}

/**
 * What the next turn's session is opened with. A live one is reused when its `key` is the same: the
 * binding, folder, injected context and sub-agent guidance all match. A Relay folder change or new
 * guidance thus reaches a thread on its next turn, never a running one. The binding is the turn's
 * own, captured when it was sent: a billing or sign-in switched since then opens a session that
 * bills the new one (decisions/0011), never reuses one that bills the old.
 */
export async function wantedSession(
  io: ActorIo,
  v: ThreadView,
  log: (message: string, err?: unknown) => void,
): Promise<Wanted> {
  const b = v.activeTurn?.binding ?? v.thread.binding;
  const cwd = workDir(v);
  await ensureChatFolder(v.project, cwd);
  const context = await sessionContext(io, v, cwd, log);
  const guidance = await readGuidance(io.store);
  const key = JSON.stringify([
    b.provider,
    b.model,
    b.effort,
    b.permissionMode,
    b.billing,
    b.authFingerprint,
    b.account ?? null,
    cwd,
    context?.digest ?? null,
    guidance,
  ]);
  return { key, binding: b, cwd, context, guidance };
}

/** Opens (or resumes) it. Closed again, with an error, when the engine halted meanwhile. */
export async function openSession(
  io: ActorIo,
  v: ThreadView,
  { key, binding: b, cwd, context, guidance }: Wanted,
  on: {
    halted(): boolean;
    /** The provider did something no turn asked for. */
    active(): void;
  },
): Promise<{ live: LiveSession; record: SessionRecord }> {
  const generation = (v.thread.providerSession?.runtimeGeneration ?? 0) + 1;
  const holder: { live: LiveSession | null; usage: TokenUsage | null } = {
    live: null,
    usage: null,
  };
  // A session resumes only on its own provider and account, unless the user carried it over
  // to another account (M3.38).
  const { resume, carry, briefing, sessionGrants } = sessionPlan(v.thread, b);
  const profile = await sessionProfile(io, v, generation);
  const tools = io.ports.agentTools?.sessionOpening(profile) ?? null;
  // Only a session that can delegate gets the guidance (M3.24); a child at the limit can't.
  const steer = guidanceBlock(guidance, profile);
  const instructions = [
    ...(context?.instructions ?? []),
    ...(tools?.instructions ?? []),
    ...(steer ? [steer] : []),
  ];
  let opened: OpenedSession;
  try {
    opened = await io.ports.providers.open({
      threadId: v.thread.id,
      provider: b.provider,
      model: b.model,
      effort: b.effort,
      permissionMode: b.permissionMode,
      ...(b.billing === "subscription" || b.billing === "apiKey" ? { billing: b.billing } : {}),
      cwd,
      generation,
      ...(resume ? { resumeSessionId: resume } : {}),
      ...(b.account ? { account: b.account } : {}),
      ...(carry ? { carry } : {}),
      ...(briefing ? { briefing } : {}),
      ...(sessionGrants ? { sessionGrants } : {}),
      ...(instructions.length ? { instructions } : {}),
      ...(context?.skillRoots.length ? { skillRoots: context.skillRoots } : {}),
      ...(tools ? { mcpServers: tools.mcpServers } : {}),
      onSessionEvent: (e) => {
        if (e.type === "exited" && holder.live) endSession(holder.live);
        if (e.type === "unsolicited") on.active();
        // What a resumed session had used before: earlier turns are billed already.
        if (resume && e.type === "unsolicited" && e.event.type === "usage") {
          if (holder.live) holder.live.usage ??= e.event.usage;
          else holder.usage = e.event.usage;
        }
      },
    });
  } catch (err) {
    tools?.release();
    throw err;
  }
  if (on.halted()) {
    tools?.release();
    await opened.session.close().catch(() => {});
    throw new Error("engine halted");
  }
  const record = recordSession({
    at: iso(io.ports.clock.now()),
    generation,
    resumed: !!opened.resumed || opened.carried === "transcript",
    view: v,
    cwd,
    profile,
    context,
    tools,
    guidance: steer,
  });
  const live: LiveSession = {
    key,
    provider: b.provider,
    account: b.account ?? MAIN_ACCOUNT,
    generation,
    permissionMode: b.permissionMode,
    opened,
    closed: false,
    usage: holder.usage,
    tools,
  };
  holder.live = live;
  return { live, record };
}
