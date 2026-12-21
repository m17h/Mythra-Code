// createEngine: opens the store, recovers from the last run (§10.4), then opens the dispatch gate.
// The WebSocket server (M1.5) sits on top of `dispatch`, `subscribe` and `snapshot`.
import { join, resolve } from "node:path";
import { createGh, createGit } from "@mythra/git";
import {
  type HostId,
  type Principal,
  ProviderId,
  type ThreadId,
  type TopicName,
  type TopicRef,
} from "@mythra/protocol";
import { type AgentApi, createAgentApi } from "../delegation/agent.ts";
import { Delegation } from "../delegation/service.ts";
import { OldDataImport, type OldDataOptions } from "../import/service.ts";
import { drainLands } from "../land/run.ts";
import { BlobStore } from "../store/blobs.ts";
import { upsertRow } from "../store/sql.ts";
import { openStore, type Store } from "../store/store.ts";
import { scheduleBlobGc } from "../visuals/blob-gc.ts";
import { type EngineActivity, readActivity } from "./activity.ts";
import { type DispatchReply, dispatch, type Envelope } from "./bus.ts";
import { EngineCore, type EngineState } from "./core.ts";
import { createGitPort } from "./git-port.ts";
import type {
  EnginePorts,
  ExecPort,
  FeaturePorts,
  GitPort,
  LandTools,
  ProviderPort,
} from "./ports.ts";
import type { Subscription, SubscriptionSink } from "./publish.ts";
import { markRunning, recover } from "./recovery.ts";
import { parseDoc } from "./rows.ts";
import { collectSnapshotGarbage, ownedGitPort, scheduleSnapshotGc } from "./snapshot-gc.ts";
import { unsupportedFeatures } from "./stubs.ts";
import { realClock, ulidIds } from "./support.ts";
import { Tx } from "./tx.ts";

export interface EngineOptions {
  dataDir: string;
  providers: ProviderPort;
  exec: ExecPort;
  git?: GitPort;
  /** Land's Git and GitHub CLI runners (default: `git` and `gh` from PATH). */
  land?: Partial<LandTools>;
  clock?: EnginePorts["clock"];
  ids?: EnginePorts["ids"];
  notify?: EnginePorts["notify"];
  features?: Partial<FeaturePorts>;
  /** Hands each provider session its `/mcp` server and instructions (subagents.md §2.2). */
  agentTools?: EnginePorts["agentTools"];
  /** Per-project sub-agent limits (`.mythra/config.json`, M3.18). */
  agentConfig?: EnginePorts["agentConfig"];
  /** Prefix of every watermark; new per engine process. */
  instanceId?: string;
  /**
   * Default worktree root when settings don't name one: the data folder's `worktrees` if omitted.
   * The real engine passes a folder outside its user-only data folder (CODEX-056).
   */
  worktreeRoot?: string;
  /**
   * Where chats' private folders go: beside the data folder (`<dataDir>-chats`) if omitted, never
   * inside it, since a sandboxed Codex can't work below the user-only data folder (CODEX-056).
   */
  chatsRoot?: string;
  /** Per-subscription pending bytes before a resnapshot (protocol default 2 MiB). */
  maxPendingBytes?: number;
  /** The DB worker entry; the bundled engine passes its own built file (0001 §2.3). */
  storeWorkerUrl?: URL;
  /**
   * Where Mythra Code 1.x keeps its data, to import it (PLAN M7.1). Absent: no import, and the
   * engine never looks for 1.x's data (tests).
   */
  oldData?: OldDataOptions;
  onError?: (message: string, err?: unknown) => void;
}

/** A topic's parameters: `{ threadId }`, `{ projectId }`, `{ taskId }`, `{ outputId }` or none. */
export type TopicParams = Record<string, string>;

const refOf = (topic: TopicName, params: TopicParams = {}) => ({ ...params, topic }) as TopicRef;

export interface Engine {
  readonly hostId: HostId;
  readonly store: Store;
  /** The engine side of the `/mcp` agent tools; the endpoint authenticates the caller first. */
  readonly agent: AgentApi;
  dispatch(principal: Principal, envelope: Envelope): Promise<DispatchReply>;
  /**
   * Registers first, then reads the snapshot; later deltas (or a resnapshot after an overflow)
   * arrive through `subscription.take()`, announced by `sink.wake()`.
   */
  subscribe(
    topic: TopicName,
    params: TopicParams,
    sink: SubscriptionSink,
  ): Promise<{ subscription: Subscription; snapshot: unknown; watermark: string }>;
  snapshot(
    topic: TopicName,
    params?: TopicParams,
  ): Promise<{ snapshot: unknown; watermark: string }>;
  /** `ready`, `draining` (no new work starts; answers and stops still go through) or `stopped`. */
  readonly state: EngineState;
  /**
   * Closes the dispatch gate for good (lifecycle.md E7): queued turns stay queued, commands that
   * would start work get ENGINE_DRAINING, running work goes on. The engine process exits after.
   */
  drain(): void;
  /** Counts of running, queued and waiting work, from one consistent read. */
  activity(): Promise<EngineActivity>;
  /**
   * Provider detection changed (start-up detection finished, a refresh): the `providers` topic
   * hears it, and queued turns retry T2.
   */
  providersChanged(): Promise<void>;
  /**
   * One snapshot-ref GC pass now (it also runs a minute after start and every few hours). Removes
   * only this engine's refs that nothing references, older than `minAgeMs` (default an hour).
   */
  collectSnapshotGarbage(o?: { minAgeMs?: number }): Promise<{ deleted: number }>;
  /** Resolves once every actor has drained the work posted so far (tests, shutdown). */
  settle(): Promise<void>;
  /** A clean stop: provider sessions close, then the store. */
  close(): Promise<void>;
  /** Stops everything at once and writes nothing more: what a crash looks like to the next start. */
  halt(): Promise<void>;
}

