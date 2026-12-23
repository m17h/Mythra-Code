// A stand-in, on this machine only, for everything Codex would reach, so a recording can run the
// installed app-server for free and offline. It answers OpenAI's device sign-in with a decoy ChatGPT
// login as large as a real one, says which workspace that login belongs to, plays a Responses API
// whose answers the recorder writes, and serves MCP tools. Codex also gets it as its proxy, and it
// refuses every other host, so nothing leaves the machine.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

/** What the model answers to one request. */
type Answer =
  /** `after`: how many milliseconds it thinks first. */
  | { say: string; after?: number }
  /** A tool call; the request that carries its output gets the next answer. MCP tools have a namespace. */
  | { call: string; namespace?: string; args: Record<string, unknown> }
  /** A call of Codex's own `apply_patch`, which takes its input as it is. */
  | { patch: string }
  /** The plan's usage limit is reached, as ChatGPT's backend says it. */
  | { limit: true };

/** What the ChatGPT account has: tools of its apps, each saying it only reads, and plugins. */
interface Account {
  apps: { app: string; tool: string }[];
  plugins: { name: string; version: string }[];
}

export interface Loopback {
  /** Answers for the next model requests, first first. */
  answers: Answer[];
  /** Nothing at first. */
  account: Account;
  /** The tools each model request offered, by name; a namespace's as `namespace.tool`. */
  offered: string[][];
  /** Hosts Codex tried to reach and was refused. */
  refused: Set<string>;
  /** The sign-in server `codex login --experimental_issuer` is pointed at. */
  issuer: string;
  /** Variables that send everything Codex does over the network here. */
  env: Record<string, string>;
  /**
   * The address of an MCP server with these tools (`a` or `a+b`), which say "Done.". With `reads`,
   * each says of itself that it only reads.
   */
  mcp(tools: string, label?: "reads"): string;
  /** The config.toml line that makes this the ChatGPT backend, which knows the login's workspace. */
  backend: string;
  /** Lines that make it the backend and the model provider. */
  config: string;
  close(): Promise<void>;
}

const ACCOUNT = "acct-decoy";
const EMAIL = "decoy@example.invalid";
const DAY = 86_400;

/**
 * A decoy JWT with the claims Codex reads from a ChatGPT login. A real one carries more claims and
 * a longer signature, so `padding` random bytes bring it to a real login's size.
 */
function decoyJwt(padding: number): string {
  const now = Math.floor(Date.now() / 1000);
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = {
    iat: now,
    exp: now + 10 * DAY,
    email: EMAIL,
    "https://api.openai.com/profile": { email: EMAIL, email_verified: true },
    "https://api.openai.com/auth": {
      chatgpt_account_id: ACCOUNT,
      chatgpt_plan_type: "pro",
      chatgpt_user_id: "user-decoy",
      user_id: "user-decoy",
    },
    padding: randomBytes(padding).toString("hex"),
  };
  const signature = randomBytes(256).toString("base64url");
  return `${part({ alg: "RS256", typ: "JWT" })}.${part(claims)}.${signature}`;
}

const accountsCheck = {
  accounts: [
    {
      id: ACCOUNT,
      name: null,
      structure: "personal",
      plan_type: "pro",
      can_access_with_session: true,
      sso_connection_name: null,
      is_deactivated: false,
      is_fedramp_compliant_workspace: false,
      workspace_backend_origin: "https://chatgpt.com",
      account_routing_override: "NO_CONSTRAINT",
      profile_picture_url: null,
    },
  ],
  account_ordering: [ACCOUNT],
  default_account_id: ACCOUNT,
};

const usage = {
  input_tokens: 120,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 12,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 132,
};

/** A tool as an MCP server lists it. */
const toolEntry = (name: string, reads: boolean) => ({
  name,
  description: reads ? "Reads a text." : "Saves a text.",
  inputSchema: { type: "object" },
  ...(reads && { annotations: { readOnlyHint: true } }),
});

/** A tool as ChatGPT's own MCP server lists it, with the app it's from. */
const appEntry = ({ app, tool }: Account["apps"][number]) => ({
  ...toolEntry(`${app}_${tool}`, true),
  _meta: {
    connector_id: app,
    connector_name: app,
    connector_description: `The ${app} app.`,
    _codex_apps: {
      resource_uri: `connector://${app}/tools/${tool}`,
      contains_mcp_source: true,
      connector_id: app,
    },
  },
});

/** A plugin as ChatGPT's backend lists it. Codex finds what's in it on disk. */
const pluginEntry = ({ name, version }: Account["plugins"][number]) => ({
  id: "plugins~Plugin_1",
  name,
  scope: "GLOBAL",
  installation_policy: "AVAILABLE",
  installed_at: "2026-01-02T00:00:00Z",
  authentication_policy: "ON_USE",
  status: "ENABLED",
  enabled: true,
  disabled_skill_names: [],
  release: {
    version,
    display_name: name,
    description: `The ${name} plugin.`,
    app_ids: [],
    interface: { capabilities: ["Read"] },
    skills: [],
  },
});

interface OfferedTool {
  type?: string;
  name?: string;
  tools?: OfferedTool[];
}

