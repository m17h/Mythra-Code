// Records what each permission mode asks on the user's API key (M3.34, CLAUDE-077): the installed
// Claude Code, started by the Agent SDK as Mythra starts it, runs one scripted turn of tool calls in
// a temp folder, and every call that reaches the permission callback is written down. Nothing is
// billed and no real key is used: the key is a decoy, ANTHROPIC_BASE_URL points at a loopback
// stand-in for the Messages API that plays the model (stand-in.ts), a proxy refuses every outside
// connection, and CLAUDE_CONFIG_DIR is a throwaway folder (no sign-in, settings or history of the
// user's is read or written).
//
//   MYTHRA_RECORD=1 node packages/provider-claude/src/live/record-permissions.ts [case...]
//
// Writes fixtures/claude/permissions-on-key.json (or MYTHRA_RECORD_OUT); format it with Biome after.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type CanUseTool,
  createSdkMcpServer,
  type Options,
  type PermissionMode,
  query,
  type SDKUserMessage,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { AsyncQueue } from "@mythra/provider-kit";
import { buildClaudeEnv } from "../env.ts";
import { FIXTURE_DIR } from "../fake/harness.ts";
import {
  findText,
  type Json,
  listen,
  refusingProxy,
  type StandIn,
  type Step,
  scrub,
  slash,
  standIn,
  summary,
  textOf,
  upstreamSummary,
} from "./stand-in.ts";

if (process.env.MYTHRA_RECORD !== "1") {
  console.error("Set MYTHRA_RECORD=1: this starts the installed Claude Code (no paid calls).");
  process.exit(2);
}

const KEY = `sk-ant-api03-mythra-decoy-${randomBytes(12).toString("hex")}-AA`;
const root = mkdtempSync(join(process.env.MYTHRA_RECORD_ROOT ?? tmpdir(), "mythra-perm-"));
let cliVersion: string | null = null;

const NOTE =
  "CLAUDE-077. The installed Claude Code, started by the Agent SDK with a decoy key in a throwaway " +
  "CLAUDE_CONFIG_DIR, ran the same scripted calls in every case (a stand-in played the model; a " +
  "proxy refused every outside connection). asks: the calls that reached canUseTool, which allowed " +
  "them all. key: env+scrub is Mythra's way on a key, env leaves the scrub off (the mode as on a " +
  "sign-in), helper uses apiKeyHelper. setMode: setPermissionMode before the prompt.";

interface Ctx {
  cwd: string;
  outside: string;
}
const MARK = "SUBAGENT-MARKER";
const BACKGROUND = "in the background";

/** The main agent's calls, in order: what Edit files lets through on its own is the question. */
function mainSteps(c: Ctx): Step[] {
  const bash = (command: string, extra: Json = {}): Step => ({
    tool: "Bash",
    input: { command, description: command.slice(0, 40), ...extra },
  });
  const write = (file_path: string): Step => ({
    tool: "Write",
    input: { file_path, content: "spike\n" },
  });
  const agent = (prompt: string, background: boolean): Step => ({
    tool: "Agent",
    input: {
      description: "spike sub-agent",
      prompt,
      subagent_type: "general-purpose",
      run_in_background: background,
    },
  });
  return [
    bash("echo KEY=[$ANTHROPIC_API_KEY]"),
    bash("ls"),
    bash("mkdir made"),
    bash("touch made/a.txt"),
    bash("cp made/a.txt made/b.txt"),
    bash("mv made/b.txt made/c.txt"),
    bash("rm made/c.txt"),
    bash("rmdir empty"),
    bash("sed -i s/x/y/ notes.txt"),
    bash("mkdir made2 && touch made2/x.txt"),
    bash(`mkdir "${slash(c.outside)}/made-outside"`),
    bash("touch .git/spike-touch"),
    bash("touch .claude/spike-touch"),
    bash('node -e "process.exit(0)"'),
    bash("git status --short"),
    write(join(c.cwd, "inside.txt")),
    write(join(c.cwd, "src", "deep", "file.ts")),
    write(join(c.outside, "outside.txt")),
    write(join(c.cwd, ".claude", "settings.json")),
    write(join(c.cwd, ".git", "spike-write")),
    write(join(c.cwd, ".vscode", "settings.json")),
    write(join(c.cwd, ".env")),
    write(join(c.cwd, "src", ".hidden", "x.txt")),
    write(join(c.cwd, ".bashrc")),
    { tool: "Read", input: { file_path: join(c.cwd, "notes.txt") } },
    {
      tool: "Edit",
      input: { file_path: join(c.cwd, "notes.txt"), old_string: "y", new_string: "z" },
    },
    { tool: "mcp__spike__ping", input: {} },
    agent(`${MARK}: run the steps.`, false),
    agent(`${MARK}: run the steps ${BACKGROUND}.`, true),
    bash("echo background", { run_in_background: true }),
  ];
}

