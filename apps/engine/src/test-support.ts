// Test support: the composed engine in-process on a temporary home, with the fake provider (a real
// child process speaking the fake wire format) as Codex. No paid calls, and no mythra-spawn unless
// a test names one.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ConnectOptions, connect, type MythraClient } from "@mythra/client";
import { type Principal, Scope, type ThreadSnapshot } from "@mythra/protocol";
import {
  createFakeAdapter,
  type FakeScript,
  type OpenOptions,
  type ProviderAdapter,
  type ProviderProcess,
  type ProviderSession,
} from "@mythra/provider-kit";
import { TestRunner } from "vitest";
import { createShutdown, enginePaths, type Shutdown } from "./bootstrap/index.ts";
import { type ComposedEngine, type ComposeOptions, startComposedEngine } from "./compose.ts";

export const BINDING = { provider: "codex", model: "fake-model", permissionMode: "ask" } as const;

export interface Counts {
  opens: number;
  sends: number;
  /** Answers passed to the provider (approvals, questions). */
  responds: number;
}

/**
 * Counts session opens, sends and answers, to prove nothing was resent on its own, and keeps the
 * processes the sessions started.
 */
function counted(
  adapter: ProviderAdapter,
  counts: Counts,
  processes: ProviderProcess[],
  detectDelayMs = 0,
): ProviderAdapter {
  const kept = (o: OpenOptions): OpenOptions => ({
    ...o,
    launcher: {
      contained: o.launcher.contained,
      spawn(spec) {
        const p = o.launcher.spawn(spec);
        processes.push(p);
        return p;
      },
    },
  });
  const wrap = (s: ProviderSession): ProviderSession =>
    new Proxy(s, {
      get(target, prop) {
        if (prop === "send") {
          return (input: Parameters<ProviderSession["send"]>[0]) => {
            counts.sends++;
            return target.send(input);
          };
        }
        if (prop === "respond") {
          return (...a: Parameters<ProviderSession["respond"]>) => {
            counts.responds++;
            return target.respond(...a);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  return {
    ...adapter,
    detect: async (ctx) => {
      await new Promise((r) => setTimeout(r, detectDelayMs));
      return adapter.detect(ctx);
    },
    models: (ctx) => adapter.models(ctx),
    capabilities: (m, a) => adapter.capabilities(m, a),
    open: async (o) => {
      counts.opens++;
      return wrap(await adapter.open(kept(o)));
    },
    resume: async (id, o) => {
      counts.opens++;
      return wrap(await adapter.resume(id, kept(o)));
    },
  };
}

export interface TestEngineOptions
  extends Partial<
    Pick<ComposeOptions, "timings" | "ws" | "maxPendingBytes" | "features" | "detectWaitMs">
  > {
  script: FakeScript;
  /** Slow provider detection, so it ends after the port opened. */
  detectDelayMs?: number;
  /** Reuse a home (a restart); a new one by default. */
  home?: string;
  /** mythra-spawn (findSpawnHelper), so every session is a process tree in a job of its own. */
  spawnHelper?: string;
}

export interface TestEngine {
  home: string;
  projectDir: string;
  port: number;
  composed: ComposedEngine;
  shutdown: Shutdown;
  counts: Counts;
  /** The process each session opened so far runs in, oldest first (mythra-spawn's, with one). */
  processes: ProviderProcess[];
  /** Reasons the engine stopped for (idle, drain(wait), ...); the process exit is a no-op. */
  stops: string[];
  /** Raw HTTP on loopback; `secret` adds the bootstrap secret. */
  http(
    method: string,
    path: string,
    o?: { secret?: boolean; body?: unknown; headers?: Record<string, string> },
  ): Promise<{ status: number; body: unknown }>;
  ticket(): Promise<string>;
  /** The real client over the platform WebSocket, authenticating with a fresh ticket each time. */
  client(o?: Partial<ConnectOptions>): MythraClient;
  /** Stops the engine (if it still runs), keeping the home. */
  stop(): Promise<void>;
}

export function newHome(): { home: string; projectDir: string } {
  const root = mkdtempSync(join(tmpdir(), "mythra-engine-ws-"));
  const projectDir = join(root, "project");
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, "notes.txt"), "hello\n");
  return { home: join(root, "home"), projectDir };
}

export function removeHome(home: string): void {
  rmSync(join(home, ".."), { recursive: true, force: true, maxRetries: 5 });
}

export async function startTestEngine(o: TestEngineOptions): Promise<TestEngine> {
  const fresh = o.home ? null : newHome();
  const home = o.home ?? (fresh as { home: string }).home;
  const projectDir = join(home, "..", "project");
  const stops: string[] = [];
  const shutdown = createShutdown({ exit: () => {} });
  shutdown.onShutdown((reason) => {
    stops.push(reason);
  });
  const counts: Counts = { opens: 0, sends: 0, responds: 0 };
  const processes: ProviderProcess[] = [];
  const result = await startComposedEngine({
    paths: enginePaths(home),
    version: "9.9.9-test",
    dev: false,
    secureDir: async () => {},
    shutdown,
    log: () => {},
    spawnHelper: o.spawnHelper ?? null,
    adapters: {
      codex: counted(
        createFakeAdapter({ script: o.script, closeGraceMs: 300 }),
        counts,
        processes,
        o.detectDelayMs,
      ),
    },
    ...(o.timings ? { timings: o.timings } : {}),
    ...(o.ws ? { ws: o.ws } : {}),
    ...(o.features ? { features: o.features } : {}),
    ...(o.maxPendingBytes === undefined ? {} : { maxPendingBytes: o.maxPendingBytes }),
    // Tests start work right away, so they wait for the (instant) fake detection by default.
    detectWaitMs: o.detectWaitMs ?? 5_000,
  });
  if (result.kind !== "ready") throw new Error("the test engine found its lock taken");
  const { composed } = result;
  const { port, bootstrapSecret } = composed.running.info;

  const http: TestEngine["http"] = (method, path, opts = {}) =>
    new Promise((done, fail) => {
      const headers: Record<string, string> = { ...opts.headers };
      if (opts.secret) headers.authorization = `Bearer ${bootstrapSecret}`;
      const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
      if (body !== undefined) headers["content-type"] = "application/json";
      const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => {
          text += d;
        });
        res.on("end", () =>
          done({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null }),
        );
      });
      req.on("error", fail);
      req.end(body);
    });

  const ticket = async () => {
    const r = await http("POST", "/auth/ticket", { secret: true });
    if (r.status !== 200) throw new Error(`ticket: HTTP ${r.status}`);
    return (r.body as { ticket: string }).ticket;
  };

  return {
    home,
    projectDir,
    port,
    composed,
    shutdown,
    counts,
    processes,
    stops,
    http,
    ticket,
    client: (c = {}) =>
      connect({
        url: `ws://127.0.0.1:${port}/ws`,
        auth: async () => ({ kind: "ticket", ticket: await ticket() }),
        client: { kind: "desktop", version: "9.9.9-test" },
        logger: { warn: () => {} },
        subscriptionGraceMs: 0,
        ...c,
      }),
    stop: () => shutdown.shutdown("test over"),
  };
}

