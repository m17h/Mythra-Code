// Records what a cheap paid session can't show, free and offline (M2.3): the installed Codex runs in
// throwaway homes, signed in with a decoy ChatGPT login as large as a real one, and everything it
// would reach is a stand-in on this machine (lib/loopback.ts).
//
//   node packages/provider-codex/scripts/record-loopback.ts [windowslogin | resume | …]
//
// `windowslogin` signs in with each place Codex can keep the login, as Mythra sets it. The others
// are turns: a resume in a new process, a question, MCP tools, the plan's usage limit, and Codex
// dying in the middle of a command. They're saved threads, which in the user's own home would start
// Codex's background memory jobs (CODEX-067), so they never run there.
//
// Throwaway folders go in MYTHRA_RECORD_ROOT (default: the OS temp folder) and are deleted. With
// MYTHRA_SPAWN_HELPER (a built `mythra-spawn`), Codex and all it starts end with this script.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildProviderEnv,
  createProcessLauncher,
  type OpenOptions,
  type ProcessLauncher,
  type ProviderSession,
  TurnReader,
  turnStreamProblems,
} from "@mythra/provider-kit";
import { codexAccounts } from "../src/accounts.ts";
import { type CodexAdapter, createCodexAdapter } from "../src/adapter.ts";
import { delegationPins } from "../src/config.ts";
import { prepareIsolatedHome } from "../src/home.ts";
import { writePlugin } from "../src/testing/plugin.ts";
import { startLoopback } from "./lib/loopback.ts";
import { FIXTURES, Recording } from "./lib/recording.ts";

const MODEL = "gpt-5.5";
const only = process.argv[2];
const root = mkdtempSync(
  join(process.env.MYTHRA_RECORD_ROOT ?? tmpdir(), "mythra-codex-loopback-"),
);
const repo = join(root, "project");
const launcher = createProcessLauncher({ helperPath: process.env.MYTHRA_SPAWN_HELPER ?? null });
const loopback = await startLoopback();
const envFor = (home: string) => ({
  ...buildProviderEnv({ parent: process.env }),
  ...loopback.env,
  CODEX_HOME: home,
});
const machine = { platform: process.platform, homeDir: homedir(), launcher };
const found = await createCodexAdapter().locate({ env: process.env, ...machine });
const version = found.version ?? "unknown";

const newAdapter = () =>
  createCodexAdapter({
    command: { path: found.path },
    serverFolder: join(root, "server"),
    supervisorOptions: { idleMs: 0 },
  });

/** Codex's own sign-in for a home, without a browser; the stand-in approves it at once. */
async function signIn(home: string): Promise<{ exitCode: number | null; said: string }> {
  let said = "";
  const proc = launcher.spawn({
    command: found.path,
    args: ["login", "--device-auth", "--experimental_issuer", loopback.issuer],
    cwd: root,
    env: envFor(home),
    onStderr: (text) => {
      said += text;
    },
  });
  for await (const line of proc.lines) said += `${line}\n`;
  const { code } = await proc.exited;
  const last = said.trim().split(/\r?\n/).pop() ?? "";
  return { exitCode: code, said: last };
}

/**
 * The user's own config when it asks for the keyring and has Codex's encrypted store turned off:
 * the setup in which a real login doesn't fit. Each home below starts from it.
 */
const USER_CONFIG =
  'cli_auth_credentials_store = "keyring"\n\n[features]\nsecret_auth_storage = false\n';

