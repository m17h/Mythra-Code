// Scripts for the fake `cursor-agent acp` (fake-acp.ts) and the Cursor contract harness. Fixture
// turns are replayed frame for frame; scenarios no fixture covers are written by hand in the same
// ACP shapes Cursor's own code sends.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildProviderEnv,
  builtScript,
  type ContractHarness,
  type ContractScenario,
  createProcessLauncher,
  type Fixture,
  type OpenOptions,
  readFixture,
} from "@mythra/provider-kit";
import { type CursorAdapter, type CursorAdapterOptions, createCursorAdapter } from "../adapter.ts";
import { classify } from "../wire.ts";

export type FakeStep =
  /** A `session/update` notification with this update. */
  | { update: Record<string, unknown> }
  /** A frame written as is (fixture frames). */
  | { out: unknown }
  /** Waits for the client's answer to the agent request with this id. */
  | { awaitResponse: number | string }
  | { sleep: number }
  /** Waits for `session/cancel`. */
  | { awaitCancel: true }
  | { exit: number; stderr?: string }
  /** The prompt's reply. */
  | { end: string }
  | { fail: { code: number; message: string; data?: unknown } };

export interface FakeTurn {
  steps: FakeStep[];
}

export interface FakeAcpScript {
  sessionId?: string;
  turns: FakeTurn[];
  /** Sessions `session/load` finds; the turns after a load. */
  knownSessions?: string[];
  resumeTurns?: FakeTurn[];
  /**
   * Updates `session/load` replays before its reply, like Cursor.
   * quirk: CURSOR-010
   */
  history?: Record<string, unknown>[];
  /** `cursor/list_available_models` entries. */
  models?: unknown[];
  /** Every request answers "Authentication required", like a signed-out CLI. */
  signedOut?: boolean;
  /** `promptCapabilities.image`. Default true. */
  images?: boolean;
  /** Every frame received is appended here, one JSON line each. */
  logPath?: string;
  /** The process's folder, its `CURSOR_*` / `NO_COLOR` variables and its pid are written here. */
  cwdPath?: string;
  envPath?: string;
  pidPath?: string;
  /**
   * Keeps running after stdin closes, like the real CLI.
   * quirk: CURSOR-014
   */
  lingerOnEof?: boolean;
}

export const FAKE_ACP_PATH = builtScript(new URL("./fake-acp.ts", import.meta.url));
export const FIXTURES_DIR = fileURLToPath(new URL("../../fixtures/cursor/", import.meta.url));
export const FAKE_VERSION = "2026.08.11-fake";
export const FAKE_SESSION = "0b7c7f3e-6d0e-4c43-9a51-6f1f0d2a9c11";

export const FAKE_MODELS = [
  { value: "fake-fast", name: "Fake Fast", configOptions: [] },
  {
    value: "fake-smart",
    name: "Fake Smart",
    configOptions: [
      {
        id: "reasoning",
        name: "Reasoning",
        category: "thought_level",
        type: "select",
        currentValue: "medium",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ],
      },
    ],
  },
];

/** A fixture's first prompt as fake steps, and the session it ran in. */
export function turnFromFixture(fx: Fixture): { sessionId: string; turn: FakeTurn } {
  let promptId: unknown = null;
  let sessionId = "";
  const steps: FakeStep[] = [];
  for (const frame of fx.frames) {
    const f = classify(frame.data);
    if (frame.dir === "in") {
      if (f.kind === "request" && f.method === "session/prompt" && promptId === null) {
        promptId = f.id;
        sessionId = String(f.params.sessionId);
      } else if (promptId !== null && f.kind === "notification" && f.method === "session/cancel") {
        steps.push({ awaitCancel: true });
      }
      continue;
    }
    if (promptId === null || frame.dir !== "out") continue;
    if (f.kind === "response" && f.id === promptId) {
      if (f.error) steps.push({ fail: f.error });
      else steps.push({ end: String((f.result as { stopReason?: unknown }).stopReason) });
      break;
    }
    if (f.kind === "notification") steps.push({ out: frame.data });
    else if (f.kind === "request") steps.push({ out: frame.data }, { awaitResponse: f.id });
  }
  if (promptId === null) throw new Error("fixture has no session/prompt");
  return { sessionId, turn: { steps } };
}

export function fixtureTurn(name: string): { sessionId: string; turn: FakeTurn } {
  return turnFromFixture(readFixture(join(FIXTURES_DIR, `${name}.jsonl`)));
}