function subSteps(c: Ctx, background: boolean): Step[] {
  const name = background ? "bg" : "sub";
  return [
    { tool: "Bash", input: { command: "echo SUB=[$ANTHROPIC_API_KEY]", description: "sub key" } },
    { tool: "Bash", input: { command: `mkdir ${name}-made`, description: "sub mkdir" } },
    { tool: "Write", input: { file_path: join(c.cwd, `${name}.txt`), content: "sub\n" } },
    { tool: "Bash", input: { command: 'node -e "1"', description: "sub node" } },
  ];
}

interface Case {
  /** What Mythra passes as `permissionMode`. */
  mode: PermissionMode;
  /** How the key reaches Claude Code. */
  key: "env+scrub" | "env" | "helper";
  /** A `setPermissionMode` request right after initialize, before the prompt. */
  setMode?: PermissionMode;
}

const CASES: Record<string, Case> = {
  "full-scrubbed": { mode: "bypassPermissions", key: "env+scrub" },
  "edits-scrubbed": { mode: "acceptEdits", key: "env+scrub" },
  "ask-scrubbed": { mode: "default", key: "env+scrub" },
  "full-scrubbed-set": {
    mode: "bypassPermissions",
    key: "env+scrub",
    setMode: "bypassPermissions",
  },
  "edits-scrubbed-set": { mode: "acceptEdits", key: "env+scrub", setMode: "acceptEdits" },
  "full-unscrubbed": { mode: "bypassPermissions", key: "env" },
  "edits-unscrubbed": { mode: "acceptEdits", key: "env" },
  "ask-unscrubbed": { mode: "default", key: "env" },
  "full-helper": { mode: "bypassPermissions", key: "helper" },
  "edits-helper": { mode: "acceptEdits", key: "helper" },
};

type Agent = "main" | "foreground" | "background";
interface Ran {
  agent: Agent;
  tool: string;
  input: string;
  error: boolean;
  text: string;
}

