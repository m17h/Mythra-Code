// Feature test harness: a real engine on a temp data dir with the feature ports wired in, the
// scripted fake provider behind the adapter port (codex bills an API key, claude a subscription),
// the Node spawner for Run, an in-memory voice key and a fake voice upstream, and a temp home
// folder for Agent Relay. No paid calls, nothing outside the temp folder.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engine } from "@mythra/core";
import { DB_WORKER, newStore } from "@mythra/core/testing";
import { createNodeSpawner } from "@mythra/exec";
import { initRepo } from "@mythra/git/testing";
import { type CommandName, type Principal, type ProviderId, Scope } from "@mythra/protocol";
import {
  buildProviderEnv,
  createFakeAdapter,
  createProcessLauncher,
  type FakeScript,
  type OpenOptions,
  type ProviderAdapter,
  type ProviderCreditsSource,
  type ProviderLimitsSource,
  type ProviderModel,
  type UpdateSupport,
} from "@mythra/provider-kit";
import type { RelayEnv } from "@mythra/relay";
import { memoryBackend, type SecretBackend } from "@mythra/voice";
import { TestRunner } from "vitest";
import type { GitHubDeps } from "./github.ts";
import type { Launcher } from "./host-open.ts";
import { createFeaturePorts } from "./index.ts";
import type { UsageHistoryOptions } from "./usage-history.ts";

export const principal: Principal = { id: "local:test", kind: "local", scopes: [...Scope.options] };

const TURNS: FakeScript["turns"] = [];

export interface HarnessOptions {
  /** The project folder is a Git repository with one commit. */
  git?: boolean;
  /** More files in the project folder from the start, in that commit too. */
  files?: Record<string, string>;
  /** Overrides for the claude fake's script (codex keeps the default "ok" turns). */
  claude?: Partial<FakeScript>;
  /** Overrides for the codex fake's script. */
  codex?: Partial<FakeScript>;
  /** The models each fake lists ("fake-model" otherwise). */
  models?: Partial<Record<"codex" | "claude", ProviderModel[]>>;
  /** A generated title call's time limit (the feature's default otherwise). */
  titleTimeoutMs?: number;
  /** Mythra's agent tools as the engine hands them to sessions (none otherwise). */
  agentTools?: engine.AgentToolsPort;
  /** Starts programs for `host.open*` (the real detached launcher otherwise). */
  launcher?: Launcher;
  /** The voice key's store (a fresh in-memory one otherwise), and what a key change calls. */
  voice?: { backend?: SecretBackend; keyChanged?: () => Promise<void> };
  /** The entries of the keys Claude and Codex can bill (none otherwise). */
  providerKeys?: Partial<Record<ProviderId, SecretBackend>>;
  /** Mythra's sign-in to GitHub, at a stand-in for it (off otherwise). */
  github?: GitHubDeps;
  /** Land's runners: a fake `gh` (the real `git` and `gh` from PATH otherwise). */
  land?: Partial<engine.LandTools>;
  /** The credits left on the codex fake's key (it reports none otherwise). */
  credits?: ProviderCreditsSource;
  /** The claude fake's plan limits (it reports none otherwise). */
  limits?: ProviderLimitsSource;
  /** The usage history, on logs in the temp folder (off otherwise). */
  usageHistory?: UsageHistoryOptions;
  /** Each fake's program and its updates (none otherwise). */
  programs?: Partial<Record<"codex" | "claude", UpdateSupport>>;
  updateTimeoutMs?: number;
  /** Gets the done criteria of items sent from a plan (`criteria.pin` otherwise). */
  criteria?: engine.CriteriaSeeder;
}

/** A provider session the engine opened or resumed, as the adapter received it. */
export interface OpenedCall {
  provider: "codex" | "claude";
  resumeId: string | null;
  options: OpenOptions;
}

export interface UpstreamCall {
  url: string;
  authorization: string | null;
}

