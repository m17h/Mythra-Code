// createEngine: opens the store, recovers from the last run (§10.4), then opens the dispatch gate.
// The WebSocket server (M1.5) sits on top of `dispatch`, `subscribe` and `snapshot`.
import { join, resolve } from "node:path";
import { createGh, createGit, withGitHub, withTrust } from "@mythra/git";
import type { HostId, Principal, TopicName, TopicRef } from "@mythra/protocol";
import { type AgentApi, createAgentApi } from "../delegation/agent.ts";
import { Delegation } from "../delegation/service.ts";
import { DiskService } from "../disk/service.ts";
import { LiveTrees, watchedGitPort } from "../evidence/live-trees.ts";
import { EvidenceService } from "../evidence/service.ts";
import { FindingFollower } from "../findings/follower.ts";
import { drainLands } from "../land/run.ts";
import { pinCriteria } from "../plans/criteria.ts";
import { scheduleSearchFill } from "../search/fill.ts";
import { BlobStore } from "../store/blobs.ts";
import { pruneBackups } from "../store/migrate.ts";
import { packBackups } from "../store/pack-backups.ts";
import { upsertRow } from "../store/sql.ts";
import { openStore, type Store } from "../store/store.ts";
import { scheduleUsageCounts, type UsageCountsPort } from "../usage-counts/reporter.ts";
import { scheduleBlobGc } from "../visuals/blob-gc.ts";
import type { CheckListener } from "../visuals/check.ts";
import { type EngineActivity, readActivity } from "./activity.ts";
import { applyBillingChoices, publishProviders } from "./billing-choice.ts";
import { type DispatchReply, dispatch, type Envelope } from "./bus.ts";
import { EngineCore, type EngineState } from "./core.ts";
import { FirstCommits } from "./first-commits.ts";
import { privateGitDir, trustsFolder } from "./folder-trust.ts";
import { createGitPort } from "./git-port.ts";
import { scheduleLogGc } from "./log-gc.ts";
import { scheduleHistoryPacking } from "./pack-history.ts";
import { periodic } from "./periodic.ts";
import type {
  EnginePorts,
  ExecPort,
  FeaturePorts,
  GitPort,
  LandTools,
  ProviderPort,
} from "./ports.ts";
import { accountLists } from "./provider-accounts.ts";
import type { Subscription, SubscriptionSink } from "./publish.ts";
import { markRunning, recover } from "./recovery.ts";
import { FIRST_RUN, type FirstRun, loadSettings, parseDoc } from "./rows.ts";
import { collectSnapshotGarbage, ownedGitPort, scheduleSnapshotGc } from "./snapshot-gc.ts";
import { unsupportedFeatures } from "./stubs.ts";
import { realClock, ulidIds } from "./support.ts";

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
  /** Per-project limits on sub-agents and follow-ups (default: the agent config feature's). */
  agentConfig?: EnginePorts["agentConfig"];
  /** Gets the done criteria of items sent from a plan (default: `criteria.pin`, M5.2). */
  criteria?: EnginePorts["criteria"];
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
  /** The user had Mythra Code 1.x here, so a new data folder welcomes them back (0019 G12). */
  usedBefore?: boolean;
  /** Per-subscription pending bytes before a resnapshot (protocol default 2 MiB). */
  maxPendingBytes?: number;
  /** The DB worker entry; the bundled engine passes its own built file (0001 §2.3). */
  storeWorkerUrl?: URL;
  /** Sends the anonymous usage counts (decisions/0023); without it nothing is counted or sent. */
  usageCounts?: UsageCountsPort;
  onError?: (message: string, err?: unknown) => void;
}

const PRUNE_BACKUPS = { firstAfterMs: 0, everyMs: 24 * 60 * 60_000 };
const PACK_BACKUPS = { firstAfterMs: 10 * 60_000, everyMs: 24 * 60 * 60_000 };

/** A topic's parameters: `{ threadId }`, `{ projectId }`, `{ taskId }`, `{ outputId }` or none. */
type TopicParams = Record<string, string>;

const refOf = (topic: TopicName, params: TopicParams = {}) => ({ ...params, topic }) as TopicRef;