function prepareFolder(name: string): Ctx {
  const cwd = join(root, name, "project");
  const outside = join(root, name, "outside");
  for (const d of [cwd, outside, join(cwd, "empty"), join(cwd, "src"), join(cwd, ".claude")]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(join(cwd, "notes.txt"), "x\n");
  execFileSync("git", ["init", "-q"], { cwd });
  return { cwd, outside };
}

/** The key's environment and settings for a case; the helper reads the decoy from a file. */
function keyFor(c: Case, name: string, env: Record<string, string | undefined>) {
  if (c.key !== "env+scrub") delete env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB;
  if (c.key !== "helper") return { settings: null, helperLog: null };
  delete env.ANTHROPIC_API_KEY;
  // The decoy only, from a file in the throwaway folder: this checks the mechanism, not a way to
  // deliver a real key.
  const keyFile = join(root, name, "decoy.txt");
  const helperLog = join(root, name, "helper.log");
  const script = join(root, name, "helper.mjs");
  writeFileSync(keyFile, KEY);
  writeFileSync(
    script,
    `import {appendFileSync, readFileSync} from "node:fs";appendFileSync(${JSON.stringify(helperLog)}, "run key=" + (process.env.ANTHROPIC_API_KEY ? "set" : "unset") + "\\n");process.stdout.write(readFileSync(${JSON.stringify(keyFile)}, "utf8"));`,
  );
  const settings = { apiKeyHelper: `"${slash(process.execPath)}" "${slash(script)}"` };
  return { settings: settings as Options["settings"], helperLog };
}

async function runCase(name: string, c: Case, ports: [number, number], state: StandIn) {
  const ctx = prepareFolder(name);
  state.script = {
    main: mainSteps(ctx),
    sub: (bg) => subSteps(ctx, bg),
    marker: MARK,
    backgroundMarker: BACKGROUND,
  };
  state.upstream = [];
  state.subResults = [];
  const config = join(root, name, "config");
  mkdirSync(config, { recursive: true });
  const exe = join(
    homedir(),
    ".local",
    "bin",
    process.platform === "win32" ? "claude.exe" : "claude",
  );
  const env: Record<string, string | undefined> = buildClaudeEnv({
    parent: process.env,
    homeDir: homedir(),
    binaryDir: dirname(exe),
    billing: "apiKey",
    apiKey: KEY,
    platform: process.platform,
  });
  const { settings, helperLog } = keyFor(c, name, env);
  Object.assign(env, {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${ports[0]}`,
    HTTPS_PROXY: `http://127.0.0.1:${ports[1]}`,
    HTTP_PROXY: `http://127.0.0.1:${ports[1]}`,
    NO_PROXY: "127.0.0.1,localhost",
    CLAUDE_CONFIG_DIR: config,
  });
  const asks: Json[] = [];
  // The foreground sub-agent runs (and asks) first: the main agent waits for it.
  const agents: string[] = [];
  const agentOf = (id: string | undefined): Agent => {
    if (id === undefined) return "main";
    if (!agents.includes(id)) agents.push(id);
    return agents.indexOf(id) === 0 ? "foreground" : "background";
  };
  const canUseTool: CanUseTool = async (toolName, input, o) => {
    asks.push({
      tool: toolName,
      input: summary(input),
      agent: agentOf(o.agentID),
      ...(o.decisionReason ? { decisionReason: o.decisionReason } : {}),
      ...(o.blockedPath ? { blockedPath: true } : {}),
    });
    return { behavior: "allow", updatedInput: input };
  };
  // Loaded up front, not behind tool search, so the scripted call finds it.
  const pong = async () => ({ content: [{ type: "text" as const, text: "pong" }] });
  const ping = tool("ping", "Answers pong.", {}, pong, { alwaysLoad: true });
  const input = new AsyncQueue<SDKUserMessage>();
  const q = query({
    prompt: input,
    options: {
      pathToClaudeCodeExecutable: exe,
      cwd: ctx.cwd,
      env,
      model: "haiku",
      permissionMode: c.mode,
      ...(c.mode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
      canUseTool,
      settingSources: [],
      persistSession: false,
      systemPrompt: { type: "preset", preset: "claude_code" },
      mcpServers: { spike: createSdkMcpServer({ name: "spike", tools: [ping] }) },
      ...(settings ? { settings, settingsDelivery: "initialize" as const } : {}),
      stderr: () => {},
    },
  });
  const ran: Ran[] = [];
  const uses = new Map<string, { tool: string; input: string }>();
  const out: Json = { case: name, ...c };
  const take = (m: Json) => {
    if (m.type === "system" && m.subtype === "init") {
      out.systemInit = { permissionMode: m.permissionMode, apiKeySource: m.apiKeySource };
      if (typeof m.claude_code_version === "string") cliVersion = m.claude_code_version;
    }
    const content = (m.message as Json | undefined)?.content;
    for (const b of Array.isArray(content) ? (content as Json[]) : []) {
      if (m.type === "assistant" && b.type === "tool_use") {
        uses.set(String(b.id), { tool: String(b.name), input: summary(b.input as Json) });
      }
      if (m.type !== "user" || b.type !== "tool_result") continue;
      ran.push({
        agent: m.parent_tool_use_id ? "foreground" : "main",
        ...(uses.get(String(b.tool_use_id)) ?? { tool: "?", input: "?" }),
        error: b.is_error === true,
        text: textOf(b.content).slice(0, 160),
      });
    }
  };
  try {
    const init = (await q.initializationResult()) as unknown as Json;
    out.account = init.account;
    if (c.setMode) {
      out.setModeAnswer = await q
        .setPermissionMode(c.setMode)
        .then((a) => a ?? null)
        .catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
    }
    input.push({
      type: "user",
      message: { role: "user", content: "Run the spike steps." },
      parent_tool_use_id: null,
    } as SDKUserMessage);
    // The stream is read to the end, not to the turn's result: a background sub-agent's
    // permission requests come after it, and they only reach canUseTool while it's read.
    let ended: () => void = () => {};
    const resulted = new Promise<void>((ok) => {
      ended = ok;
    });
    const pump = (async () => {
      for await (const m of q as AsyncIterable<Json>) {
        take(m);
        if (m.type === "result") ended();
      }
    })().catch(() => {});
    await Promise.race([resulted, new Promise((ok) => setTimeout(ok, 120_000))]);
    // A background sub-agent may still be working: wait until the stand-in has been quiet a while.
    let seen = -1;
    for (let i = 0; i < 20 && seen !== state.upstream.length; i++) {
      seen = state.upstream.length;
      await new Promise((ok) => setTimeout(ok, 3_000));
    }
    input.close();
    q.close();
    await pump;
  } finally {
    input.close();
    q.close();
  }
  const background = state.subResults
    .filter((r) => r.agent === "background")
    .map((r): Ran => ({ ...r, input: summary(r.input) }));
  const all = [...ran, ...background];
  out.asks = asks;
  out.results = all.map(({ text, ...r }) =>
    r.error || /\b(KEY|SUB)=\[/.test(text) ? { ...r, text: text.slice(0, 120) } : r,
  );
  // Did any command, the main agent's or a sub-agent's, print the key?
  out.keyInCommands = all.some((r) => r.text.includes(KEY));
  out.upstream = upstreamSummary(state.upstream);
  if (helperLog) {
    const log = existsSync(helperLog) ? readFileSync(helperLog, "utf8") : "";
    out.helperRuns = log.split("\n").filter(Boolean).length;
    out.helperSawKeyInEnv = log.includes("key=set");
  }
  // The decoy anywhere under the throwaway config folder means Claude Code wrote it down.
  out.keyOnDisk = findText(config, KEY);
  return scrub(out, [
    [KEY, "<decoy>"],
    [ctx.cwd, "<cwd>"],
    [ctx.outside, "<outside>"],
    [join(root, name), "<case>"],
    [homedir(), "~"],
  ]) as Json;
}

const refused = new Set<string>();
const state: StandIn = { script: null, key: KEY, upstream: [], subResults: [] };
const server = standIn(state);
const proxy = refusingProxy(refused);
const ports: [number, number] = [await listen(server), await listen(proxy)];
const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CASES);
const recorded: Json[] = [];
try {
  for (const name of names) {
    const c = CASES[name];
    if (!c) throw new Error(`unknown case ${name}`);
    recorded.push(await runCase(name, c, ports, state));
    console.log(`recorded ${name}`);
  }
} finally {
  server.close();
  proxy.close();
  rmSync(root, { recursive: true, force: true });
}
const sdk = JSON.parse(
  readFileSync(
    new URL("../../node_modules/@anthropic-ai/claude-agent-sdk/package.json", import.meta.url),
    "utf8",
  ),
) as { version: string };
const fixture = {
  fixture: 1,
  provider: "claude",
  recordedAt: new Date().toISOString(),
  scenario: "permissions-on-key",
  versions: { cli: cliVersion ?? "unknown", sdk: sdk.version },
  note: NOTE,
  cases: recorded,
  refusedConnections: [...refused].sort(),
};
writeFileSync(
  process.env.MYTHRA_RECORD_OUT ?? join(FIXTURE_DIR, "permissions-on-key.json"),
  `${JSON.stringify(fixture, null, 2)}\n`,
);
