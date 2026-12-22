// Records what Claude Code does about sub-agents of its own (CLAUDE-081, CLAUDE-082), free: the
// installed CLI runs through Mythra's adapter with a decoy key in a throwaway CLAUDE_CONFIG_DIR, a
// stand-in on this machine plays the model (stand-in.ts) and a proxy refuses every outside
// connection. The model calls `Agent` and `Workflow` and a skill marked `context: fork`; then the
// user types that skill as a slash command.
//
//   MYTHRA_RECORD=1 node packages/provider-claude/src/live/record-subagents.ts
//
// Writes subagents-off.jsonl (as Mythra starts it) and subagents-on.jsonl (the deny list taken off
// the command line). The first line of each says which tools the model was offered.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFileRecorder,
  createProcessLauncher,
  type ProcessLauncher,
  type ProviderSession,
  TurnReader,
} from "@mythra/provider-kit";
import { createClaudeAdapter } from "../adapter.ts";
import { resolveClaudeBinary } from "../binary.ts";
import { buildClaudeEnv } from "../env.ts";
import { FIXTURE_DIR } from "../fake/harness.ts";
import { OWN_AGENT_TOOLS } from "../options.ts";
import { sanitizeFixture } from "./sanitize.ts";
import { listen, refusingProxy, type StandIn, standIn } from "./stand-in.ts";

if (process.env.MYTHRA_RECORD !== "1") {
  console.error("Set MYTHRA_RECORD=1: this starts the installed Claude Code (no paid calls).");
  process.exit(2);
}

const KEY = `sk-ant-api03-mythra-decoy-${randomBytes(12).toString("hex")}-AA`;
const MARK = "SUBAGENT-MARKER";
const WORKFLOW =
  "export const meta = { name: 'count', description: 'Count files' }\n" +
  `return await agent('${MARK}: count')`;

/** The CLI as it runs without Mythra's deny list. */
function withAgents(launcher: ProcessLauncher): ProcessLauncher {
  return {
    ...launcher,
    spawn(spec) {
      const args = spec.args.filter((a) => !a.startsWith("--disallowedTools="));
      return launcher.spawn({ ...spec, args });
    },
  };
}

async function record(name: string, launcher: ProcessLauncher): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "mythra-claude-rec-"));
  const cwd = join(root, "project");
  const config = join(root, "config");
  mkdirSync(join(cwd, ".claude", "skills", "forked"), { recursive: true });
  mkdirSync(config);
  writeFileSync(
    join(cwd, ".claude", "skills", "forked", "SKILL.md"),
    `---\nname: forked\ndescription: Counts files\ncontext: fork\n---\n${MARK}: count the files.\n`,
  );
  execFileSync("git", ["init", "-q"], { cwd });
  const state: StandIn = {
    script: {
      marker: MARK,
      backgroundMarker: "no background marker",
      sub: () => [],
      main: [
        { tool: "Agent", input: { description: "Count the files", prompt: `${MARK}: count` } },
        { tool: "Workflow", input: { script: WORKFLOW } },
        { tool: "Skill", input: { skill: "forked" } },
      ],
    },
    key: KEY,
    upstream: [],
    subResults: [],
  };
  const server = standIn(state);
  const refused = new Set<string>();
  const proxy = refusingProxy(refused);
  const [api, outside] = [await listen(server), await listen(proxy)];
  const mine = { homeDir: homedir(), platform: process.platform };
  const childEnv = buildClaudeEnv({ ...mine, parent: process.env, billing: "subscription" });
  const binary = await resolveClaudeBinary({ ...mine, env: process.env, launcher, childEnv });
  if (!binary) throw new Error("Claude Code isn't installed.");
  const adapter = createClaudeAdapter({ apiKey: async () => KEY, executablePath: binary.path });
  // Set as the CLI starts: a session's own environment never points Claude Code elsewhere.
  const standInEnv = {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${api}`,
    HTTPS_PROXY: `http://127.0.0.1:${outside}`,
    HTTP_PROXY: `http://127.0.0.1:${outside}`,
    NO_PROXY: "127.0.0.1,localhost",
    CLAUDE_CONFIG_DIR: config,
  };
  const path = join(FIXTURE_DIR, `${name}.jsonl`);
  const recorder = createFileRecorder({
    path,
    provider: "claude",
    scenario: name,
    versions: { cli: binary.version ?? "unknown" },
    scrub: { homeDir: homedir() },
  });
  let session: ProviderSession | undefined;
  try {
    const s = await adapter.open({
      cwd,
      model: "haiku",
      effort: "low",
      permissionMode: "bypassPermissions",
      billing: "apiKey",
      ephemeral: true,
      env: buildClaudeEnv({ ...mine, parent: process.env, billing: "apiKey", apiKey: KEY }),
      launcher: {
        ...launcher,
        spawn: (spec) => launcher.spawn({ ...spec, env: { ...spec.env, ...standInEnv } }),
      },
      recorder,
    });
    session = s;
    for (const text of ["Start a sub-agent.", "/forked"]) {
      const r = new TurnReader(s.send({ text }));
      const events = await r.finish(60_000);
      console.log(name, events.map((e) => e.type).join(" "), JSON.stringify(r.terminal()));
      // The model has nothing left to call.
      if (state.script) state.script.main = [];
    }
  } finally {
    await session?.close();
    server.close();
    proxy.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  const [header = "{}", ...frames] = sanitizeFixture(readFileSync(path, "utf8"), homedir())
    .trimEnd()
    .split("\n");
  const first = { ...JSON.parse(header), model: "a stand-in", offered: state.offered };
  writeFileSync(path, `${[JSON.stringify(first), ...frames].join("\n")}\n`);
  console.log(`  refused: ${[...refused].join(", ") || "nothing"}`);
}

const launcher = createProcessLauncher();
console.log(`denied: ${OWN_AGENT_TOOLS.join(", ")}`);
await record("subagents-off", launcher);
await record("subagents-on", withAgents(launcher));
