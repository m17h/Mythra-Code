// The engine's `/mcp` endpoint (subagents.md §2, PLAN M3.5/M3.11): MCP over Streamable HTTP on the
// loopback server, stateless (no `Mcp-Session-Id`), one JSON reply per POST. Each provider
// session gets its own bearer token when it opens (`agentTools`), scoped to that thread and session
// generation and revoked when the session closes. The bootstrap server checks Host and Origin
// before this handler runs; the handler checks the token itself (route auth "none").
import type { IncomingMessage, ServerResponse } from "node:http";
import type { engine } from "@mythra/core";
import { MCP_INSTRUCTIONS_HEADER } from "@mythra/provider-kit";
import { ALWAYS_LOAD, ALWAYS_LOAD_FOR_ALL, agentInstructions } from "./descriptions.ts";
import {
  bearerOf,
  createTokenRegistry,
  type RegistryOptions,
  type TokenRegistry,
} from "./registry.ts";
import { handleMessage, type JsonRpcReply, SERVER_NAME, SUPPORTED_VERSIONS } from "./rpc.ts";
import type { McpEngine } from "./tools.ts";

export type McpHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export interface McpEndpointOptions {
  /** The endpoint's full URL once the server listens, e.g. `http://127.0.0.1:<port>/mcp`. */
  url: () => string | null;
  version: string;
  log?: (msg: string) => void;
  registry?: RegistryOptions;
}

export interface McpEndpoint {
  /** Mount at `/mcp` for every method, with auth "none": it checks its own bearer tokens. */
  readonly route: { auth: "none"; handler: McpHandler };
  /** Give it to `createEngine({ agentTools })`: each provider session gets the server and a token. */
  readonly agentTools: engine.AgentToolsPort;
  /** Once the engine exists. Until then sessions open without the tools and calls get 503. */
  attach(engine: McpEngine): void;
  readonly tokens: TokenRegistry;
}

/** A tool's own wait is at most 45 s; the provider's MCP timeout stays far above it (§2.2). */
const TOOL_TIMEOUT_SEC = 3_900;
/** Briefs and messages are up to 120,000 characters; this leaves room for 4-byte UTF-8. */
const MAX_BODY = 1024 * 1024;

export function createMcpEndpoint(o: McpEndpointOptions): McpEndpoint {
  const tokens = createTokenRegistry(o.registry);
  const log = o.log ?? (() => {});
  let attached: McpEngine | null = null;

  /** What a session with this profile gets, minus its credential. */
  const describe = (p: engine.AgentSessionProfile): engine.AgentToolsPreview | null => {
    const url = o.url();
    if (!url || !attached) return null;
    const canDelegate = p.depth < p.maxDepth;
    const chat = p.chat === true;
    return {
      mcpServers: [
        {
          name: SERVER_NAME,
          url,
          toolTimeoutSec: TOOL_TIMEOUT_SEC,
          alwaysLoad: canDelegate ? [...ALWAYS_LOAD] : [...ALWAYS_LOAD_FOR_ALL],
        },
      ],
      instructions: [
        agentInstructions({
          depth: p.depth,
          maxDepth: p.maxDepth,
          canDelegate,
          chat,
          asks: p.asks === true,
        }),
      ],
    };
  };

  const agentTools: engine.AgentToolsPort = {
    sessionOpening(p) {
      const d = describe(p);
      if (!d) return null;
      const { token, ...life } = tokens.mint(p);
      const headers = { Authorization: `Bearer ${token}` };
      return { ...d, mcpServers: d.mcpServers.map((s) => ({ ...s, headers })), ...life };
    },
    preview: describe,
  };

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST") {
      // No server-initiated stream and no sessions to end: GET and DELETE are not offered.
      res.writeHead(405, { allow: "POST", "content-length": 0 }).end();
      return;
    }
    const cred = tokens.resolve(bearerOf(req.headers.authorization));
    if (!cred) {
      // Never echo or log the presented token.
      return send(
        res,
        401,
        { error: "UNAUTHORIZED" },
        { "www-authenticate": 'Bearer realm="mythra"' },
      );
    }
    if (!attached) return send(res, 503, { error: "ENGINE_STARTING" });
    const version = String(req.headers["mcp-protocol-version"] ?? SUPPORTED_VERSIONS[0]);
    if (!SUPPORTED_VERSIONS.includes(version)) {
      return send(res, 400, rpcError(`Unsupported MCP-Protocol-Version: ${version}`, -32600));
    }
    if (
      !String(req.headers["content-type"] ?? "")
        .toLowerCase()
        .includes("application/json")
    ) {
      return send(res, 415, rpcError("Content-Type must be application/json", -32600));
    }
    const body = await readBody(req);
    if (body === "tooLarge") return send(res, 413, rpcError("Request too large", -32600));
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return send(res, 400, rpcError("Parse error", -32700));
    }
    // A tool call's wait ends when the client goes away (Stop, disconnect).
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) abort.abort();
    });
    const instruct = req.headers[MCP_INSTRUCTIONS_HEADER] !== undefined;
    const ctx = { cred, signal: abort.signal, log, version: o.version, instruct };
    const engine = attached;
    const batch = Array.isArray(parsed);
    const replies: JsonRpcReply[] = [];
    for (const m of batch ? (parsed as unknown[]) : [parsed]) {
      const r = await handleMessage(m, engine, ctx);
      if (r) replies.push(r);
    }
    if (res.destroyed) return;
    if (replies.length === 0) {
      res.writeHead(202, { "content-length": 0 }).end();
      return;
    }
    send(res, 200, batch ? replies : replies[0]);
  }

  return {
    route: { auth: "none", handler },
    agentTools,
    attach(e) {
      attached = e;
    },
    tokens,
  };
}

const rpcError = (message: string, code: number) => ({
  jsonrpc: "2.0",
  id: null,
  error: { code, message },
});

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    ...headers,
  });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<string | "tooLarge"> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return "tooLarge";
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
