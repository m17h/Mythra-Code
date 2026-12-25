// Engine start-up, lifecycle.md §10.1 E1 → E5: take the singleton lock, secure the state folder,
// let `prepare` open the store and recover (E3–E4), then listen on loopback and publish
// `engine.json`. Shutdown hooks undo it in reverse; whatever `prepare` registers runs first, so the
// WebSocket clients and the store are closed before the listener and the lock.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import {
  type AdminStatus,
  type DrainRequest,
  DrainRequest as DrainRequestSchema,
  type EngineJson,
  type HealthResponse,
  SUPPORTED_PROTOCOLS,
} from "@mythra/protocol";
import { removeEngineJsonIfOurs, writeEngineJson } from "./engine-json.ts";
import { createEngineHttpServer, type EngineHttpServer, readJson, sendJson } from "./http.ts";
import { acquireEngineLock } from "./lock.ts";
import type { Log } from "./log.ts";
import type { EnginePaths } from "./paths.ts";
import type { SecureDir } from "./secure-dir.ts";
import type { Shutdown } from "./shutdown.ts";
import { createTicketStore, type TicketStore } from "./tickets.ts";

type EngineState = HealthResponse["state"];

/** Exit codes the shell understands (lifecycle.md E2, B6). */
export const EXIT_LOCKED = 3;
export const EXIT_START_FAILED = 4;

interface PrepareContext {
  http: EngineHttpServer;
  tickets: TicketStore;
  /** New per start: in `engine.json`, `/health`, and the prefix of every watermark. */
  instanceId: string;
}

/** What the admin endpoints talk to once the engine exists. */
interface Prepared {
  state(): EngineState;
  status(): Promise<AdminStatus>;
  /** E7/E8: starts a drain; the engine exits when it ends. */
  drain(mode: DrainRequest["mode"]): void;
  /** A ticket was issued (a client is about to connect). */
  ticketIssued?(): void;
}

export interface StartOptions {
  paths: EnginePaths;
  version: string;
  dev: boolean;
  secureDir: SecureDir;
  shutdown: Shutdown;
  log: Log;
  /**
   * Runs after the lock and the state folder, before the port opens: open the store, recover,
   * register routes and the WebSocket server on `http`, and register shutdown hooks.
   * Without it (bootstrap tests) there is no work: a drain stops the engine at once.
   */
  prepare?(ctx: PrepareContext): Promise<Prepared>;
}

export interface RunningEngine {
  http: EngineHttpServer;
  tickets: TicketStore;
  info: EngineJson;
  state(): EngineState;
}

export type StartResult =
  | { kind: "locked"; ownerPid: number | null }
  | { kind: "ready"; engine: RunningEngine; readyMs: number };

/** No engine behind the bootstrap: nothing runs, so a drain is an immediate stop. */
function bare(shutdown: Shutdown): Prepared {
  let state: EngineState = "ready";
  return {
    state: () => state,
    status: async () => ({ state, activeWork: 0, openRequests: 0 }),
    drain(mode) {
      if (state !== "ready") return;
      state = "stopping";
      void shutdown.shutdown(`drain(${mode})`);
    },
  };
}

export async function startEngine(options: StartOptions): Promise<StartResult> {
  const started = performance.now();
  const { paths, log, shutdown } = options;
  mkdirSync(paths.home, { recursive: true });

  let published: EngineJson | null = null;
  const lock = await acquireEngineLock(paths.lockAddress, {
    // `engine.json` is a cache and the lock is the truth: re-publish it if it went missing.
    onPeer: () => {
      if (published && !existsSync(paths.engineJson)) {
        log("engine.json was missing; re-publishing it");
        writeEngineJson(paths.engineJson, published);
      }
    },
  });
  if (!lock.ok) return { kind: "locked", ownerPid: lock.ownerPid };
  shutdown.onShutdown(() => lock.release());

  const instanceId = randomUUID();
  const bootstrapSecret = randomBytes(32).toString("base64url");
  const tickets = createTicketStore();
  const http = createEngineHttpServer({ bootstrapSecret, dev: options.dev, log });
  let prepared: Prepared = bare(shutdown);
  let stopping = false;
  const state = (): EngineState => (stopping ? "stopping" : prepared.state());

  http.route("GET", "/health", "none", (_req, res) => {
    const body: HealthResponse = {
      app: "mythra-engine",
      version: options.version,
      protocols: [...SUPPORTED_PROTOCOLS],
      instanceId,
      pid: process.pid,
      state: state(),
    };
    sendJson(res, 200, body);
  });
  http.route("POST", "/auth/ticket", "bootstrap", (_req, res) => {
    const now = state();
    if (now !== "ready") return sendJson(res, 503, { error: "ENGINE_DRAINING", state: now });
    prepared.ticketIssued?.();
    sendJson(res, 200, tickets.issue());
  });
  http.route("GET", "/admin/status", "bootstrap", async (_req, res) => {
    const status = stopping
      ? { state: state(), activeWork: 0, openRequests: 0 }
      : await prepared.status();
    sendJson(res, 200, status);
  });
  http.route("POST", "/admin/drain", "bootstrap", async (req, res) => {
    const parsed = DrainRequestSchema.safeParse(await readJson(req));
    if (!parsed.success) return sendJson(res, 400, { error: "INVALID_PARAMS" });
    if (!stopping) prepared.drain(parsed.data.mode);
    sendJson(res, 202, { state: state() });
  });

  // Registered before `prepare`, so it runs after prepare's hooks (newest first).
  shutdown.onShutdown(async () => {
    stopping = true;
    removeEngineJsonIfOurs(paths.engineJson, instanceId);
    await http.close();
  });

  try {
    await options.secureDir(paths.home);
    if (options.prepare) {
      const preparing = options.prepare({ http, tickets, instanceId });
      // Listening loads it, and that takes 13 ms: better while the store's worker starts.
      process.getBuiltinModule("node:dns");
      prepared = await preparing;
    }
    const port = await http.listen();
    const info: EngineJson = {
      pid: process.pid,
      processStartedAt: new Date(performance.timeOrigin).toISOString(),
      exePath: process.execPath,
      port,
      version: options.version,
      protocols: [...SUPPORTED_PROTOCOLS],
      instanceId,
      bootstrapSecret,
    };
    writeEngineJson(paths.engineJson, info);
    published = info;
    const readyMs = Math.round((performance.now() - started) * 10) / 10;
    log(`ready on 127.0.0.1:${port}, version ${options.version}, ${readyMs} ms`);
    return { kind: "ready", engine: { http, tickets, info, state }, readyMs };
  } catch (e) {
    await http.close().catch(() => {});
    await lock.release();
    throw e;
  }
}