export class FeatureHarness {
  readonly root = mkdtempSync(join(tmpdir(), "mythra-features-"));
  readonly dataDir = join(this.root, "data");
  readonly projectDir = join(this.root, "project");
  readonly relayEnv: RelayEnv;
  readonly errors: { message: string; err?: unknown }[] = [];
  readonly upstream: UpstreamCall[] = [];
  readonly opened: OpenedCall[] = [];
  /** The providers re-detected after their own key changed, in order. */
  readonly keyChanges: ProviderId[] = [];
  /** The providers re-detected after an update of their program. */
  readonly programChanges: ProviderId[] = [];
  /** What the fake voice upstream answers. */
  respond: () => Response | Promise<Response> = () => Response.json({ text: "hello there" });
  features!: Partial<engine.FeaturePorts>;
  engine!: engine.Engine;
  /** What the engine handed the feature ports at attach (leases, commits). */
  host!: engine.FeatureHost;
  readonly #o: HarnessOptions;

  constructor(o: HarnessOptions = {}) {
    this.#o = o;
    mkdirSync(this.projectDir, { recursive: true });
    writeFileSync(join(this.projectDir, "notes.txt"), "hello\n");
    for (const [name, text] of Object.entries(o.files ?? {})) {
      writeFileSync(join(this.projectDir, name), text);
    }
    if (o.git) initRepo(this.projectDir);
    const home = join(this.root, "home");
    mkdirSync(home, { recursive: true });
    this.relayEnv = {
      home,
      platform: process.platform,
      appData: join(home, "AppData", "Roaming"),
      codexHome: join(home, ".codex"),
    };
  }

  static async start(o: HarnessOptions = {}): Promise<FeatureHarness> {
    const h = new FeatureHarness(o);
    await h.boot();
    return h;
  }

