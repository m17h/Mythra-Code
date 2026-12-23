// What the project surfaces read from the engine. Instructions, agent config, presets and skills
// are queries (no topic pushes them; decisions/0005 leaves that open), so each hook re-reads after
// a write and whenever the connection comes back. Run config, Run find and checks come from the
// `project` topic.
import {
  type CallArgs,
  CallError,
  type CallResult,
  type EntityOf,
  type MythraClient,
  selectConnection,
} from "@mythra/client";
import type { ProjectId, ProviderId, QueryName, ResultOf } from "@mythra/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import { providerName } from "../composer/ProviderLogo.tsx";
import { useClient, useProviders, useSelector } from "../data/hooks.ts";
import { byText } from "../locale.ts";

export interface Query<T> {
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
  refresh: () => void;
}

/** A query read once per connection and again on `refresh()`. `args` null: nothing to read yet. */
export function useEngineQuery<M extends QueryName>(
  method: M,
  args: CallArgs<M> | null,
): Query<CallResult<M>> {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const ready = connection.phase === "ready";
  const key = args === null ? null : JSON.stringify(args);
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{ key: string | null; data?: CallResult<M>; error?: string }>({
    key: null,
  });
  const [loading, setLoading] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `args`; `tick` re-reads
  useEffect(() => {
    if (!ready || key === null) return;
    let live = true;
    setLoading(true);
    client.call(method, JSON.parse(key) as CallArgs<M>).then(
      (data) => {
        if (!live) return;
        setState({ key, data });
        setLoading(false);
      },
      (err: unknown) => {
        if (!live) return;
        // What was read before stays, but only what this same query read.
        setState((s) => ({ ...(s.key === key ? s : {}), key, error: message(err) }));
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [client, connection, ready, method, key, tick]);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const current = state.key === key;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : undefined,
    loading: loading || (ready && key !== null && !current),
    refresh,
  };
}

/** An engine error in words. */
export function message(err: unknown): string {
  if (err instanceof CallError) {
    switch (err.code) {
      case "CAPABILITY_UNSUPPORTED":
        return "This engine build can't do that yet.";
      case "REVISION_CONFLICT":
        return "It changed since you opened it.";
      default:
        return err.message;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

export const isConflict = (err: unknown) =>
  err instanceof CallError && err.code === "REVISION_CONFLICT";

/**
 * The project's agent config. Read strictly typed: a value this build doesn't know (a newer
 * engine's provider id) is still shown, through ProviderLogo's neutral tile.
 */
export function useAgentConfig(projectId: ProjectId | null) {
  const config = useEngineQuery("projectConfig.get", projectId && { projectId }) as Query<
    ResultOf<"projectConfig.get">
  >;
  const { data, refresh } = config;
  const client = useClient();
  const last = lastConfigs(client);
  useEffect(() => {
    if (projectId && data) last.set(projectId, data);
  }, [last, projectId, data]);
  useEffect(() => {
    configReaders.add(refresh);
    return () => void configReaders.delete(refresh);
  }, [refresh]);
  return { ...config, last: data ?? (projectId ? last.get(projectId) : undefined) };
}

type AgentConfig = ResultOf<"projectConfig.get">;
const configs = new WeakMap<MythraClient, Map<ProjectId, AgentConfig>>();

/** Each project's config as this window last read it: a place that opens shows it while it reads again. */
function lastConfigs(client: MythraClient): Map<ProjectId, AgentConfig> {
  const known = configs.get(client) ?? new Map<ProjectId, AgentConfig>();
  configs.set(client, known);
  return known;
}

const configReaders = new Set<() => void>();

/** After a write here: everything on screen that shows an agent config reads it again. */
export function agentConfigChanged(): void {
  for (const refresh of configReaders) refresh();
}

export function useInstructions(projectId: ProjectId) {
  return useEngineQuery("instructions.overview", { projectId });
}

export function usePresets() {
  return useEngineQuery("presets.list", {});
}

/**
 * The `project` topic: the project, its Run config, the latest Run find and its checks. One task's
 * own checks aren't the project's: its reproductions (M4.4) are managed on its Receipts, and those
 * made for its Done when (M4.1) come and go with the criteria.
 */
export function useProjectTopic(projectId: ProjectId | undefined) {
  const client = useClient();
  useEffect(
    () => (projectId ? client.subscribe("project", { projectId }).unsubscribe : undefined),
    [client, projectId],
  );
  const project = useSelector((s) => (projectId ? s.entities.project.get(projectId) : undefined));
  const runConfig = useSelector((s) =>
    projectId ? s.entities.runConfig.get(projectId) : undefined,
  );
  const finds = useSelector((s) => s.entities.runFind);
  const defs = useSelector((s) => s.entities.checkDefinition);
  const runFind = useMemo(() => {
    let latest: EntityOf<"runFind"> | undefined;
    for (const f of finds.values()) {
      if (f.projectId !== projectId) continue;
      if (!latest || f.createdAt > latest.createdAt) latest = f;
    }
    return latest;
  }, [finds, projectId]);
  const checks = useMemo(
    () =>
      [...defs.values()]
        .filter((c) => c.projectId === projectId && !c.taskId)
        .sort((a, b) => byText(a.name, b.name)),
    [defs, projectId],
  );
  return { project, runConfig, runFind, checks };
}

/** A provider's product name from its id ("Claude Code"). */
export function useProviderName(): (id: string) => string {
  const { providers } = useProviders();
  return (id) => providerName(providers.get(id as ProviderId) ?? { id: id as ProviderId });
}

/** Providers that can run a turn now, in the order the engine lists them. */
export function useReadyProviders() {
  const { providers } = useProviders();
  return useMemo(() => [...providers.values()].filter((p) => p.status === "ready"), [providers]);
}

export interface Skill {
  name: string;
  description: string;
  origin: string;
  providers: string[];
}

/** Every skill an agent in the project can see, from Agent Relay's preview for each provider. */
export function useSkills(projectId: ProjectId | undefined): Query<Skill[]> {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const providers = useReadyProviders();
  const ids = providers.map((p) => p.id).join(",");
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{ key: string; data?: Skill[]; error?: string }>({
    key: "",
  });
  const key = `${projectId}:${ids}:${tick}`;
  useEffect(() => {
    if (connection.phase !== "ready" || !projectId || !ids) return;
    let live = true;
    void loadSkills(client, projectId, ids.split(",") as ProviderId[]).then(
      (data) => live && setState({ key, data }),
      (err: unknown) => live && setState({ key, error: message(err) }),
    );
    return () => {
      live = false;
    };
  }, [client, connection, projectId, ids, key]);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const current = state.key === key;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : undefined,
    loading: !current && Boolean(ids),
    refresh,
  };
}

async function loadSkills(client: MythraClient, projectId: ProjectId, ids: ProviderId[]) {
  const previews = await Promise.all(
    ids.map((provider) => client.call("relay.preview", { projectId, provider })),
  );
  const byName = new Map<string, Skill>();
  previews.forEach((p, i) => {
    for (const s of p.skills ?? []) {
      if (s.duplicateOf) continue;
      const seen = byName.get(s.name);
      if (seen) seen.providers.push(ids[i] as string);
      else
        byName.set(s.name, {
          name: s.name,
          description: s.description,
          origin: String(s.origin),
          providers: [ids[i] as string],
        });
    }
  });
  return [...byName.values()].sort((a, b) => byText(a.name, b.name));
}

// ── Writing a file without overwriting anyone ──────────────────────────────────────────────────

export type SaveOutcome =
  { kind: "saved"; revision: string } | { kind: "conflict" } | { kind: "failed"; error: string };

type WriteCall = (
  args: CallArgs<"instructions.write">,
) => Promise<{ result: { revision: string } } | undefined>;

/**
 * Saves one instruction file against the revision the user edited. A stale revision comes back as
 * `conflict`: nothing is retried and nothing is written, so the user's text stays in the editor and
 * the file on disk stays as someone else left it. Only an explicit "Save mine anyway" (which reads
 * the new revision first) can replace it.
 */
export async function saveInstructionFile(
  write: WriteCall,
  args: CallArgs<"instructions.write">,
): Promise<SaveOutcome> {
  try {
    const done = await write(args);
    if (!done) return { kind: "failed", error: "The engine isn't connected." };
    return { kind: "saved", revision: String(done.result.revision) };
  } catch (err) {
    if (isConflict(err)) return { kind: "conflict" };
    return { kind: "failed", error: message(err) };
  }
}