// ── Hand-written Cursor frames ─────────────────────────────────────────────────────────────────

const chunk = (sessionUpdate: string, text: string): FakeStep => ({
  update: { sessionUpdate, content: { type: "text", text } },
});
export const say = (text: string): FakeStep => chunk("agent_message_chunk", text);
export const think = (text: string): FakeStep => chunk("agent_thought_chunk", text);
export const request = (
  id: number,
  method: string,
  params: Record<string, unknown>,
): FakeStep[] => [
  { out: { jsonrpc: "2.0", id, method, params: { sessionId: FAKE_SESSION, ...params } } },
  { awaitResponse: id },
];

export function contractScripts(): Record<ContractScenario, FakeAcpScript> {
  const plain = fixtureTurn("plain");
  const approval = fixtureTurn("approval");
  const interrupt = fixtureTurn("interrupt");
  const usageLimit = fixtureTurn("usage-limit");
  const slow = { steps: [think("Working…"), { sleep: 400 }, say("Done."), { end: "end_turn" }] };
  return {
    stream: { sessionId: plain.sessionId, turns: [plain.turn] },
    approval: { sessionId: approval.sessionId, turns: [approval.turn] },
    longTool: { sessionId: interrupt.sessionId, turns: [interrupt.turn] },
    usageLimit: { sessionId: usageLimit.sessionId, turns: [usageLimit.turn] },
    slow: { turns: [slow] },
    steer: { turns: [slow] },
    question: {
      turns: [
        {
          steps: [
            ...request(0, "cursor/ask_question", {
              toolCallId: "tool_ask_1",
              title: "Database",
              questions: [
                {
                  id: "db",
                  prompt: "Which database?",
                  options: [
                    { id: "pg", label: "Postgres" },
                    { id: "sqlite", label: "SQLite" },
                  ],
                  allowMultiple: false,
                },
              ],
            }),
            say("Using it."),
            { end: "end_turn" },
          ],
        },
      ],
    },
    crash: {
      turns: [{ steps: [say("Starting…"), { exit: 7, stderr: "fatal: out of memory" }] }],
    },
    resume: {
      knownSessions: [FAKE_SESSION],
      turns: [{ steps: [say("Noted: 7."), { end: "end_turn" }] }],
      resumeTurns: [{ steps: [say("It was 7."), { end: "end_turn" }] }],
    },
  };
}

/** Writes scripts to a temp folder and makes adapters that run the fake on them. */
export class FakeCursor {
  readonly dir = mkdtempSync(join(tmpdir(), "mythra-cursor-fake-"));
  readonly work = join(this.dir, "work");
  readonly adapters: CursorAdapter[] = [];
  #n = 0;

  constructor() {
    mkdirSync(this.work, { recursive: true });
  }

  /** The user's own Cursor folders live in the temp folder too: tests never read the real ones. */
  get userEnv(): Record<string, string> {
    return {
      APPDATA: join(this.dir, "user", "AppData", "Roaming"),
      LOCALAPPDATA: join(this.dir, "user", "AppData", "Local"),
    };
  }

  adapter(script: FakeAcpScript, options: CursorAdapterOptions = {}): CursorAdapter {
    const path = join(this.dir, `script-${++this.#n}.json`);
    writeFileSync(path, JSON.stringify(script));
    const a = createCursorAdapter({
      command: {
        path: process.execPath,
        args: ["--disable-warning=ExperimentalWarning", FAKE_ACP_PATH, path],
        version: FAKE_VERSION,
      },
      home: join(this.dir, "mythra-cursor"),
      homeDir: join(this.dir, "user"),
      userEnv: this.userEnv,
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

export function fakeOpenOptions(fake: FakeCursor, extra: Partial<OpenOptions> = {}): OpenOptions {
  return {
    cwd: fake.work,
    model: "fake-fast",
    permissionMode: "autoEdit",
    env: buildProviderEnv({ parent: process.env }),
    launcher: createProcessLauncher(),
    ...extra,
  };
}

export function cursorContractHarness(fake: FakeCursor): ContractHarness {
  const scripts = contractScripts();
  return {
    name: "cursor (fake ACP server replaying fixtures)",
    // Cursor's ACP server reports no token usage.
    // quirk: CURSOR-009
    reportsUsage: false,
    open: (scenario) => fake.adapter(scripts[scenario]).open(fakeOpenOptions(fake)),
    resume: (sessionId) => fake.adapter(scripts.resume).resume(sessionId, fakeOpenOptions(fake)),
  };
}
