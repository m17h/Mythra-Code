// Composes the real engine process: the bootstrap (lock, state folder, loopback HTTP, engine.json),
// the engine over real ports (Claude, Codex, OpenRouter and Cursor adapters, Git, process
// verification, everything started through mythra-spawn), the WebSocket server and the lifecycle
// (idle exit, drain).
// The `/mcp` endpoint (managed sub-agents and the other agent tools) is always mounted. Features
// other plan items build plug in through `features`; other endpoints through `extraRoutes`.
import { hostname } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { engine as core } from "@mythra/core";
import { createJobSpawner, createNodeSpawner, HiddenTerminals, type Spawner } from "@mythra/exec";
import type { EngineCapability, ProviderId } from "@mythra/protocol";
import { createClaudeAdapter, MIN_CLAUDE_VERSION } from "@mythra/provider-claude";
import {
  createCodexAdapter,
  createCodexBillingAdapter,
  createOpenRouterAdapter,
  MIN_CODEX_VERSION,
  type OpenRouterAdapter,
} from "@mythra/provider-codex";
import { createCursorAdapter, MIN_CURSOR_VERSION } from "@mythra/provider-cursor";
import {
  buildProviderEnv,
  createProcessLauncher,
  type ProcessLauncher,
  type ProviderAdapter,
} from "@mythra/provider-kit";
import type { PricingTable } from "@mythra/usage";
import { type KeyedProvider, readProviderKey, type SecretBackend } from "@mythra/voice";
import {
  type Auth,
  type EnginePaths,
  type Handler,
  type Log,
  type RunningEngine,
  type SecureDir,
  type Shutdown,
  startEngine,
} from "./bootstrap/index.ts";
import { engineControl } from "./engine-control.ts";
import { createExecPort } from "./exec-port.ts";
import { createLifecycle, type Lifecycle, type LifecycleTimings } from "./lifecycle.ts";
import { createMcpEndpoint } from "./mcp/index.ts";
import { openRouterKey, pricingWith } from "./openrouter.ts";
import { ProgramWatch } from "./program-watch.ts";
import { createUsageCounts } from "./usage-counts.ts";
import { attachWsServer, type WsServer } from "./ws/server.ts";
import type { Versions, WsLimits } from "./ws/types.ts";

type FeaturePorts = core.FeaturePorts;

/** An extra endpoint on the loopback server, any method. Host and Origin are checked first. */
interface ExtraRoute {
  /** "none" for routes that check their own credentials (e.g. `/mcp` with its per-run token). */
  auth: Auth;
  handler: Handler;
}

export interface ComposeOptions {
  paths: EnginePaths;
  version: string;
  dev: boolean;
  secureDir: SecureDir;
  shutdown: Shutdown;
  log: Log;
  /** `mythra-spawn`: provider trees, Run, checks and terminals start inside its Job Object. */
  spawnHelper: string | null;
  /**
   * Feature ports from other plan items (checks, receipts, Run, terminal, delegation, ...), or a
   * factory for ports that start processes through this engine's spawner or launcher.
   */
  features?: Partial<FeaturePorts> | ((ctx: FeatureContext) => Partial<FeaturePorts>);
  /** Extra endpoints keyed by exact path, e.g. `{ "/mcp": { auth: "none", handler } }`. */
  extraRoutes?: Readonly<Record<string, ExtraRoute>>;
  /** What `hello` advertises; by default derived from the features passed in. */
  capabilities?: EngineCapability[];
  /** The user had Mythra Code 1.x here (bootstrap/v1.ts), so the first-run setup says welcome back. */
  usedBefore?: boolean;
  /** The DB worker entry when bundled (`db-worker.mjs` next to `engine.mjs`). */
  storeWorkerUrl?: URL;
  /** How long start-up may wait for provider detection before the port opens (default 0). */
  detectWaitMs?: number;
  /**
   * The OS keychain entry dictation and the OpenRouter provider share (decisions/0010). Without it
   * the engine has no OpenRouter provider.
   */
  keyStore?: SecretBackend;
  /**
   * The keychain entries of the API keys Claude and Codex can bill, one each (decisions/0011).
   * Without one, that provider offers no billing choice and bills the user's sign-in.
   */
  providerKeys?: Partial<Record<KeyedProvider, SecretBackend>>;
  /** The app's identity, for the anonymous usage counts (usage-counts.ts); without it none are sent. */
  appId?: string;
  // Test seams.
  adapters?: Partial<Record<ProviderId, ProviderAdapter>>;
  /** The engine's Git, wrapped by the kill-and-reopen tests to stop it at one step. */
  git?: core.GitPort;
  /** Land's runners (the dev harness's fake `gh`); the real `git` and `gh` from PATH otherwise. */
  land?: Partial<core.LandTools>;
  timings?: Partial<LifecycleTimings>;
  ws?: { limits?: Partial<WsLimits>; versions?: Versions; onSocket?: (socket: Duplex) => void };
  maxPendingBytes?: number;
}