async function windowsLogin(): Promise<void> {
  const main = join(root, "main-home");
  mkdirSync(main);
  writeFileSync(join(main, "config.toml"), USER_CONFIG);
  const copied = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir);
    copyFileSync(join(main, "config.toml"), join(dir, "config.toml"));
    return dir;
  };
  const asIs = copied("as-is-home");
  const isolated = copied("isolated-home");
  prepareIsolatedHome(isolated, process.platform);
  const account = join(root, "account-home");
  codexAccounts.prepare(account, main);

  const homes: Record<string, unknown> = {};
  let loginBytes = 0;
  for (const [name, dir] of Object.entries({ asIs, isolated, account })) {
    const config = readFileSync(join(dir, "config.toml"), "utf8");
    const login = await signIn(dir);
    const file = join(dir, "auth.json");
    if (existsSync(file)) loginBytes = statSync(file).size;
    // To read the login back, Codex asks the ChatGPT backend which workspace it belongs to.
    writeFileSync(join(dir, "config.toml"), `${loopback.backend}\n${config}`);
    const env = envFor(dir);
    const adapter = newAdapter();
    const detected = await adapter.detect({ env, ...machine });
    await adapter.dispose();
    homes[name] = {
      config,
      signIn: login,
      keptInAuthJson: existsSync(file),
      detected: { status: detected.status, auth: detected.auth?.label ?? null },
    };
    // Whatever Codex put in Credential Manager for this home goes again.
    await launcher.spawn({ command: found.path, args: ["logout"], cwd: root, env }).exited;
    console.log(`${name}: ${JSON.stringify(homes[name])}`);
  }
  const fixture = {
    fixture: 1,
    provider: "codex",
    recordedAt: new Date().toISOString(),
    scenario: "windowslogin",
    versions: { codex: version },
    note:
      "`codex login` on Windows with a decoy ChatGPT login of a real one's size, in throwaway " +
      "homes: `asIs` has only the user's config, the others what Mythra made of it.",
    loginBytes,
    userConfig: USER_CONFIG,
    homes,
  };
  writeFileSync(join(FIXTURES, "windowslogin.json"), `${JSON.stringify(fixture, null, 2)}\n`);
}

async function turn(s: ProviderSession, text: string): Promise<void> {
  await finish(new TurnReader(s.send({ text })));
}

/** A turn in which the user gives these answers, in turn, to what Mythra asks. */
async function answering(s: ProviderSession, optionIds: readonly string[]): Promise<void> {
  const r = new TurnReader(s.send({ text: "Use your tools." }));
  const seen = new Set<string>();
  for (const optionId of optionIds) {
    const asked = await r.waitFor("request.opened", 60_000, (e) => !seen.has(e.requestId));
    seen.add(asked.requestId);
    await s.respond(asked.requestId, { kind: "approval", optionId });
  }
  await finish(r);
}

async function finish(r: TurnReader): Promise<void> {
  const events = await r.finish(60_000);
  console.log(`  ${events.map((e) => e.type).join(", ")}: ${JSON.stringify(r.terminal())}`);
  for (const problem of turnStreamProblems(events)) console.log(`  PROBLEM: ${problem}`);
}

interface Scenario {
  /** Added to the end of the home's config.toml. */
  config?: string;
  /** The project's own config.toml. Codex doesn't know the project yet when a scenario starts. */
  project?: string;
  /** Also records what Codex logs. */
  stderr?: boolean;
  /** May return more for the fixture's first line. */
  run(options: OpenOptions, adapter: () => CodexAdapter, rec: Recording): Promise<unknown>;
}

const AGENTS_ON =
  "[agents]\nenabled = true\n\n[features]\nmulti_agent = true\nmulti_agent_v2 = true\n";

/** Codex as it runs without Mythra's pins: they're taken out of what's sent to it. */
function withoutPins(launcher: ProcessLauncher): ProcessLauncher {
  // Each pin stands before something else (the question tool's feature), so its comma goes too.
  const { agents, features } = delegationPins();
  const pins = [`"agents":${JSON.stringify(agents)},`, `${JSON.stringify(features).slice(1, -1)},`];
  const unpinned = (text: string) => pins.reduce((t, pin) => t.replace(pin, ""), text);
  return {
    ...launcher,
    spawn(spec) {
      const proc = launcher.spawn(spec);
      return { ...proc, write: (text, o) => proc.write(unpinned(text), o) };
    },
  };
}

/** On two generations of models: which tools are offered, and what a call to start one does. */
async function ownAgents(options: OpenOptions, adapter: () => CodexAdapter) {
  const offered: Record<string, string[]> = {};
  for (const model of [MODEL, "gpt-6.3-astra"]) {
    loopback.offered.length = 0;
    loopback.answers.push(
      {
        call: "spawn_agent",
        namespace: "collaboration",
        args: { task_name: "count_files", message: "Count the files.", agent_type: "default" },
      },
      // The parent's next words, slower than the sub-agent's: that one ends first.
      { say: "Counted.", after: 1_500 },
      { say: "Three files." },
    );
    const s = await adapter().open({ ...options, model });
    await turn(s, "Start a sub-agent that counts the files.");
    await s.close();
    loopback.answers.length = 0;
    offered[model] = loopback.offered[0] ?? [];
  }
  return { offered };
}

