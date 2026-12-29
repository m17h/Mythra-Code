// The Cursor adapter: the Cursor Agent CLI's ACP server (`cursor-agent acp`) over stdio, one
// process per session (PLAN §2 "Provider layer", decisions/0010). Shared mode only: Cursor runs on
// the user's own sign-in. Mythra signs it in only when the user asks (sign-in.ts), and never out.
import { homedir } from "node:os";
import type { AuthSource } from "@mythra/protocol";
import {
  type AdapterCapabilities,
  buildProviderEnv,
  type DetectContext,
  type DetectResult,
  MCP_INSTRUCTIONS_HEADER,
  type McpServerConfig,
  type OpenOptions,
  type ProcessLauncher,
  type ProviderAdapter,
  ProviderError,
  type ProviderModel,
  type ProviderSession,
} from "@mythra/provider-kit";
import { RpcReplyError } from "./connection.ts";
import {
  authFilePath,
  cursorAuth,
  cursorEnv,
  cursorHome,
  hasStoredApiKey,
  refreshConfigCopy,
  userConfigDir,
} from "./home.ts";
import { type CursorInstall, findCursor, MIN_CURSOR_VERSION, versionLess } from "./install.ts";
import { keychainHasApiKey } from "./keychain.ts";
import { catalogModels, configOptions, effortOption } from "./models.ts";
import { acpMode, CURSOR_PERMISSION_MODES, cursorModeId } from "./permissions.ts";
import { AcpProcess } from "./process.ts";
import { CursorSession } from "./session.ts";
import { cursorSignIn } from "./sign-in.ts";
import { cursorUsage } from "./usage.ts";
import {
  errorText,
  isAuthRequired,
  isObject,
  isSessionNotFound,
  type JsonObject,
  str,
} from "./wire.ts";

export { MIN_CURSOR_VERSION } from "./install.ts";

export interface CursorAdapterOptions {
  /** Mythra's Cursor folder (settings copy, session stores, catalog folder). */
  home?: string;
  clientVersion?: string;
  /** A known command, skipping discovery (tests run a fake agent this way). */
  command?: { path: string; args: readonly string[]; version: string };
  homeDir?: string;
  platform?: NodeJS.Platform;
  /** The user's environment, for their Cursor config folder and saved sign-in. */
  userEnv?: Readonly<Record<string, string | undefined>>;
  /** How long the catalog read at detection serves `models()`. Default 60 s. */
  catalogTtlMs?: number;
  /** How long one usage read may take. Default 30 s. */
  usageLimitMs?: number;
}

export interface CursorAdapter extends ProviderAdapter {
  dispose(): Promise<void>;
}

function cursorCapabilities(
  o: { efforts?: string[] | null; images?: boolean } = {},
): AdapterCapabilities {
  return {
    // A second prompt cancels the running one: no steer, so Mythra queues.
    // quirk: CURSOR-006
    steer: { supported: false, midTurnSafe: false },
    interrupt: true,
    resume: true,
    approvals: true,
    questions: true,
    // Its own question tool takes only the offered options.
    // quirk: CURSOR-012
    mythraAsk: true,
    images: o.images ?? true,
    permissionModes: CURSOR_PERMISSION_MODES,
    efforts: o.efforts ?? null,
    // Cursor's Task tool can't be turned off here; what it starts is shown.
    // quirk: CURSOR-025
    nativeSubagents: true,
    mcp: { supported: true, injection: "sessionOption" },
    skills: "native",
    // ACP has no system channel, but Cursor passes on what an MCP server says about itself. It
    // reads AGENTS.md and its rules by itself.
    // quirk: CURSOR-018
    instructions: { injection: "mcpServer" },
  };
}

/**
 * Mythra's MCP servers in ACP's shape, asked to give the agent its instructions themselves.
 * quirk: CURSOR-018
 */
function acpMcpServers(list: readonly McpServerConfig[] | undefined): JsonObject[] {
  return (list ?? []).map((s) => ({
    type: "http",
    name: s.name,
    url: s.url,
    headers: Object.entries({ ...s.headers, [MCP_INSTRUCTIONS_HEADER]: "1" }).map(
      ([name, value]) => ({ name, value }),
    ),
  }));
}

const SIGNED_OUT = "Cursor is signed out. Sign in, then try again.";
const API_KEY_SAVED =
  "Cursor's saved sign-in holds an API key, and Cursor's ACP server deletes that saved sign-in " +
  "when it starts, so Mythra won't start it. Sign in with your Cursor account instead.";

