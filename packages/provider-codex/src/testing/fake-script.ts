// Scripts for the fake app-server (fake-server.ts) and the Codex contract harness. Recorded fixtures
// become turns frame for frame; scenarios a cheap recording can't produce are written by hand in
// the same Codex shapes the recordings show.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildProviderEnv,
  type ContractHarness,
  type ContractScenario,
  createProcessLauncher,
  type Fixture,
  type OpenOptions,
  readFixture,
} from "@mythra/provider-kit";
import { type CodexAdapter, type CodexAdapterOptions, createCodexAdapter } from "../adapter.ts";
import { classify } from "../wire.ts";

export type FakeStep =
  | { out: unknown }
  /** The `turn/start` reply (written automatically before the turn ends if no step does). */
  | { reply: true }
  | { sleep: number }
  /** Waits for the client's response to the server request with this id. */
  | { awaitResponse: number | string }
  | { awaitInterrupt: true }
  | { awaitSteer: true }
  | { exit: number; stderr?: string }
  | { complete: "completed" | "interrupted" | "failed"; error?: unknown };

export interface FakeTurn {
  id: string;
  steps: FakeStep[];
}

export interface FakeServerScript {
  threadId?: string;
  turns: FakeTurn[];
  resumeTurns?: FakeTurn[];
  account?: unknown;
  /** The `account/rateLimits/read` result. */
  rateLimits?: unknown;
  models?: unknown;
  /** The thread's stored provider (`thread/read`, and `thread/resume` when its params name none). */
  modelProvider?: string;
  /** The provider `thread/start|resume` answers with, whatever the params name. */
  startProvider?: string;
  /** The server's own argv, and these variables of its environment, are written here as JSON. */
  probePath?: string;
  probeEnv?: string[];
  /** Every method received is appended here, one per line. */
  logPath?: string;
  /** The folder the server process started in is written here. quirk: CODEX-057 */
  cwdPath?: string;
  /** What `thread/backgroundTerminals/list` reports; `terminate` removes one. quirk: CODEX-051 */
  backgroundTerminals?: { itemId: string; processId: string; command?: string }[];
  /** Exit (code 3) this long after starting. */
  exitAfterMs?: number;
  /** Exit when this method arrives, once per `crashOnceFile`. */
  crashOnMethod?: string;
  crashOnceFile?: string;
}

export const FAKE_SERVER_PATH = fileURLToPath(new URL("./fake-server.ts", import.meta.url));
export const FIXTURES_DIR = fileURLToPath(new URL("../../fixtures/codex/", import.meta.url));

/** A recorded fixture's first turn as fake steps, and the thread it ran on. */
export function turnFromFixture(fx: Fixture): { threadId: string; turn: FakeTurn } {
  let startId: unknown = null;
  let threadId = "";
  let turnId = "";
  const steps: FakeStep[] = [];
  for (const frame of fx.frames) {
    const f = classify(frame.data);
    if (frame.dir === "in") {
      if (f.kind === "request" && f.method === "turn/start" && startId === null) {
        startId = f.id;
        threadId = String(f.params.threadId);
      } else if (startId !== null && f.kind === "request" && f.method === "turn/interrupt") {
        steps.push({ awaitInterrupt: true });
      }
      continue;
    }
    if (startId === null || frame.dir !== "out") continue;
    if (f.kind === "response" && f.id === startId) {
      const r = f.result as { turn?: { id?: string } } | undefined;
      turnId = r?.turn?.id ?? turnId;
      steps.push({ reply: true });
    } else if (f.kind === "notification") {
      steps.push({ out: frame.data });
    } else if (f.kind === "request") {
      steps.push({ out: frame.data }, { awaitResponse: f.id });
    }
  }
  if (!turnId) throw new Error("fixture has no turn/start reply");
  return { threadId, turn: { id: turnId, steps } };
}

export function fixtureTurn(name: string): { threadId: string; turn: FakeTurn } {
  return turnFromFixture(readFixture(join(FIXTURES_DIR, `${name}.jsonl`)));
}

// ── Hand-written Codex frames ──────────────────────────────────────────────────────────────────

const T = "thr-fake-1";
export const note = (method: string, params: Record<string, unknown>, threadId = T): FakeStep => ({
  out: { method, params: { threadId, ...params } },
});
export const started = (turnId: string): FakeStep =>
  note("turn/started", { turn: { id: turnId, items: [], status: "inProgress", error: null } });
export const delta = (turnId: string, itemId: string, text: string): FakeStep =>
  note("item/agentMessage/delta", { turnId, itemId, delta: text });
export const message = (turnId: string, itemId: string, text: string): FakeStep =>
  note("item/completed", { turnId, item: { type: "agentMessage", id: itemId, text } });
export const usage = (turnId: string, input: number, output: number): FakeStep =>
  note("thread/tokenUsage/updated", {
    turnId,
    tokenUsage: {
      total: {
        inputTokens: input,
        cachedInputTokens: 0,
        outputTokens: output,
        reasoningOutputTokens: 0,
      },
      last: {
        inputTokens: input,
        cachedInputTokens: 0,
        outputTokens: output,
        reasoningOutputTokens: 0,
      },
      modelContextWindow: 258400,
    },
  });
const say = (turnId: string, item: string, text: string): FakeStep[] => [
  delta(turnId, item, text),
  message(turnId, item, text),
];