const scenarios: Record<string, Scenario> = {
  resume: {
    async run(options, adapter) {
      loopback.answers.push({ say: "Noted: 7." }, { say: "It was 7." });
      const first = await adapter().open(options);
      await turn(first, "Remember the number 7.");
      await first.close();
      const again = await adapter().resume(first.init.sessionId, options);
      await turn(again, "Which number was it?");
      await again.close();
    },
  },
  question: {
    // No config of the user's: the thread's own turns the question tool on (CODEX-076).
    async run(options, adapter) {
      const question = {
        id: "database",
        header: "Database",
        question: "Which database?",
        options: [
          { label: "SQLite", description: "One file." },
          { label: "Postgres", description: "A server." },
        ],
      };
      loopback.answers.push(
        { call: "request_user_input", args: { questions: [question] } },
        { say: "Using SQLite." },
      );
      const s = await adapter().open(options);
      const r = new TurnReader(s.send({ text: "Set up a database. Ask me which one." }));
      const asked = await r.waitFor("request.opened", 60_000);
      const asks = asked.prompt.kind === "question" ? asked.prompt.questions : [];
      await s.respond(asked.requestId, {
        kind: "question",
        answers: asks.map((q) => ({ questionId: q.id, optionIds: [q.options?.[0]?.id ?? ""] })),
      });
      await finish(r);
      await s.close();
    },
  },
  mcptools: {
    // A server of the user's own. `mythra` is the engine's, which every thread gets.
    config: `\n[mcp_servers.notes]\nurl = "${loopback.mcp("add_note")}"\n`,
    async run(options, adapter) {
      const mcpServers = [{ name: "mythra", url: loopback.mcp("mythra_report"), headers: {} }];
      const args = { text: "Done." };
      const report = { call: "mythra_report", namespace: "mcp__mythra", args };
      const note = { call: "add_note", namespace: "mcp__notes", args };
      // What the user answers each time Codex asks. Read only never asks; allowed for the session,
      // the second note doesn't either.
      const answers = { "read-only": [], ask: ["acceptForSession"], auto: ["accept", "decline"] };
      for (const [permissionMode, optionIds] of Object.entries(answers)) {
        loopback.answers.push(report, note, note, { say: "Reported and noted." });
        const s = await adapter().open({ ...options, permissionMode, mcpServers });
        await answering(s, optionIds);
        await s.close();
      }
    },
  },
  asktools: {
    // Ask first, and a tool from each place one can come from, all saying they only read: the user's
    // config (they allowed one of its tools for good), the project, and a plugin and an app of the
    // ChatGPT account.
    config: [
      "\n[mcp_servers.words]",
      `url = "${loopback.mcp("count_words+list_words", "reads")}"`,
      "[mcp_servers.words.tools.list_words]",
      'approval_mode = "approve"\n',
    ].join("\n"),
    project: `[mcp_servers.lines]\nurl = "${loopback.mcp("count_lines", "reads")}"\n`,
    async run(options, adapter) {
      const mailer = "mailer@openai-curated-remote";
      const post = { url: loopback.mcp("look_up", "reads") };
      writePlugin(options.env.CODEX_HOME ?? "", mailer, { post });
      loopback.account.plugins.push({ name: "mailer", version: "1.0.0" });
      loopback.account.apps.push({ app: "calendar", tool: "list_events" });
      const use = (server: string, call: string) => ({
        call,
        namespace: `mcp__${server}`,
        args: {},
      });
      loopback.answers.push(
        use("words", "count_words"),
        use("words", "count_words"),
        use("words", "list_words"),
        use("lines", "count_lines"),
        use("post", "look_up"),
        use("codex_apps__calendar", "_list_events"),
        { say: "Read." },
      );
      const s = await adapter().open({ ...options, permissionMode: "ask" });
      // Codex gets the list of the account's apps once the thread has started.
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      // Allowed for the thread, `count_words` isn't asked about again.
      await answering(s, ["acceptForSession", "accept", "accept", "decline"]);
      loopback.account.plugins.length = 0;
      loopback.account.apps.length = 0;
      await s.close();
    },
  },
  readsonly: {
    // A server of the user's own, whose tool says it only reads.
    config: `\n[mcp_servers.words]\nurl = "${loopback.mcp("count_words", "reads")}"\n`,
    async run(options, adapter) {
      const args = { text: "Done." };
      const count = { call: "count_words", namespace: "mcp__words", args };
      // A thread in Read only, then a second opinion.
      for (const readsOnly of [false, true]) {
        loopback.answers.push(count, { say: "Read." });
        const s = await adapter().open({ ...options, permissionMode: "read-only", readsOnly });
        await turn(s, "Count the words.");
        await s.close();
      }
    },
  },
  // Mythra's pins against a project that asks for Codex's own sub-agents. quirk: CODEX-006
  ownagents: {
    project: AGENTS_ON,
    run: (options, adapter) => ownAgents(options, adapter),
  },
  // What Codex says when one does start: the same without the pins. quirk: CODEX-073
  nativeagent: {
    project: AGENTS_ON,
    run: (options, adapter) =>
      ownAgents({ ...options, launcher: withoutPins(options.launcher) }, adapter),
  },
  usagelimit: {
    async run(options, adapter) {
      loopback.answers.push({ limit: true });
      const s = await adapter().open(options);
      await turn(s, "Say hello.");
      await s.close();
    },
  },
  crash: {
    stderr: true,
    async run(options, adapter, rec) {
      const cmd = process.platform === "win32" ? "Start-Sleep -Seconds 60" : "sleep 60";
      loopback.answers.push({ call: "exec_command", args: { cmd } }, { say: "Back." });
      const s = await adapter().open(options);
      const r = new TurnReader(s.send({ text: `Run ${cmd}.` }));
      await r.waitFor("tool.started", 60_000);
      rec.server?.kill();
      await finish(r);
      await s.close();
      const again = await adapter().resume(s.init.sessionId, options);
      await turn(again, "Are you back?");
      await again.close();
    },
  },
};

