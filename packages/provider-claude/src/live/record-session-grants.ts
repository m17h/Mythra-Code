// Records what "Allow for this session" is worth after a resume (CLAUDE-093): the installed Claude
// Code runs the same calls in one session three times. First every question is answered "Allow for
// this session" as Mythra does it, then the session is resumed as it is, then with what Mythra kept.
// Nothing is billed and nothing of the user's is read or written, as in record-permissions.ts.
//
//   MYTHRA_RECORD=1 node packages/provider-claude/src/live/record-session-grants.ts
//
// Writes fixtures/claude/session-grants.json; format it with Biome after.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createSdkMcpServer,
  type Query,
  query,
  type SDKUserMessage,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { AsyncQueue } from "@mythra/provider-kit";
import { buildClaudeEnv } from "../env.ts";
import { FIXTURE_DIR } from "../fake/harness.ts";
import { canUseToolRequest, permissionResult } from "../permissions.ts";
import { grantsOf, restoreGrants } from "../session-grants.ts";
import {
  type Json,
  listen,
  refusingProxy,
  type StandIn,
  type Step,
  scrub,
  slash,
  standIn,
  summary,
} from "./stand-in.ts";

if (process.env.MYTHRA_RECORD !== "1") {
  console.error("Set MYTHRA_RECORD=1: this starts the installed Claude Code (no paid calls).");
  process.exit(2);
}

const KEY = `sk-ant-api03-mythra-decoy-${randomBytes(12).toString("hex")}-AA`;
const root = mkdtempSync(join(tmpdir(), "mythra-grants-"));
const cwd = join(root, "project");
const outside = join(root, "outside");
const config = join(root, "config");
for (const d of [cwd, outside, config]) mkdirSync(d, { recursive: true });
execFileSync("git", ["init", "-q"], { cwd });

const bash = (command: string): Step => ({
  tool: "Bash",
  input: { command, description: "a step" },
});
const write = (file_path: string): Step => ({
  tool: "Write",
  input: { file_path, content: "a\n" },
});
/** One run's calls; `n` keeps the files of each run apart. */
const steps = (n: number): Step[] => [
  bash('node -e "process.exit(0)"'),
  bash("node -e \"console.log('a\\\\b')\""),
  bash("npm run lint"),
  bash("npm run test && node -v"),
  bash("npm install left-pad --dry-run --offline"),
  { tool: "mcp__spike__ping", input: {} },
  { tool: "WebFetch", input: { url: "https://example.com/a", prompt: "What is it?" } },
  { tool: "Read", input: { file_path: join(outside, "missing.txt") } },
  write(join(cwd, `inside-${n}.txt`)),
  write(join(outside, `outside-${n}.txt`)),
  bash("touch .git/spike"),
];

const state: StandIn = { script: null, key: KEY, upstream: [], subResults: [] };
const server = standIn(state);
const proxy = refusingProxy(new Set());
const [port, proxyPort] = [await listen(server), await listen(proxy)];
const exe = join(
  homedir(),
  ".local",
  "bin",
  process.platform === "win32" ? "claude.exe" : "claude",
);
const env: Record<string, string | undefined> = {
  ...buildClaudeEnv({
    parent: process.env,
    homeDir: homedir(),
    binaryDir: dirname(exe),
    billing: "apiKey",
    apiKey: KEY,
    platform: process.platform,
  }),
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
  HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
  HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
  NO_PROXY: "127.0.0.1,localhost",
  CLAUDE_CONFIG_DIR: config,
};
// Without the key's scrub the modes are what they are on a sign-in (CLAUDE-077).
delete env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB;

let version = "unknown";
let sessionId: string | undefined;
let runs = 0;

async function run(optionId: string, grants: readonly string[] = []) {
  const n = runs++;
  // A resumed conversation has the results of the runs before, which the stand-in counts.
  const before = Array.from({ length: n * steps(0).length }, () => bash("true"));
  const main = [...before, ...steps(n)];
  state.script = { main, sub: () => [], marker: "NO-SUB", backgroundMarker: "NO-SUB" };
  const pong = async () => ({ content: [{ type: "text" as const, text: "pong" }] });
  const ping = tool("ping", "Answers pong.", {}, pong, { alwaysLoad: true });
  const input = new AsyncQueue<SDKUserMessage>();
  const asks: Json[] = [];
  const kept: string[] = [];
  const q = query({
    prompt: input,
    options: {
      pathToClaudeCodeExecutable: exe,
      cwd,
      env,
      model: "haiku",
      permissionMode: "default",
      ...(sessionId ? { resume: sessionId } : {}),
      canUseTool: async (name, args, o) => {
        const req = canUseToolRequest(name, args, o);
        asks.push({ tool: name, input: summary(args), suggestions: o.suggestions ?? [] });
        if (optionId === "allowSession") kept.push(...grantsOf(req));
        return { updatedInput: args, ...permissionResult(req, { kind: "approval", optionId }) };
      },
      settingSources: [],
      mcpServers: { spike: createSdkMcpServer({ name: "spike", tools: [ping] }) },
      stderr: () => {},
    },
  });
  const restored: Json = {};
  try {
    await q.initializationResult();
    const spied: Pick<Query, "applyFlagSettings" | "setPermissionMode"> = {
      applyFlagSettings: (settings) => {
        restored.settings = settings;
        return q.applyFlagSettings(settings);
      },
      setPermissionMode: (mode) => {
        restored.mode = mode;
        return q.setPermissionMode(mode);
      },
    };
    await restoreGrants(spied, grants);
    input.push({
      type: "user",
      message: { role: "user", content: "Run the steps." },
      parent_tool_use_id: null,
    });
    for await (const m of q) {
      if (m.type === "system" && m.subtype === "init") version = m.claude_code_version;
      if (m.session_id) sessionId = m.session_id;
      if (m.type === "result") break;
    }
  } finally {
    input.close();
    q.close();
  }
  // The next process reads the transcript this one still writes.
  await new Promise((ok) => setTimeout(ok, 1_500));
  return { asks, kept: [...new Set(kept)], restored };
}

try {
  const allowed = await run("allowSession");
  const plain = await run("allow");
  const again = await run("allow", allowed.kept);
  const names = (asks: Json[]) => asks.map(({ tool: t, input }) => ({ tool: t, input }));
  const fixture = {
    fixture: 1,
    provider: "claude",
    recordedAt: new Date().toISOString(),
    scenario: "session-grants",
    versions: { cli: version },
    note:
      "CLAUDE-093. allowed: what was asked, each answered 'Allow for this session' as Mythra does. " +
      "resumed: what the same calls asked after a resume. restored: what they asked after a resume " +
      "that was given `settings` and `mode`. `resumed` and `restored` allowed each ask once.",
    allowed: allowed.asks,
    resumed: names(plain.asks),
    restored: { ...again.restored, asks: names(again.asks) },
  };
  const clean = scrub(fixture, [
    [KEY, "<decoy>"],
    [
      `/${slash(outside)
        .replace(":", "")
        .replace(/^\w/, (c) => c.toLowerCase())}`,
      "/<outside>",
    ],
    [cwd, "<cwd>"],
    [outside, "<outside>"],
  ]);
  writeFileSync(join(FIXTURE_DIR, "session-grants.json"), `${JSON.stringify(clean, null, 2)}\n`);
} finally {
  server.close();
  proxy.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(0);