async function loadHostId(store: Store, ports: EnginePorts): Promise<HostId> {
  const row = parseDoc<{ hostId: HostId }>(
    await store.get("SELECT value AS doc FROM meta WHERE key = 'host'"),
  );
  if (row) return row.hostId;
  const hostId = ports.ids.next("HostId");
  await store.transact({
    writes: [upsertRow("meta", { key: "host", value: JSON.stringify({ hostId }) }, ["key"])],
  });
  return hostId;
}

export async function createEngine(o: EngineOptions): Promise<Engine> {
  const clock = o.clock ?? realClock;
  const ports: EnginePorts = {
    providers: o.providers,
    exec: o.exec,
    git: o.git ?? createGitPort(),
    land: { git: o.land?.git ?? createGit(), gh: o.land?.gh ?? createGh() },
    clock,
    ids: o.ids ?? ulidIds(clock),
    notify: o.notify ?? { notify: () => {} },
    features: { ...unsupportedFeatures(), ...o.features },
    blobs: new BlobStore(join(o.dataDir, "blobs")),
    ...(o.agentTools ? { agentTools: o.agentTools } : {}),
    ...(o.agentConfig ? { agentConfig: o.agentConfig } : {}),
  };
  const store = await openStore({
    dataDir: o.dataDir,
    ...(o.instanceId === undefined ? {} : { instanceId: o.instanceId }),
    ...(o.storeWorkerUrl === undefined ? {} : { workerUrl: o.storeWorkerUrl }),
  });
  const hostId = await loadHostId(store, ports);
  ports.git = ownedGitPort(ports.git, hostId);
  const legacyRoot = join(o.dataDir, "worktrees");
  const core = new EngineCore({
    store,
    ports,
    hostId,
    worktreeRoots: { root: o.worktreeRoot ?? legacyRoot, legacy: legacyRoot },
    chatsRoot: o.chatsRoot ?? `${resolve(o.dataDir)}-chats`,
    ...(o.maxPendingBytes === undefined ? {} : { maxPendingBytes: o.maxPendingBytes }),
    log: o.onError ?? (() => {}),
  });
  const delegation = new Delegation(core);
  if (!o.features?.delegation) ports.features.delegation = delegation;
  if (o.oldData && !o.features?.oldData) {
    ports.features.oldData = new OldDataImport(core, o.oldData, join(o.dataDir, "import"));
  }
  core.state = "draining";
  await recover(core);
  const host = core.featureHost();
  for (const port of core.featurePorts()) await port.attach?.(host);
  await delegation.recover();
  core.state = "ready";
  const gc = scheduleSnapshotGc(core);
  const blobGc = scheduleBlobGc(core);
  const closeFeatures = () =>
    Promise.all(
      core.featurePorts().map((p) => p.close?.().catch((err) => core.log("feature close", err))),
    );

  let closed = false;
  return {
    hostId,
    store,
    agent: createAgentApi(delegation),
    dispatch: (principal, envelope) => dispatch(core, principal, envelope),
    subscribe: (topic, params, sink) => core.bus.subscribe(refOf(topic, params), sink),
    async snapshot(topic, params) {
      const r = await core.bus.read(refOf(topic, params));
      return { snapshot: r.snapshot, watermark: r.watermark };
    },
    get state() {
      return core.state;
    },
    drain() {
      if (core.state === "ready") core.state = "draining";
    },
    activity: () => readActivity(store),
    async providersChanged() {
      const tx = new Tx();
      for (const id of ProviderId.options) {
        const value = o.providers.info(id);
        if (value) tx.change({ op: "upsert", ref: { type: "provider", id }, value }, ["providers"]);
      }
      await core.commit(tx);
      const rows = await store.all<{ id: ThreadId }>(
        "SELECT thread_id AS id FROM turns WHERE status = 'queued'",
      );
      for (const { id } of rows) core.actor(id).kick();
    },
    collectSnapshotGarbage: (gcOptions) => collectSnapshotGarbage(core, gcOptions),
    settle: () => core.settle(),
    async close() {
      if (closed) return;
      closed = true;
      core.state = "draining";
      await gc.stop();
      await blobGc.stop();
      await core.settle();
      await closeFeatures();
      // A Land waiting on its checks sees them stopped; any other stops at its next step.
      await drainLands(core);
      await core.settle();
      await core.halt();
      await markRunning(core, false).catch(() => {});
      await store.close();
    },
    async halt() {
      if (closed) return;
      closed = true;
      void gc.stop();
      void blobGc.stop();
      await core.halt();
      await closeFeatures();
      await store.close();
    },
  };
}