interface Catalog {
  at: number;
  models: ProviderModel[];
  auth: AuthSource;
  version: string;
}

export function createCursorAdapter(options: CursorAdapterOptions = {}): CursorAdapter {
  const homeDir = options.homeDir ?? homedir();
  const platform = options.platform ?? process.platform;
  const userEnv = options.userEnv ?? process.env;
  const home = cursorHome(options.home ?? `${homeDir}/.mythra/code-cursor`, platform);
  const clientVersion = options.clientVersion ?? "2.0.0";
  const ttl = options.catalogTtlMs ?? 60_000;
  const userDir = userConfigDir(userEnv, platform, homeDir);
  const authFile = authFilePath(userEnv, platform, homeDir);
  const live = new Set<CursorSession>();
  let catalog: Catalog | null = null;
  let reading: Promise<Catalog> | null = null;

  const install = (): CursorInstall & { args: readonly string[] } => {
    if (options.command) {
      const c = options.command;
      return { root: "", version: c.version, node: c.path, entry: "", args: c.args };
    }
    const found = findCursor(userEnv, platform, homeDir);
    if (!found) throw new ProviderError("notInstalled", "The Cursor Agent CLI isn't installed.");
    return { ...found, args: [found.entry, "acp"] };
  };

  /**
   * The CLI, once everything checked before any Cursor process may start is.
   * quirk: CURSOR-004
   */
  const startable = async (launcher: ProcessLauncher) => {
    const cmd = install();
    if (
      hasStoredApiKey(authFile) ||
      (platform === "darwin" && (await keychainHasApiKey(homeDir, launcher)))
    ) {
      throw new ProviderError("billingAmbiguous", API_KEY_SAVED);
    }
    return cmd;
  };

  const prepare = async (
    env: Readonly<Record<string, string>>,
    cwd: string,
    launcher: ProcessLauncher,
  ) => {
    const cmd = await startable(launcher);
    const copy = refreshConfigCopy(userDir, home, platform);
    return {
      cmd,
      copy,
      spec: { command: cmd.node, args: cmd.args, cwd, env: cursorEnv(env, home, platform) },
    };
  };

  /** The CLI itself: `args` ends with "acp", its server. */
  const program = (cmd: ReturnType<typeof install>) => ({
    file: cmd.node,
    args: cmd.args.slice(0, -1),
  });

  const readCatalog = (ctx: DetectContext): Promise<Catalog> => {
    if (reading) return reading;
    reading = (async (): Promise<Catalog> => {
      const env = buildProviderEnv({ parent: ctx.env, platform });
      // An empty folder of Mythra's, so no project's rules or MCP servers load.
      // quirk: CURSOR-013
      const { cmd, copy, spec } = await prepare(env, home.catalog, ctx.launcher);
      const proc = new AcpProcess({ ...spec, launcher: ctx.launcher });
      try {
        await proc.initialize(clientVersion);
        const r = await proc.rpc.request<JsonObject>("cursor/list_available_models", {});
        return {
          at: Date.now(),
          models: catalogModels(r, copy),
          auth: cursorAuth(copy),
          version: cmd.version,
        };
      } catch (err) {
        if (err instanceof RpcReplyError && isAuthRequired(err.rpc))
          throw new ProviderError("signedOut", SIGNED_OUT);
        throw err;
      } finally {
        await proc.shutdown();
      }
    })()
      .then(
        (c) => {
          catalog = c;
          return c;
        },
        (err: unknown) => {
          catalog = null;
          throw err;
        },
      )
      .finally(() => {
        reading = null;
      });
    return reading;
  };

  const effortsOf = (model: string) => catalog?.models.find((m) => m.id === model)?.efforts ?? null;

  const begin = async (o: OpenOptions, resumeId: string | null): Promise<ProviderSession> => {
    const mode = cursorModeId(o.permissionMode);
    const { cmd, copy, spec } = await prepare(o.env, o.cwd, o.launcher);
    const proc = new AcpProcess({ ...spec, launcher: o.launcher });
    const session = new CursorSession({ proc, options: o, mode, home, platform });
    live.add(session);
    void proc.exited.then(() => live.delete(session));
    try {
      const agent = await proc.initialize(clientVersion);
      const mcpServers = acpMcpServers(o.mcpServers);
      let sessionId: string;
      try {
        if (resumeId === null) {
          const r = await proc.rpc.request<JsonObject>("session/new", { cwd: o.cwd, mcpServers });
          sessionId = str(r.sessionId) ?? "";
          if (!sessionId) throw new ProviderError("protocol", "session/new returned no session id");
        } else {
          if (!agent.loadSession)
            throw new ProviderError("resumeFailed", "This Cursor build can't load sessions.");
          // History replays before the reply; the parser drops it.
          // quirk: CURSOR-010
          await proc.rpc.request("session/load", { sessionId: resumeId, cwd: o.cwd, mcpServers });
          sessionId = resumeId;
        }
      } catch (err) {
        if (err instanceof RpcReplyError && isAuthRequired(err.rpc))
          throw new ProviderError("signedOut", SIGNED_OUT);
        if (err instanceof RpcReplyError && resumeId !== null && isSessionNotFound(err.rpc)) {
          throw new ProviderError("resumeFailed", errorText(err.rpc));
        }
        throw err;
      }
      session.bind(sessionId);
      // The mode persists in a loaded session, so it's set every time.
      // quirk: CURSOR-007
      await proc.rpc.request("session/set_mode", { sessionId, modeId: acpMode(mode) });
      await applyModel(proc, sessionId, o.model, o.effort ?? null);
      session.init = {
        sessionId,
        model: o.model,
        version: cmd.version,
        auth: cursorAuth(copy),
        capabilities: cursorCapabilities({ efforts: effortsOf(o.model), images: agent.images }),
      };
      return session;
    } catch (err) {
      await session.close();
      throw err;
    }
  };

  return {
    id: "cursor",
    displayName: "Cursor",
    logo: "cursor",

    async detect(ctx): Promise<DetectResult> {
      let cmd: ReturnType<typeof install>;
      try {
        cmd = install();
      } catch (err) {
        return { status: "notInstalled", error: (err as Error).message };
      }
      const base = { version: cmd.version, binaryPath: cmd.node };
      if (versionLess(cmd.version, MIN_CURSOR_VERSION)) return { status: "tooOld", ...base };
      try {
        const c = await readCatalog(ctx);
        return { status: "ready", ...base, auth: c.auth };
      } catch (err) {
        const e = err as ProviderError;
        if (e.code === "signedOut") return { status: "signedOut", ...base, error: e.message };
        if (e.code === "billingAmbiguous")
          return { status: "billingAmbiguous", ...base, error: e.message };
        return { status: "error", ...base, error: e instanceof Error ? e.message : String(e) };
      }
    },

    async models(ctx): Promise<ProviderModel[]> {
      if (catalog && Date.now() - catalog.at < ttl) return catalog.models;
      return (await readCatalog(ctx)).models;
    },

    capabilities: (model) => cursorCapabilities({ efforts: effortsOf(model) }),

    signIn: cursorSignIn({
      platform,
      command: () => {
        const cmd = program(install());
        return { ...cmd, args: [...cmd.args, "login"] };
      },
      // A read that began before the sign-in would still say what was true then.
      renewed: async () => {
        await reading?.catch(() => {});
        catalog = null;
      },
    }),

    ...(platform === "win32"
      ? {
          limits: cursorUsage({
            root: home.root,
            userDir,
            command: async (launcher) => program(await startable(launcher)),
            ...(options.usageLimitMs ? { limitMs: options.usageLimitMs } : {}),
          }),
        }
      : {}),

    open: (o) => begin(o, null),

    resume: (sessionId, o) => begin(o, sessionId),

    async dispose() {
      await Promise.all([...live].map((s) => s.close().catch(() => {})));
    },
  };
}

/**
 * Picks the session's model, then its reasoning level when the model offers the one asked for.
 * Both are written to Mythra's settings copy, never the user's.
 * quirk: CURSOR-002
 */
async function applyModel(
  proc: AcpProcess,
  sessionId: string,
  model: string,
  effort: string | null,
) {
  let r: JsonObject;
  try {
    r = await proc.rpc.request<JsonObject>("session/set_config_option", {
      sessionId,
      configId: "model",
      value: model,
    });
  } catch (err) {
    if (err instanceof RpcReplyError)
      throw new ProviderError("protocol", `Cursor doesn't offer the model "${model}".`);
    throw err;
  }
  const option = effortOption(configOptions(isObject(r) ? r.configOptions : undefined));
  if (effort && option?.values.includes(effort) && option.current !== effort) {
    await proc.rpc.request("session/set_config_option", {
      sessionId,
      configId: option.id,
      value: effort,
    });
  }
}