export function contractScripts(): Record<ContractScenario, FakeServerScript> {
  const plain = fixtureTurn("plain");
  const approval = fixtureTurn("approval");
  const interrupt = fixtureTurn("interrupt");
  return {
    stream: { threadId: plain.threadId, turns: [plain.turn] },
    approval: { threadId: approval.threadId, turns: [approval.turn] },
    longTool: { threadId: interrupt.threadId, turns: [interrupt.turn] },
    slow: {
      turns: [
        {
          id: "t-slow",
          steps: [
            { reply: true },
            started("t-slow"),
            delta("t-slow", "m1", "Working…"),
            { sleep: 400 },
            ...say("t-slow", "m1", "Working… done."),
            usage("t-slow", 10, 2),
            { complete: "completed" },
          ],
        },
      ],
    },
    question: {
      turns: [
        {
          id: "t-q",
          steps: [
            { reply: true },
            started("t-q"),
            {
              out: {
                id: 0,
                method: "item/tool/requestUserInput",
                params: {
                  threadId: T,
                  turnId: "t-q",
                  itemId: "ask-1",
                  isBlocking: true,
                  autoResolutionMs: null,
                  questions: [
                    {
                      id: "db",
                      header: "Database",
                      question: "Which database?",
                      isOther: true,
                      isSecret: false,
                      options: [
                        { label: "Postgres", description: "" },
                        { label: "SQLite", description: "" },
                      ],
                    },
                  ],
                },
              },
            },
            { awaitResponse: 0 },
            note("serverRequest/resolved", { requestId: 0 }),
            ...say("t-q", "m1", "Using it."),
            { complete: "completed" },
          ],
        },
      ],
    },
    crash: {
      turns: [
        {
          id: "t-crash",
          steps: [
            { reply: true },
            started("t-crash"),
            delta("t-crash", "m1", "Starting…"),
            { exit: 7, stderr: "fatal: out of memory" },
          ],
        },
      ],
    },
    usageLimit: {
      turns: [
        {
          id: "t-limit",
          steps: [
            { reply: true },
            started("t-limit"),
            note("error", {
              turnId: "t-limit",
              willRetry: false,
              error: {
                message: "You've hit your usage limit.",
                codexErrorInfo: "usageLimitExceeded",
              },
            }),
            {
              complete: "failed",
              error: {
                message: "You've hit your usage limit.",
                codexErrorInfo: "usageLimitExceeded",
              },
            },
          ],
        },
      ],
    },
    resume: {
      threadId: "thr-resumable",
      turns: [
        {
          id: "t-r1",
          steps: [
            { reply: true },
            started("t-r1"),
            note(
              "item/agentMessage/delta",
              { turnId: "t-r1", itemId: "m1", delta: "Noted: 7." },
              "thr-resumable",
            ),
            { complete: "completed" },
          ],
        },
      ],
      resumeTurns: [
        {
          id: "t-r2",
          steps: [
            { reply: true },
            note(
              "item/agentMessage/delta",
              { turnId: "t-r2", itemId: "m2", delta: "It was 7." },
              "thr-resumable",
            ),
            { complete: "completed" },
          ],
        },
      ],
    },
    steer: {
      turns: [
        {
          id: "t-steer",
          steps: [
            { reply: true },
            started("t-steer"),
            delta("t-steer", "m1", "Waiting for your note…"),
            { awaitSteer: true },
            ...say("t-steer", "m2", "Got it."),
            { complete: "completed" },
          ],
        },
      ],
    },
  };
}

/** Writes scripts to a temp dir and makes adapters that run the fake server on them. */
export class FakeCodex {
  readonly dir = mkdtempSync(join(tmpdir(), "mythra-codex-fake-"));
  readonly adapters: CodexAdapter[] = [];
  #n = 0;

  adapter(script: FakeServerScript, options: CodexAdapterOptions = {}): CodexAdapter {
    const path = join(this.dir, `script-${++this.#n}.json`);
    writeFileSync(path, JSON.stringify(script));
    const a = createCodexAdapter({
      command: {
        path: process.execPath,
        args: ["--disable-warning=ExperimentalWarning", FAKE_SERVER_PATH, path],
      },
      serverFolder: join(this.dir, "server"),
      supervisorOptions: { idleMs: 0, closeGraceMs: 500, restartGraceMs: 20 },
      ...options,
    });
    this.adapters.push(a);
    return a;
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  async cleanup(): Promise<void> {
    await Promise.all(this.adapters.map((a) => a.dispose()));
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export function fakeOpenOptions(extra: Partial<OpenOptions> = {}): OpenOptions {
  return {
    cwd: process.cwd(),
    model: "fake-codex",
    effort: "low",
    permissionMode: "auto",
    env: buildProviderEnv({ parent: process.env }),
    launcher: createProcessLauncher(),
    ...extra,
  };
}

export function codexContractHarness(fake: FakeCodex): ContractHarness {
  const scripts = contractScripts();
  return {
    name: "codex (fake app-server replaying recorded fixtures)",
    open: (scenario) => fake.adapter(scripts[scenario]).open(fakeOpenOptions()),
    resume: (sessionId) => fake.adapter(scripts.resume).resume(sessionId, fakeOpenOptions()),
  };
}
