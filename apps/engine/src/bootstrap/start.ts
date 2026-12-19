// Engine start-up, lifecycle.md §10.1 E1 → E5 (migrations and recovery arrive with the store):
// take the singleton lock, secure the state folder, listen on loopback, publish `engine.json`.
// Shutdown hooks undo it in reverse: stop listening, remove `engine.json`, release the lock.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import {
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

export interface StartOptions {
  paths: EnginePaths;
  version: string;
  dev: boolean;
  secureDir: SecureDir;
  shutdown: Shutdown;
  log: Log;
  /** Running work that makes a tray Quit ask first. The thread actors supply it later. */
  activeWork?: () => number;
  /** Drain running work (E7/E8). Resolves when nothing is running. Default: nothing to drain. */
  drain?: (mode: DrainRequest["mode"]) => Promise<void>;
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

  let state: EngineState = "ready";
  const instanceId = randomUUID();
  const bootstrapSecret = randomBytes(32).toString("base64url");
  const tickets = createTicketStore();
  const http = createEngineHttpServer({ bootstrapSecret, dev: options.dev, log });

  http.route("GET", "/health", "none", (_req, res) => {
    const body: HealthResponse = {
      app: "mythra-engine",
      version: options.version,
      protocols: [...SUPPORTED_PROTOCOLS],
      instanceId,
      pid: process.pid,
      state,
    };
    sendJson(res, 200, body);
  });
  http.route("POST", "/auth/ticket", "bootstrap", (_req, res) => {
    if (state !== "ready") return sendJson(res, 503, { error: "ENGINE_DRAINING", state });
    sendJson(res, 200, tickets.issue());
  });
  // Not in protocol.md yet: what the shell needs to decide whether tray Quit asks first.
  http.route("GET", "/admin/status", "bootstrap", (_req, res) => {
    sendJson(res, 200, { state, activeWork: options.activeWork?.() ?? 0 });
  });
  http.route("POST", "/admin/drain", "bootstrap", async (req, res) => {
    const parsed = DrainRequestSchema.safeParse(await readJson(req));
    if (!parsed.success) return sendJson(res, 400, { error: "INVALID_PARAMS" });
    sendJson(res, 202, { state: state === "ready" ? "draining" : state });
    if (state !== "ready") return;
    state = "draining";
    log(`drain(${parsed.data.mode}) requested`);
    void Promise.resolve(options.drain?.(parsed.data.mode))
      .catch((e) => log(`drain failed: ${(e as Error).message}`))
      .finally(() => {
        state = "stopping";
        void shutdown.shutdown(`drain(${parsed.data.mode})`);
      });
  });

  try {
    const [, port] = await Promise.all([options.secureDir(paths.home), http.listen()]);
    shutdown.onShutdown(async () => {
      state = "stopping";
      removeEngineJsonIfOurs(paths.engineJson, instanceId);
      await http.close();
    });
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
    return { kind: "ready", engine: { http, tickets, info, state: () => state }, readyMs };
  } catch (e) {
    await http.close().catch(() => {});
    await lock.release();
    throw e;
  }
}