  async boot(): Promise<void> {
    const fake = (
      provider: OpenedCall["provider"],
      billing: "apiKey" | "subscription",
      extra: Partial<FakeScript> = {},
    ): ProviderAdapter => {
      const a = createFakeAdapter({
        script: { session: { billing }, turns: TURNS, ...extra },
        closeGraceMs: 300,
        ...(this.#o.models?.[provider] ? { models: this.#o.models[provider] } : {}),
      });
      return {
        ...a,
        ...(provider === "codex" && this.#o.credits ? { credits: this.#o.credits } : {}),
        ...(this.#o.programs?.[provider] ? { updates: this.#o.programs[provider] } : {}),
        ...(provider === "claude" && this.#o.limits ? { limits: this.#o.limits } : {}),
        open: (o) => {
          this.opened.push({ provider, resumeId: null, options: o });
          return a.open(o);
        },
        resume: (id, o) => {
          this.opened.push({ provider, resumeId: id, options: o });
          return a.resume(id, o);
        },
      };
    };
    const providers = engine.createAdapterProviderPort({
      adapters: {
        codex: fake("codex", "apiKey", this.#o.codex),
        claude: fake("claude", "subscription", this.#o.claude),
      },
      launcher: createProcessLauncher(),
      env: buildProviderEnv({ parent: process.env }),
    });
    await providers.refresh();
    const fetch = async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      this.upstream.push({ url: String(url), authorization: headers.get("authorization") });
      return this.respond();
    };
    this.features = createFeaturePorts({
      dataDir: this.dataDir,
      spawner: createNodeSpawner(),
      stopGraceMs: 300,
      voice: {
        backend: this.#o.voice?.backend ?? memoryBackend(),
        fetch: fetch as typeof globalThis.fetch,
        ...(this.#o.voice?.keyChanged ? { keyChanged: this.#o.voice.keyChanged } : {}),
      },
      providerKeys: {
        backends: this.#o.providerKeys ?? {},
        changed: async (provider) => {
          this.keyChanges.push(provider);
        },
      },
      relay: { env: this.relayEnv, watch: false },
      timeZone: "UTC",
      findTimeoutMs: 15_000,
      titleTimeoutMs: this.#o.titleTimeoutMs,
      launcher: this.#o.launcher,
      usageHistory: this.#o.usageHistory,
      github: this.#o.github,
      ...(this.#o.programs
        ? {
            programUpdates: {
              changed: async (provider) => {
                this.programChanges.push(provider);
              },
              timeoutMs: this.#o.updateTimeoutMs,
            },
          }
        : {}),
    });
    // One object serves the ports; catch the host it's attached to.
    const port = this.features.checks as engine.FeaturePort;
    const attach = port.attach?.bind(port);
    port.attach = async (host) => {
      this.host = host;
      await attach?.(host);
    };
    await newStore(this.dataDir);
    this.engine = await engine.createEngine({
      dataDir: this.dataDir,
      providers,
      exec: { isAlive: async () => false, killTree: async () => {} },
      features: this.features,
      ...(this.#o.agentTools ? { agentTools: this.#o.agentTools } : {}),
      ...(this.#o.land ? { land: this.#o.land } : {}),
      ...(this.#o.criteria ? { criteria: this.#o.criteria } : {}),
      storeWorkerUrl: DB_WORKER,
      onError: (message, err) => this.errors.push({ message, err }),
    });
  }

  dispatch(method: CommandName, args: unknown, o: { expectRev?: number } = {}) {
    const cmd = {
      id: randomUUID(),
      ...(o.expectRev === undefined ? {} : { expectRev: o.expectRev }),
    };
    return this.engine.dispatch(principal, { method, params: { cmd, args } });
  }

  async ok<T = Record<string, string>>(
    method: CommandName,
    args: unknown,
    o: { expectRev?: number } = {},
  ): Promise<T> {
    const r = await this.dispatch(method, args, o);
    if (!r.ok) throw new Error(`${method}: ${r.error.message} (${JSON.stringify(r.error.data)})`);
    return (r.result as { result: T }).result;
  }

  async query<T>(method: string, params: unknown): Promise<T> {
    const r = await this.engine.dispatch(principal, { method, params });
    if (!r.ok) throw new Error(`${method}: ${r.error.message} (${JSON.stringify(r.error.data)})`);
    return r.result as T;
  }

  async rev(table: "projects" | "settings", id?: string): Promise<number> {
    const row = await this.engine.store.get<{ rev: number }>(
      `SELECT rev FROM ${table} WHERE ${id ? "id = ?" : "id = 1"}`,
      id ? [id] : [],
    );
    return row?.rev ?? 0;
  }

  /** A trusted project in the temp folder. */
  async project(): Promise<string> {
    const { projectId } = await this.ok<{ projectId: string }>("project.add", {
      path: this.projectDir,
    });
    await this.ok(
      "project.trust",
      { projectId, trusted: true },
      { expectRev: await this.rev("projects", projectId) },
    );
    return projectId;
  }

  async thread(projectId: string, provider: "codex" | "claude" = "codex", text?: string) {
    return this.ok<{ threadId: string; turnId: string | null }>("thread.create", {
      projectId,
      binding: { provider, model: "fake-model", permissionMode: "ask" },
      checkout: { kind: "projectFolder" },
      ...(text === undefined ? {} : { message: { text } }),
    });
  }

  /** Closes the engine and starts a new one on the same data folder, as a restart does. */
  async restart(): Promise<void> {
    await this.engine.close();
    await this.boot();
  }

  async close(): Promise<void> {
    await this.engine.close();
    rmSync(this.root, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * Polls `fn` until it returns a truthy value (never a fixed sleep). Inside a test, and without
 * `timeoutMs`, it has no clock of its own: the test's limit (vitest.config.ts) is the one hang
 * detector, and when it ends the test this names the wait that never came true. These waits span
 * Git and processes, which a busy machine slows several times over; a fixed budget per wait failed
 * there although every step arrived (PROGRESS.md, the load flakes). `timeoutMs` is for waits that
 * end in a known time; outside a test the default is 10 s.
 */
export async function until<T>(
  fn: () => Promise<T> | T,
  timeoutMs?: number,
): Promise<NonNullable<T>> {
  // A bounded wait keeps its own clock, also in an afterEach that runs after the test timed out.
  const signal = timeoutMs === undefined ? TestRunner.getCurrentTest()?.context.signal : undefined;
  const end = Date.now() + (timeoutMs ?? (signal ? Number.POSITIVE_INFINITY : 10_000));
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
    if (Date.now() > end) throw new Error(`timed out; last value: ${JSON.stringify(last)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