/** What a feature factory gets; everything is built before the engine itself. */
interface FeatureContext {
  paths: EnginePaths;
  log: Log;
  providers: core.AdapterProviderPort;
  spawner: Spawner;
  launcher: ProcessLauncher;
  /** The bundled prices plus OpenRouter's list (cost estimates, spending limits, title models). */
  pricing: () => PricingTable;
  /** Re-detects the providers that run on the shared key; voice calls it after a key change. */
  keyChanged: () => Promise<void>;
  /** Re-detects a provider after its own key changed (Claude's, Codex's). */
  providerKeyChanged: (provider: ProviderId) => Promise<void>;
  /** Re-detects a provider after an update of its program (Settings › Updates). */
  programChanged: (provider: ProviderId) => Promise<void>;
  /** Publishes the providers after an account was detected again (its sign-in ended, U2). */
  providersChanged: () => Promise<void>;
}

export interface ComposedEngine {
  running: RunningEngine;
  engine: core.Engine;
  providers: core.AdapterProviderPort;
  ws: WsServer;
  lifecycle: Lifecycle;
  /** For the features that start processes (Run, checks, terminal): through mythra-spawn. */
  spawner: Spawner;
  launcher: ProcessLauncher;
}

export type ComposeResult =
  | { kind: "locked"; ownerPid: number | null }
  | { kind: "ready"; readyMs: number; composed: ComposedEngine };

const CAPABILITIES: Partial<Record<keyof FeaturePorts, EngineCapability[]>> = {
  delegation: ["subagents"],
  runSessions: ["runSessions"],
  terminal: ["terminal"],
  voice: ["voice"],
  usage: ["usage", "spendingLimits"],
  usageHistory: ["usageHistory"],
  relay: ["relay"],
  github: ["github", "remotes"],
  programUpdates: ["programUpdates"],
  handoff: ["handoff"],
  checks: ["checks", "reproChecks"],
  reviews: ["secondOpinion"],
};

function capabilitiesOf(features: Partial<FeaturePorts>): EngineCapability[] {
  return Object.entries(CAPABILITIES).flatMap(([name, caps]) =>
    features[name as keyof FeaturePorts] ? (caps ?? []) : [],
  );
}

function realAdapters(
  version: string,
  paths: EnginePaths,
  keyStore: SecretBackend | undefined,
  providerKeys: ComposeOptions["providerKeys"],
): Partial<Record<ProviderId, ProviderAdapter>> {
  // Every provider runs on the user's own setup (D1): Claude and Codex bill the user's sign-in
  // unless Settings chose their API key (decisions/0011), and Cursor its own sign-in (0010).
  const claudeKey = providerKeys?.claude;
  const codexKey = providerKeys?.codex;
  // The app-server starts in an empty folder of the engine's, never the profile. quirk: CODEX-057
  const codex = { clientVersion: version, serverFolder: paths.codexServer };
  return {
    claude: createClaudeAdapter(claudeKey ? { apiKey: () => readProviderKey(claudeKey) } : {}),
    codex: codexKey
      ? createCodexBillingAdapter({ ...codex, apiKey: () => readProviderKey(codexKey) })
      : createCodexAdapter({ mode: "shared", ...codex }),
    // OpenRouter runs on the same Codex, billed to the key dictation uses (decisions/0010).
    ...(keyStore
      ? {
          openrouter: createOpenRouterAdapter({
            key: () => openRouterKey(keyStore),
            cacheFile: join(paths.home, "openrouter-models.json"),
            clientVersion: version,
            serverFolder: paths.codexServer,
          }),
        }
      : {}),
    // Cursor gets its own settings copy and session stores.
    // quirk: CURSOR-002
    cursor: createCursorAdapter({ home: paths.cursorHome, clientVersion: version }),
  };
}

