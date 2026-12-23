// "What this agent sees" (M3.6): the runner records what a provider session was given when it
// opened (session-record.ts); `thread.agentContext` sets that record against what the next run
// would get now. The record lives in the thread's actor (memory only): after an engine restart
// there is no session until the next run, and the query shows what that run will get.
import type {
  AgentContext,
  AgentContextBindingField,
  AgentContextChange,
  ThreadId,
} from "@mythra/protocol";
import { guidanceBlock, readGuidance } from "../delegation/guidance.ts";
import { sessionProfile } from "../delegation/profile.ts";
import { sessionPlan } from "./account-session.ts";
import type { EngineCore } from "./core.ts";
import { notFound } from "./errors.ts";
import type { ActorIo } from "./io.ts";
import { recordSession, type SessionRecord, sessionContext } from "./session-record.ts";
import { loadView, type ThreadView, workDir } from "./view.ts";

/** What a session opened now would get (no credential minted, nothing written). */
async function nextRecord(core: EngineCore, v: ThreadView): Promise<SessionRecord> {
  const io = { store: core.store, ports: core.ports } as ActorIo;
  const cwd = workDir(v);
  const generation = (v.thread.providerSession?.runtimeGeneration ?? 0) + 1;
  const [context, profile, guidance] = await Promise.all([
    sessionContext(io, v, cwd, () => {}),
    sessionProfile(io, v, generation),
    readGuidance(core.store),
  ]);
  const tools = core.ports.agentTools?.preview?.(profile) ?? null;
  return recordSession({
    at: new Date(core.ports.clock.now()).toISOString(),
    generation,
    resumed: !!sessionPlan(v.thread, v.thread.binding).resume,
    view: v,
    cwd,
    profile,
    context,
    tools,
    guidance: guidanceBlock(guidance, profile),
  });
}

function compare<T>(
  then: readonly T[],
  now: readonly T[],
  key: (x: T) => string,
  same: (a: T, b: T) => boolean,
): (T & { change: AgentContextChange })[] {
  const byKey = new Map(now.map((x) => [key(x), x]));
  const thenKeys = new Set(then.map(key));
  const out: (T & { change: AgentContextChange })[] = then.map((x) => {
    const n = byKey.get(key(x));
    const change: AgentContextChange = !n ? "removed" : same(x, n) ? "same" : "changed";
    return { ...x, change };
  });
  for (const x of now) if (!thenKeys.has(key(x))) out.push({ ...x, change: "added" });
  // Removed layers last, so the list reads in the order the provider gets them.
  return [
    ...out.filter((x) => x.change !== "removed"),
    ...out.filter((x) => x.change === "removed"),
  ];
}

const BINDING_FIELDS = [
  "provider",
  "model",
  "effort",
  "permissionMode",
  "accessLevel",
  "isolated",
] as const satisfies readonly AgentContextBindingField[];

export async function agentContext(
  core: EngineCore,
  p: { threadId: ThreadId },
): Promise<AgentContext> {
  const loaded = await loadView(core.store, p.threadId);
  if (!loaded) throw notFound("thread", p.threadId);
  const v = loaded.view;
  const recorded = core.peekActor(p.threadId)?.runner.session ?? null;
  const next = await nextRecord(core, v);
  const then = recorded?.record ?? next;
  const skillKey = (s: { name: string; path: string }) => `${s.name}\n${s.path}`;
  // The picker's switch shows the setting the next run gets; `visibility` stays the session's.
  const nextDisabled = new Map(next.skills.map((s) => [skillKey(s), s.disabled]));
  const bindingChanges: AgentContextBindingField[] = BINDING_FIELDS.filter(
    (f) => then.binding[f] !== next.binding[f],
  );
  if (then.cwd !== next.cwd) bindingChanges.push("cwd");
  const session = v.thread.providerSession;
  const idle = session?.runtimeGeneration === then.generation ? session.idleClosedAt : undefined;
  const b = then.binding;
  return {
    threadId: v.thread.id,
    session: recorded
      ? {
          live: recorded.live,
          openedAt: then.openedAt,
          generation: then.generation,
          resumed: then.resumed,
          ...(idle ? { idleClosedAt: idle } : {}),
        }
      : null,
    provider: b.provider,
    model: b.model,
    effort: b.effort,
    permissionMode: b.permissionMode,
    accessLevel: b.accessLevel,
    isolated: b.isolated,
    cwd: then.cwd,
    bindingChanges,
    layers: compare(
      then.layers,
      next.layers,
      (l) => l.id,
      (a, c) => a.digest === c.digest,
    ),
    skills: compare(
      then.skills,
      next.skills,
      skillKey,
      (a, c) => a.visibility === c.visibility && a.disabled === c.disabled,
    ).map((s) => ({ ...s, disabled: nextDisabled.get(skillKey(s)) ?? s.disabled })),
    mcpServers: compare(
      then.mcpServers,
      next.mcpServers,
      (s) => s.name,
      (a, c) => a.url === c.url && (a.alwaysLoad ?? []).join() === (c.alwaysLoad ?? []).join(),
    ).map((s) => ({
      name: s.name,
      url: s.url,
      origin: "mythra" as const,
      alwaysLoad: s.alwaysLoad ?? [],
      change: s.change,
    })),
    injectedBytes: then.injectedBytes,
    problems: then.problems,
  };
}