const PRINCIPAL: Principal = { id: "local:test", kind: "local", scopes: [...Scope.options] };

/** Dispatches straight into the engine (not over the wire) and returns `result.result`. */
export async function ok<T = Record<string, string>>(
  e: TestEngine,
  method: string,
  args: unknown,
  expectRev?: number,
): Promise<T> {
  const cmd = { id: randomUUID(), ...(expectRev === undefined ? {} : { expectRev }) };
  const r = await e.composed.engine.dispatch(PRINCIPAL, { method, params: { cmd, args } });
  if (!r.ok) throw new Error(`${method}: ${r.error.message} (${JSON.stringify(r.error.data)})`);
  return (r.result as { result: T }).result;
}

export async function threadOf(e: TestEngine, threadId: string): Promise<ThreadSnapshot> {
  return (await e.composed.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
}

/**
 * Polls `fn` until it returns a truthy value (never a fixed sleep). Inside a test, and without
 * `timeoutMs`, it has no clock of its own: the test's limit (vitest.config.ts) is the one hang
 * detector, and when it ends the test this names the wait that never came true. These waits span
 * Git and processes, which a busy machine slows several times over; a fixed budget per wait failed
 * there although every step arrived (PROGRESS.md, the load flakes). `timeoutMs` is for waits that
 * end in a known time; outside a test the default is 8 s.
 */
export async function until<T>(
  fn: () => Promise<T> | T,
  timeoutMs?: number,
): Promise<NonNullable<T>> {
  // A bounded wait keeps its own clock, also in an afterEach that runs after the test timed out.
  const signal = timeoutMs === undefined ? TestRunner.getCurrentTest()?.context.signal : undefined;
  const end = Date.now() + (timeoutMs ?? (signal ? Number.POSITIVE_INFINITY : 8_000));
  const at = new Error("until() was called here");
  let last: T | undefined;
  for (;;) {
    last = await fn();
    if (last) return last as NonNullable<T>;
    if (signal?.aborted) {
      // Vitest reports only "Test timed out", so say which wait it was.
      console.error(`The test ended while waiting for: ${String(fn)}\n${at.stack ?? ""}`);
      throw new Error("the test ended while waiting");
    }
    if (Date.now() > end) throw new Error("until: timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}
