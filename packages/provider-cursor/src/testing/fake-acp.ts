// A fake `cursor-agent acp` for tests: a Node child speaking ACP's newline-delimited JSON-RPC the
// way Cursor's build does, playing a script of hand-written frames or a fixture's turn.
//   node fake-acp.ts <script.json>
// This file has no workspace imports so it starts fast under type stripping.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import type { FakeAcpScript, FakeStep, FakeTurn } from "./fake-script.ts";

type Json = Record<string, unknown>;

const script = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as FakeAcpScript;
const DEFAULT_SESSION = "0b7c7f3e-6d0e-4c43-9a51-6f1f0d2a9c11";
const models = (script.models ?? [
  { value: "fake-fast", name: "Fake Fast", configOptions: [] },
]) as { value: string; name: string; configOptions?: Json[] }[];
let sessionId = script.sessionId ?? DEFAULT_SESSION;
let turns: FakeTurn[] = [...script.turns];
let model = models[0]?.value ?? "";
let cancelled = false;
let waiter: (() => void) | null = null;
const answered = new Set<string>();

const write = (frame: Json): undefined => {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
};
const wake = () => {
  const w = waiter;
  waiter = null;
  w?.();
};
const waitUntil = async (cond: () => boolean) => {
  while (!cond()) await new Promise<void>((r) => (waiter = r));
};

if (script.cwdPath) writeFileSync(script.cwdPath, process.cwd());
if (script.pidPath) writeFileSync(script.pidPath, String(process.pid));
if (script.envPath) {
  const seen = Object.entries(process.env).filter(([k]) => /^(CURSOR_|NO_COLOR$)/i.test(k));
  writeFileSync(script.envPath, JSON.stringify(Object.fromEntries(seen)));
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.trim()) handle(JSON.parse(line) as Json);
  }
});
process.stdin.on("end", () => {
  // The real CLI keeps running after stdin closes.
  // quirk: CURSOR-014
  if (script.lingerOnEof) setInterval(() => {}, 60_000);
  else process.exit(0);
});

function sessionResult(): Json {
  const current = models.find((m) => m.value === model);
  return {
    sessionId,
    modes: {
      currentModeId: "agent",
      availableModes: [
        { id: "agent", name: "Agent" },
        { id: "plan", name: "Plan" },
        { id: "ask", name: "Ask" },
      ],
    },
    configOptions: [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: model,
        options: models.map((m) => ({ value: m.value, name: m.name })),
      },
      ...(current?.configOptions ?? []),
    ],
  };
}

function handle(msg: Json): undefined {
  const method = typeof msg.method === "string" ? msg.method : null;
  const id = msg.id as number | string | undefined;
  if (script.logPath) appendFileSync(script.logPath, `${JSON.stringify(msg)}\n`);
  if (!method) {
    answered.add(String(id));
    wake();
    return;
  }
  const params = (msg.params ?? {}) as Json;
  if (id === undefined) {
    if (method === "session/cancel") {
      cancelled = true;
      wake();
    }
    return;
  }
  const reply = (result: unknown) => write({ id, result });
  const fail = (code: number, message: string, data?: unknown) =>
    write({ id, error: { code, message, ...(data === undefined ? {} : { data }) } });
  const signedOut = () =>
    fail(-32000, "Authentication required", {
      message: "Authentication required. Please run 'agent login' first.",
    });
  switch (method) {
    case "initialize":
      return reply({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true, sse: true },
          promptCapabilities: {
            audio: false,
            embeddedContext: false,
            image: script.images ?? true,
          },
          sessionCapabilities: { list: {} },
        },
        authMethods: [{ id: "cursor_login", name: "Cursor Login" }],
      });
    case "cursor/list_available_models":
      return script.signedOut ? signedOut() : reply({ models });
    case "session/new":
      if (script.signedOut) return signedOut();
      return reply(sessionResult());
    case "session/load": {
      if (script.signedOut) return signedOut();
      const wanted = String(params.sessionId);
      if (!(script.knownSessions ?? []).includes(wanted)) {
        return fail(-32602, "Invalid params", { message: `Session ${wanted} not found` });
      }
      sessionId = wanted;
      turns = [...(script.resumeTurns ?? [])];
      const history = script.history ?? [
        { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Remember 7." } },
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Noted: 7." } },
      ];
      for (const update of history)
        write({ method: "session/update", params: { sessionId, update } });
      return reply(sessionResult());
    }
    case "session/set_mode":
      return reply({});
    case "session/set_config_option": {
      if (params.configId === "model") {
        if (!models.some((m) => m.value === params.value)) {
          return fail(-32602, "Invalid params", {
            message: `Invalid model value: ${String(params.value)}`,
          });
        }
        model = String(params.value);
      }
      return reply({ configOptions: sessionResult().configOptions });
    }
    case "session/prompt":
      void play(id);
      return;
    default:
      return fail(-32601, "Method not found", { method });
  }
}

async function play(promptId: number | string): Promise<void> {
  cancelled = false;
  const turn = turns.shift() ?? { steps: [{ end: "end_turn" }] };
  for (const step of turn.steps) {
    if (cancelled) break;
    if (await run(step, promptId)) return;
  }
  write({ id: promptId, result: { stopReason: cancelled ? "cancelled" : "end_turn" } });
}

/** True once the step answered the prompt. */
async function run(step: FakeStep, promptId: number | string): Promise<boolean> {
  if ("update" in step) {
    write({ method: "session/update", params: { sessionId, update: step.update } });
  } else if ("out" in step) {
    write(step.out as Json);
  } else if ("awaitResponse" in step) {
    await waitUntil(() => cancelled || answered.has(String(step.awaitResponse)));
  } else if ("sleep" in step) {
    let done = false;
    setTimeout(() => {
      done = true;
      wake();
    }, step.sleep);
    await waitUntil(() => done || cancelled);
  } else if ("awaitCancel" in step) {
    await waitUntil(() => cancelled);
  } else if ("exit" in step) {
    if (step.stderr) process.stderr.write(`${step.stderr}\n`);
    process.stdout.write("", () => process.exit(step.exit));
    await new Promise(() => {});
  } else if ("end" in step) {
    write({ id: promptId, result: { stopReason: cancelled ? "cancelled" : step.end } });
    return true;
  } else {
    write({ id: promptId, error: step.fail });
    return true;
  }
  return false;
}
