// For a recorder that starts the real Claude Code without paying for a turn: a loopback stand-in for
// the Messages API that plays the model from a script, a proxy that refuses every outside
// connection, and the scrubbing of what's kept (record-permissions.ts). Each request is noted by
// kind and by whether it carried the expected key, never with a header's value.
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { join } from "node:path";

export type Json = Record<string, unknown>;

export interface Step {
  tool: string;
  input: Json;
}

export interface Script {
  /** The main agent's calls, in order. */
  main: Step[];
  /** A sub-agent's calls, in order. */
  sub: (background: boolean) => Step[];
  /** Text in a sub-agent's first message (its prompt), and in a background one's, too. */
  marker: string;
  backgroundMarker: string;
}

export interface Upstream {
  path: string;
  keyIsDecoy: boolean;
  authorization: boolean;
  kind: string;
}

export interface SubResult {
  agent: "foreground" | "background";
  tool: string;
  input: Json;
  error: boolean;
  text: string;
}

export interface StandIn {
  script: Script | null;
  /** The key a request should carry as `x-api-key`. */
  key: string;
  upstream: Upstream[];
  /** What the sub-agents' calls returned, from their own requests: a background one's aren't in
   *  the stream. */
  subResults: SubResult[];
  /** The tools the main agent's latest request offered, by name. */
  offered?: string[];
}

/** A proxy that refuses every connection and notes where it was going. */
export function refusingProxy(refused: Set<string>): Server {
  const proxy = createServer((req, res) => {
    refused.add(String(req.headers.host ?? req.url));
    res.writeHead(403).end();
  });
  proxy.on("connect", (req, socket) => {
    refused.add(String(req.url));
    socket.on("error", () => {});
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  proxy.on("clientError", (_err, socket) => socket.destroy());
  return proxy;
}

export const listen = (s: Server) =>
  new Promise<number>((ok) =>
    s.listen(0, "127.0.0.1", () => ok((s.address() as { port: number }).port)),
  );

/** The requests a stand-in served, by kind, and how the key came with them. */
export function upstreamSummary(list: Upstream[]): Json {
  const requests: Record<string, number> = {};
  for (const u of list) requests[u.kind] = (requests[u.kind] ?? 0) + 1;
  return {
    requests,
    everyRequestCarriedTheKey: list.every((u) => u.keyIsDecoy),
    authorizationHeader: list.some((u) => u.authorization),
  };
}

export const slash = (p: string) => p.replace(/\\/g, "/");

/** One line for a call's input: the command, the path, or the prompt. */
export const summary = (input: Json) =>
  slash(String(input.command ?? input.file_path ?? input.prompt ?? JSON.stringify(input)));

/** Every string in `value` with each `from` (in either slash) replaced by its `to`. */
export function scrub(value: unknown, pairs: [string, string][]): unknown {
  const all = pairs.flatMap(([from, to]): [string, string][] => [
    [from, to],
    [slash(from), to],
  ]);
  const fix = (s: string) => all.reduce((acc, [from, to]) => acc.split(from).join(to), s);
  return JSON.parse(JSON.stringify(value), (_k, v) => (typeof v === "string" ? fix(v) : v));
}

/** The files under `dir` that contain `text`, relative to it. */
export function findText(dir: string, text: string): string[] {
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (readFileSync(p).includes(text)) hits.push(p.slice(dir.length));
    }
  };
  if (existsSync(dir)) walk(dir);
  return hits;
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b: Json) => (typeof b?.text === "string" ? b.text : "")).join("");
}

function toolResults(messages: Json[]): Json[] {
  return messages.flatMap((m) =>
    m.role === "user" && Array.isArray(m.content)
      ? (m.content as Json[]).filter((b) => b?.type === "tool_result")
      : [],
  );
}

function message(model: string, block: Json, stop: string): Json {
  return {
    id: `msg_${randomBytes(6).toString("hex")}`,
    type: "message",
    role: "assistant",
    model,
    content: [block],
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

function streamOf(msg: Json): string {
  const block = (msg.content as Json[])[0] as Json;
  const tool = block.type === "tool_use";
  const delta = tool
    ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
    : { type: "text_delta", text: block.text };
  return [
    { type: "message_start", message: { ...msg, content: [], stop_reason: null } },
    {
      type: "content_block_start",
      index: 0,
      content_block: tool ? { ...block, input: {} } : { type: "text", text: "" },
    },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: msg.stop_reason, stop_sequence: null },
      usage: { output_tokens: 5 },
    },
    { type: "message_stop" },
  ]
    .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    .join("");
}

/** The model's next turn: the script's next call (one per tool result so far), or "done". */
function answer(state: StandIn, json: Json): { kind: string; msg: Json } {
  const model = String(json.model ?? "claude-haiku");
  const messages = Array.isArray(json.messages) ? (json.messages as Json[]) : [];
  const tools = Array.isArray(json.tools) ? (json.tools as Json[]) : [];
  const script = state.script;
  // Titles, summaries and other side requests carry no tools: they get a word.
  if (!script || !tools.some((t) => t?.name === "Bash" || t?.name === "Write")) {
    return { kind: "auxiliary", msg: message(model, { type: "text", text: "ok" }, "end_turn") };
  }
  const first = textOf(messages[0]?.content);
  const sub = first.includes(script.marker);
  const background = first.includes(script.backgroundMarker);
  if (!sub) state.offered = tools.map((t) => String(t.name));
  const steps = sub ? script.sub(background) : script.main;
  const results = toolResults(messages);
  const i = results.length;
  // The newest tool result is the previous step's: Claude Code puts reminders after it.
  const latest = results.at(-1);
  const prev = steps[i - 1];
  if (sub && latest && prev) {
    state.subResults.push({
      agent: background ? "background" : "foreground",
      tool: prev.tool,
      input: prev.input,
      error: latest.is_error === true,
      text: textOf(latest.content).slice(0, 160),
    });
  }
  const step = steps[i];
  const id = `toolu_${sub ? "s" : "m"}${String(i).padStart(2, "0")}_${randomBytes(4).toString("hex")}`;
  const msg = step
    ? message(model, { type: "tool_use", id, name: step.tool, input: step.input }, "tool_use")
    : message(model, { type: "text", text: sub ? "sub done" : "done" }, "end_turn");
  return { kind: sub ? "subagent" : "main", msg };
}

/** The stand-in: `ANTHROPIC_BASE_URL` points Claude Code at it. */
export function standIn(state: StandIn): Server {
  return createServer((req: IncomingMessage, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      const path = req.url ?? "";
      const note = (kind: string) =>
        state.upstream.push({
          path: path.split("?")[0] ?? path,
          keyIsDecoy: req.headers["x-api-key"] === state.key,
          // Whether one came, never its value: a sign-in's token must not be kept anywhere.
          authorization: req.headers.authorization !== undefined,
          kind,
        });
      const json = (status: number, data: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (req.method === "GET" && path.startsWith("/v1/models")) {
        note("models");
        return json(200, { data: [], has_more: false });
      }
      if (!path.startsWith("/v1/messages") || path.includes("count_tokens")) {
        note(path.includes("count_tokens") ? "count_tokens" : "other");
        return json(200, { input_tokens: 10 });
      }
      const request = JSON.parse(body || "{}") as Json;
      const { kind, msg } = answer(state, request);
      note(kind);
      if (request.stream !== true) return json(200, msg);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(streamOf(msg));
    });
  });
}