/** OpenRouter's current model list, from an adapter that keeps one (never a test's fake). */
function catalogOf(adapter: ProviderAdapter | undefined) {
  const a = adapter as Partial<OpenRouterAdapter> | undefined;
  return typeof a?.catalog === "function" ? a.catalog() : null;
}

export async function startComposedEngine(o: ComposeOptions): Promise<ComposeResult> {
  const launcher = createProcessLauncher({ helperPath: o.spawnHelper });
  const spawner = o.spawnHelper ? createJobSpawner({ binary: o.spawnHelper }) : createNodeSpawner();
  const hidden = new HiddenTerminals({
    log: (m, e) => o.log(`${m}: ${(e as Error)?.message ?? e}`),
  });
  const adapters = o.adapters ?? realAdapters(o.version, o.paths, o.keyStore, o.providerKeys);
  const providers = core.createAdapterProviderPort({
    adapters,
    launcher,
    terminal: (t) => hidden.open(t),
    // The user's own config folders, when they set them: detection and sign-in follow them, so
    // sessions do too. quirk: CLAUDE-008, CODEX-047
    env: buildProviderEnv({ parent: process.env, allow: ["CLAUDE_CONFIG_DIR", "CODEX_HOME"] }),
    accountsRoot: o.paths.accounts,
    minVersion: {
      claude: MIN_CLAUDE_VERSION,
      codex: MIN_CODEX_VERSION,
      openrouter: MIN_CODEX_VERSION,
      cursor: MIN_CURSOR_VERSION,
    },
  });
  const pricing = pricingWith(() => catalogOf(adapters.openrouter));
  let parts: Omit<ComposedEngine, "running" | "providers" | "spawner" | "launcher"> | null = null;

  const result = await startEngine({
    paths: o.paths,
    version: o.version,
    dev: o.dev,
    secureDir: o.secureDir,
    shutdown: o.shutdown,
    log: o.log,
    async prepare({ http, tickets, instanceId }) {
      let lifecycle: Lifecycle | null = null;
      const refresh = async (provider?: ProviderId) => {
        await providers.refresh(provider);
        await engine.providersChanged();
      };
      const keyChanged = () => refresh("openrouter");
      const providerKeyChanged = (provider: ProviderId) => refresh(provider);
      const features = {
        engineControl: engineControl({ drain: (mode) => lifecycle?.drain(mode), refresh }),
        ...(typeof o.features === "function"
          ? o.features({
              paths: o.paths,
              log: o.log,
              providers,
              spawner,
              launcher,
              pricing,
              keyChanged,
              providerKeyChanged,
              programChanged: refresh,
              providersChanged: () => engine.providersChanged(),
            })
          : o.features),
      };
      // Sessions read the URL when they open, after the port is bound.
      const mcp = createMcpEndpoint({
        url: () => `http://127.0.0.1:${http.port()}/mcp`,
        version: o.version,
        log: o.log,
      });
      let windows = () => 0;
      const usageCounts = o.appId
        ? createUsageCounts({
            appId: o.appId,
            version: o.version,
            dev: o.dev,
            env: process.env,
            pricing,
            inUse: () => windows() > 0,
          })
        : null;
      // E3–E4: open (and migrate) the store, then recover in-flight work, before the port opens.
      const engine = await core.createEngine({
        dataDir: o.paths.home,
        worktreeRoot: o.paths.worktrees,
        chatsRoot: o.paths.chats,
        providers,
        exec: createExecPort(),
        features,
        agentTools: mcp.agentTools,
        instanceId,
        ...(o.usedBefore ? { usedBefore: true } : {}),
        ...(usageCounts ? { usageCounts } : {}),
        ...(o.git ? { git: o.git } : {}),
        ...(o.land ? { land: o.land } : {}),
        ...(o.maxPendingBytes === undefined ? {} : { maxPendingBytes: o.maxPendingBytes }),
        ...(o.storeWorkerUrl ? { storeWorkerUrl: o.storeWorkerUrl } : {}),
        onError: (message, err) => o.log(`engine: ${message}: ${(err as Error)?.stack ?? err}`),
      });
      mcp.attach(engine);
      o.shutdown.onShutdown(async () => {
        await hidden.dispose();
        await engine.close();
        for (const a of Object.values(adapters)) {
          await (a as { dispose?: () => Promise<void> }).dispose?.();
        }
      });

      const ws = attachWsServer({
        http,
        engine,
        redeemTicket: (t) => tickets.redeem(t),
        hello: {
          version: o.version,
          instanceId,
          hostId: engine.hostId,
          hostName: hostname(),
          platform: process.platform === "darwin" ? "darwin" : "win32",
          // createEngine installs delegation and the disk budget, and core serves hand-off, other
          // attempts, visuals, chats, undo, bulk cleanup, file mentions, message search, feedback, Land, Plans,
          // done criteria, staleness and findings, so those are added by hand.
          capabilities: o.capabilities ?? [
            ...new Set<EngineCapability>([
              "subagents",
              "handoff",
              "tryAnother",
              "visuals",
              "chats",
              "undo",
              "cleanup",
              "fileMentions",
              "fileLinks",
              "messageSearch",
              "feedback",
              "land",
              "plans",
              "criteria",
              "staleness",
              "findings",
              "disk",
              ...capabilitiesOf(features),
            ]),
          ],
        },
        ...(o.ws?.versions ? { versions: o.ws.versions } : {}),
        ...(o.ws?.limits ? { limits: o.ws.limits } : {}),
        ...(o.ws?.onSocket ? { onSocket: o.ws.onSocket } : {}),
        accepting: () => !o.shutdown.started && lifecycle?.state !== "stopping",
        log: o.log,
      });
      windows = () => ws.clients();
      engine.onVisualCheck((ask) => ws.visualCheck(ask));
      // E10: clients hear `stopping` and get 4009 before the store closes (hooks run newest first).
      o.shutdown.onShutdown(async () => {
        ws.notice({ kind: "stopping", message: "The engine is stopping." });
        await ws.closeAll();
      });
      http.route("*", "/mcp", mcp.route.auth, mcp.route.handler);
      for (const [path, route] of Object.entries(o.extraRoutes ?? {})) {
        http.route("*", path, route.auth, route.handler);
      }

      lifecycle = createLifecycle({
        engine,
        clients: () => ws.clients(),
        notice: (n) => ws.notice(n),
        exit: (reason) => o.shutdown.shutdown(reason),
        log: o.log,
        ...(o.timings ? { timings: o.timings } : {}),
      });
      lifecycle.start();
      parts = { engine, ws, lifecycle };

      // Detection spawns the providers' CLIs (seconds for Codex), so the port opens without waiting
      // (cold start under 1 s): the providers topic and turns queued on a provider hear it finish.
      const detected = providers
        .refresh()
        .then(() => engine.providersChanged())
        .catch((e) => o.log(`provider detection failed: ${(e as Error).message}`));
      const programs = new ProgramWatch({
        providers: Object.keys(adapters) as ProviderId[],
        pathOf: (id) => providers.info(id)?.binaryPath,
        refresh,
        onError: (id, e) => o.log(`${id} detection failed: ${(e as Error).message}`),
      });
      programs.start();
      o.shutdown.onShutdown(async () => programs.stop());
      const wait = o.detectWaitMs ?? 0;
      if (wait > 0) await Promise.race([detected, new Promise((r) => setTimeout(r, wait).unref())]);

      const lc = lifecycle;
      return {
        state: () => (o.shutdown.started ? "stopping" : lc.state),
        status: () => lc.status(),
        drain: (mode) => lc.drain(mode),
        ticketIssued: () => lc.touch(),
      };
    },
  });
  if (result.kind === "locked") return result;
  if (!parts) throw new Error("the engine was not prepared");
  const { engine, ws, lifecycle } = parts as NonNullable<typeof parts>;
  return {
    kind: "ready",
    readyMs: result.readyMs,
    composed: {
      running: result.engine,
      engine,
      providers,
      ws,
      lifecycle,
      spawner,
      launcher,
    },
  };
}