export interface Engine {
  readonly hostId: HostId;
  readonly store: Store;
  /** The engine side of the `/mcp` agent tools; the endpoint authenticates the caller first. */
  readonly agent: AgentApi;
  /** Who tells the connected windows to picture a page (`visual.check`). */
  onVisualCheck(listener: CheckListener): void;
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

async function loadHostId(store: Store, ports: EnginePorts, usedBefore: boolean): Promise<HostId> {
  const row = parseDoc<{ hostId: HostId }>(
    await store.get("SELECT value AS doc FROM meta WHERE key = 'host'"),
  );
  if (row) return row.hostId;
  const hostId = ports.ids.next("HostId");
  // No host yet: this data folder is new. Whether its user had 1.x is settled here, for the welcome
  // of the first-run setup (`loadSettings`).
  const firstRun: FirstRun = { returning: usedBefore };
  await store.transact({
    writes: [
      upsertRow("meta", { key: "host", value: JSON.stringify({ hostId }) }, ["key"]),
      upsertRow("meta", { key: FIRST_RUN, value: JSON.stringify(firstRun) }, ["key"]),
    ],
  });
  return hostId;
}

export async function createEngine(o: EngineOptions): Promise<Engine> {
  const clock = o.clock ?? realClock;
  const agentConfig = o.agentConfig ?? o.features?.agentConfig?.agents;
  // Every Git command that talks to GitHub is signed in as the user is in Mythra.
  const plain = o.land?.git ?? createGit();
  const access = o.features?.github?.access;
  // And only a trusted project's own Git settings and hooks come along.
  const git = withTrust(access ? withGitHub(plain, access) : plain, {
    trusts: (cwd) => trustsFolder(store, cwd),
    dir: privateGitDir(o.dataDir),
  });
  const ports: EnginePorts = {
    providers: o.providers,
    exec: o.exec,
    git: o.git ?? createGitPort(git),
    land: { git, gh: o.land?.gh ?? createGh() },
    clock,
    ids: o.ids ?? ulidIds(clock),
    notify: o.notify ?? { notify: () => {} },
    features: { ...unsupportedFeatures(), ...o.features },
    blobs: new BlobStore(join(o.dataDir, "blobs")),
    ...(o.agentTools ? { agentTools: o.agentTools } : {}),
    ...(agentConfig ? { agentConfig } : {}),
    ...(o.criteria ? { criteria: o.criteria } : {}),
  };
  const store = await openStore({
    dataDir: o.dataDir,
    ...(o.instanceId === undefined ? {} : { instanceId: o.instanceId }),
    ...(o.storeWorkerUrl === undefined ? {} : { workerUrl: o.storeWorkerUrl }),
  });
  const hostId = await loadHostId(store, ports, o.usedBefore ?? false);
  const log = o.onError ?? (() => {});
  const trees = new LiveTrees({ git: ports.git, clock, log });
  ports.git = watchedGitPort(ownedGitPort(ports.git, hostId), trees);
  const legacyRoot = join(o.dataDir, "worktrees");
  const core = new EngineCore({
    store,
    ports,
    hostId,
    trees,
    worktreeRoots: { root: o.worktreeRoot ?? legacyRoot, legacy: legacyRoot },
    chatsRoot: o.chatsRoot ?? `${resolve(o.dataDir)}-chats`,
    ...(o.maxPendingBytes === undefined ? {} : { maxPendingBytes: o.maxPendingBytes }),
    log,
  });
  ports.criteria ??= pinCriteria(store, (who, what) => dispatch(core, who, what), core.log);
  const delegation = new Delegation(core);
  if (!o.features?.delegation) ports.features.delegation = delegation;
  if (!o.features?.disk) ports.features.disk = new DiskService(core);
  core.state = "draining";
  await recover(core);
  const host = core.featureHost();
  for (const port of core.featurePorts()) await port.attach?.(host);
  await delegation.recover();
  core.state = "ready";
  const evidence = new EvidenceService(core);
  evidence.start();
  const findings = new FindingFollower(core);
  findings.start();
  const firstCommits = new FirstCommits(core);
  firstCommits.start();
  // Detection and sessions outside a turn bill what the user chose (decisions/0011), on the
  // accounts Settings lists (M3.38); a folder no account names any more goes.
  const startSettings = (await loadSettings(store, core.worktreeRoots)).settings;
  ports.providers.accounts?.set(accountLists(startSettings));
  void ports.providers.accounts?.sweep().catch((err) => core.log("accounts: sweep failed", err));
  await applyBillingChoices(core, startSettings);
  const upkeep = [
    scheduleSnapshotGc(core),
    scheduleBlobGc(core),
    scheduleHistoryPacking(core),
    scheduleSearchFill(core),
    scheduleLogGc(core),
    periodic(core, "backup pruning", PRUNE_BACKUPS, async () =>
      pruneBackups(join(o.dataDir, "backups"), store.dbPath, new Date(clock.now())),
    ),
    periodic(core, "backup packing", PACK_BACKUPS, () =>
      packBackups(join(o.dataDir, "backups"), () => core.state !== "ready"),
    ),
    ...(o.usageCounts ? [scheduleUsageCounts(core, o.usageCounts)] : []),
  ];
  const stopUpkeep = () => Promise.all(upkeep.map((u) => u.stop()));
  const closeFeatures = () =>
    Promise.all(
      core.featurePorts().map((p) => p.close?.().catch((err) => core.log("feature close", err))),
    );

  let closed = false;
  return {
    hostId,
    store,
    agent: createAgentApi(delegation),
    onVisualCheck(listener) {
      core.checks.listener = listener;
    },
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
    providersChanged: () => publishProviders(core),
    collectSnapshotGarbage: (gcOptions) => collectSnapshotGarbage(core, gcOptions),
    async settle() {
      await core.settle();
      await evidence.idle();
      await findings.idle();
    },
    async close() {
      if (closed) return;
      closed = true;
      core.state = "draining";
      await stopUpkeep();
      await core.settle();
      await closeFeatures();
      // A Land waiting on its checks sees them stopped; any other stops at its next step.
      await drainLands(core);
      await firstCommits.close();
      await core.settle();
      await evidence.close();
      await findings.close();
      await core.halt();
      await markRunning(core, false).catch(() => {});
      await store.close();
    },
    async halt() {
      if (closed) return;
      closed = true;
      void stopUpkeep();
      await core.halt();
      await firstCommits.close();
      await evidence.close();
      await findings.close();
      await closeFeatures();
      await store.close();
    },
  };
}