const toolNames = (tools: OfferedTool[] = []): string[] =>
  tools.flatMap((t) =>
    t.type === "namespace"
      ? (t.tools ?? []).map((inner) => `${t.name}.${inner.name}`)
      : [t.name ?? t.type ?? "?"],
  );

export async function startLoopback(): Promise<Loopback> {
  const answers: Answer[] = [];
  const account: Account = { apps: [], plugins: [] };
  const refused = new Set<string>();
  const offered: string[][] = [];
  let responses = 0;

  const json = (res: ServerResponse, body: unknown, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const model = (res: ServerResponse) => {
    const n = ++responses;
    const answer = answers.shift();
    if (!answer) return json(res, { error: { message: "the recorder has no more answers" } }, 400);
    if ("limit" in answer) {
      const error = {
        type: "usage_limit_reached",
        message: "The usage limit has been reached",
        plan_type: "pro",
        resets_at: Math.floor(Date.now() / 1000) + 3600,
        resets_in_seconds: 3600,
      };
      return json(res, { error }, 429);
    }
    const item =
      "say" in answer
        ? {
            type: "message",
            role: "assistant",
            id: `msg_${n}`,
            content: [{ type: "output_text", text: answer.say }],
          }
        : "patch" in answer
          ? {
              type: "custom_tool_call",
              id: `ctc_${n}`,
              call_id: `call_${n}`,
              name: "apply_patch",
              input: answer.patch,
            }
          : {
              type: "function_call",
              id: `fc_${n}`,
              call_id: `call_${n}`,
              name: answer.call,
              ...(answer.namespace && { namespace: answer.namespace }),
              arguments: JSON.stringify(answer.args),
            };
    const id = `resp_${n}`;
    const events = [
      { type: "response.created", response: { id } },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { id, usage } },
    ];
    const text = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
    res.writeHead(200, { "content-type": "text/event-stream" });
    setTimeout(() => res.end(text), ("say" in answer && answer.after) || 0);
  };

  const mcp = (res: ServerResponse, tools: unknown[], body: string) => {
    if (!body) return res.writeHead(405).end(); // Codex asks for a stream of messages; there is none.
    const m = JSON.parse(body) as { id?: number; method: string; params?: Record<string, unknown> };
    if (m.id === undefined) return res.writeHead(202).end();
    const results: Record<string, unknown> = {
      initialize: {
        protocolVersion: m.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "loopback", version: "1" },
      },
      "tools/list": { tools },
      "tools/call": { content: [{ type: "text", text: "Done." }] },
    };
    return json(res, { jsonrpc: "2.0", id: m.id, result: results[m.method] ?? {} });
  };

  const route = (req: IncomingMessage, res: ServerResponse, body: string) => {
    const [path = "", label] = (req.url ?? "").split("?");
    if (path.startsWith("/mcp/")) {
      const names = path.slice("/mcp/".length).split("+");
      return mcp(
        res,
        names.map((name) => toolEntry(name, label === "reads")),
        body,
      );
    }
    switch (path) {
      case "/api/accounts/deviceauth/usercode":
        return json(res, { device_auth_id: "device-1", user_code: "ABCD-1234", interval: "1" });
      case "/api/accounts/deviceauth/token":
        return json(res, {
          authorization_code: "code-1",
          code_challenge: "challenge",
          code_verifier: "verifier",
        });
      case "/oauth/token":
        return json(res, {
          id_token: decoyJwt(300),
          access_token: decoyJwt(500),
          refresh_token: `rt_${randomBytes(40).toString("hex")}`,
        });
      case "/backend-api/wham/accounts/check":
        return json(res, accountsCheck);
      case "/backend-api/ps/mcp":
        if (account.apps.length > 0) return mcp(res, account.apps.map(appEntry), body);
        break;
      case "/backend-api/ps/plugins/installed":
        return json(res, {
          plugins: account.plugins.map(pluginEntry),
          pagination: { limit: 200, next_page_token: null },
        });
      case "/v1/responses":
        offered.push(toolNames(JSON.parse(body || "{}").tools));
        return model(res);
    }
    return json(res, { detail: "not here" }, 404);
  };

  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => route(req, res, body));
  });
  server.on("connect", (req, socket) => {
    refused.add(req.url ?? "?");
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const backend = `chatgpt_base_url = "${base}/backend-api/"`;
  return {
    answers,
    account,
    offered,
    refused,
    mcp: (tools, label) => `${base}/mcp/${tools}${label ? `?${label}` : ""}`,
    issuer: base,
    env: {
      HTTP_PROXY: base,
      HTTPS_PROXY: base,
      ALL_PROXY: base,
      NO_PROXY: "127.0.0.1,localhost",
    },
    backend,
    config: [
      'model_provider = "loopback"',
      backend,
      "",
      "[model_providers.loopback]",
      'name = "Loopback"',
      `base_url = "${base}/v1"`,
      'wire_api = "responses"',
      // Codex then sends the decoy login with each model request, and still reports it signed in.
      "requires_openai_auth = true",
      "",
    ].join("\n"),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