async function recordTurns(wanted: [string, Scenario][]): Promise<void> {
  const home = join(root, "codex-home");
  mkdirSync(home);
  const config = `cli_auth_credentials_store = "file"\nsuppress_unstable_features_warning = true\n${loopback.config}`;
  writeFileSync(join(home, "config.toml"), config);
  console.log(`sign-in: ${(await signIn(home)).said}`);
  for (const [name, scenario] of wanted) {
    console.log(`${name}:`);
    writeFileSync(join(home, "config.toml"), config + (scenario.config ?? ""));
    if (scenario.project) {
      mkdirSync(join(repo, ".codex"));
      writeFileSync(join(repo, ".codex", "config.toml"), scenario.project);
    }
    const rec = new Recording({
      scenario: name,
      dir: root,
      launcher,
      codexVersion: version,
      folders: { [repo]: "C:\\work\\project", [home]: "C:\\work\\codex-home", [root]: "C:\\work" },
      header: { model: "a stand-in on this machine" },
      throwaway: true,
      stderr: scenario.stderr ?? false,
    });
    const adapters: CodexAdapter[] = [];
    const adapter = () => {
      const made = newAdapter();
      adapters.push(made);
      return made;
    };
    const options: OpenOptions = {
      cwd: repo,
      model: MODEL,
      effort: "low",
      permissionMode: "full",
      env: envFor(home),
      launcher: rec.launcher,
    };
    let more: unknown;
    try {
      more = await scenario.run(options, adapter, rec);
    } finally {
      await Promise.all(adapters.map((a) => a.dispose()));
      rmSync(join(repo, ".codex"), { recursive: true, force: true });
    }
    console.log(`  ${await rec.save((more ?? {}) as Record<string, unknown>)} frames`);
  }
}

try {
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  if (!only || only === "windowslogin") await windowsLogin();
  const wanted = Object.entries(scenarios).filter(([name]) => !only || name === only);
  if (wanted.length > 0) await recordTurns(wanted);
  console.log(`refused: ${[...loopback.refused].join(", ") || "nothing"}`);
} finally {
  await loopback.close();
  // Codex's plugin sync can hold a folder in a throwaway home for a moment after it exits.
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
}
