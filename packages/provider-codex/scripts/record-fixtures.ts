// Records real sessions of the installed Codex on the user's own ChatGPT sign-in (M2.3). `login` is
// the handshake alone and costs nothing; each other scenario is one tiny paid turn on a cheap model.
//
//   MYTHRA_RECORD=1 node packages/provider-codex/scripts/record-fixtures.ts [scenario …]
//
// Without names: login, plain, approval, interrupt and steer. `askfirst` and `sandboxcwd` run only
// when named, the second on Windows. What a cheap turn can't show is in record-loopback.ts.
//
// The user's Codex home stays as it was. Every thread is ephemeral, so nothing is saved to their
// history and no background memory job starts (CODEX-067). The throwaway repo is trusted on the
// command line, so Codex doesn't add it to config.toml (CODEX-048). The script compares config.toml
// and auth.json after every scenario, and stops at the first change.
//
// Throwaway folders go in MYTHRA_RECORD_ROOT (default: the OS temp folder) and are deleted. Keep it
// outside the temp folder, which a sandboxed command may write, so `askfirst` proves something. With
// MYTHRA_SPAWN_HELPER (a built `mythra-spawn`), Codex and all it starts end with this script.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildProviderEnv,
  createProcessLauncher,
  type ProviderSession,
  TurnReader,
  turnStreamProblems,
} from "@mythra/provider-kit";
import { createCodexAdapter } from "../src/adapter.ts";
import { Recording } from "./lib/recording.ts";

if (process.env.MYTHRA_RECORD !== "1") {
  console.error("Set MYTHRA_RECORD=1: this runs paid turns against the installed Codex.");
  process.exit(2);
}
const MODEL = process.env.CODEX_FIXTURE_MODEL ?? "gpt-6-luna";
const windows = process.platform === "win32";
const codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex");
const root = mkdtempSync(
  join(process.env.MYTHRA_RECORD_ROOT ?? tmpdir(), "mythra-codex-recording-"),
);
if (root.includes(".")) throw new Error(`Codex can't be told to trust a path with a dot: ${root}`);
const repo = join(root, "project");
const outside = join(root, "outside");
/** Folders and what each is called in the fixtures; `sandboxcwd` adds its own. */
const folders: Record<string, string> = {
  [repo]: "C:\\work\\project",
  [outside]: "C:\\work\\outside",
  [root]: "C:\\work",
  [codexHome]: "C:\\work\\codex-home",
};

const launcher = createProcessLauncher({ helperPath: process.env.MYTHRA_SPAWN_HELPER ?? null });
const env = buildProviderEnv({ parent: process.env, allow: ["CODEX_HOME"] });
const machine = { env, platform: process.platform, homeDir: homedir(), launcher };
const found = await createCodexAdapter().locate(machine);

const newAdapter = (idleMs = 0) =>
  createCodexAdapter({
    command: {
      path: found.path,
      args: ["app-server", "-c", `projects.${repo}.trust_level="trusted"`],
    },
    serverFolder: join(root, "server"),
    supervisorOptions: { idleMs },
  });

const newRecording = (scenario: string, header: Record<string, unknown>) =>
  new Recording({
    scenario,
    dir: root,
    launcher,
    codexVersion: found.version ?? "unknown",
    folders,
    header,
  });

/** What Codex answers before any thread: the sign-in, the models and the plan's limits. */
async function login(): Promise<void> {
  const file = join(codexHome, "auth.json");
  // Only the size: Credential Manager can't hold a login this large. quirk: CODEX-004
  const rec = newRecording("login", existsSync(file) ? { loginBytes: statSync(file).size } : {});
  const adapter = newAdapter(5_000); // one process for all three reads
  const ctx = { ...machine, launcher: rec.launcher };
  const detected = await adapter.detect(ctx);
  const models = await adapter.models(ctx);
  const limits = await adapter.limits?.read(ctx);
  await adapter.dispose();
  console.log(`  ${detected.status}, ${detected.auth?.label}, ${models.length} models`);
  console.log(`  limits: ${JSON.stringify(limits)}; ${await rec.save()} frames`);
}

interface Scenario {
  mode: string;
  prompt: string;
  cwd?: () => string;
  /** What happens while the turn runs. */
  act?: (s: ProviderSession, r: TurnReader) => Promise<void>;
}

/** Allows every request until the turn ends. */
async function allowAll(s: ProviderSession, r: TurnReader): Promise<void> {
  const answered = new Set<string>();
  for (;;) {
    const asked = await r
      .waitFor("request.opened", 180_000, (e) => !answered.has(e.requestId))
      .catch(() => null);
    if (!asked) return;
    answered.add(asked.requestId);
    const allow = asked.options.find((o) => o.kind === "allow");
    if (allow) await s.respond(asked.requestId, { kind: "approval", optionId: allow.id });
  }
}

const sleep = (seconds: number) =>
  windows ? `Start-Sleep -Seconds ${seconds}` : `sleep ${seconds}`;
const create = (path: string) =>
  windows ? `New-Item -ItemType File -Path '${path}'` : `touch '${path}'`;

const scenarios: Record<string, Scenario> = {
  plain: { mode: "read-only", prompt: "Reply with exactly the word: hello" },
  approval: {
    mode: "ask",
    prompt: `Run exactly this shell command and nothing else, then say done: ${create("hello.txt")}`,
    act: allowAll,
  },
  interrupt: {
    mode: "full",
    prompt: `Run exactly this shell command and nothing else: ${sleep(60)}`,
    async act(s, r) {
      await r.waitFor("tool.started", 120_000);
      await s.interrupt();
    },
  },
  steer: {
    mode: "full",
    prompt: `Run exactly this shell command and nothing else: ${sleep(8)}. Then do what I say next.`,
    async act(s, r) {
      await r.waitFor("tool.started", 120_000);
      const sent = await s.steer?.({ text: "Reply with exactly the word: steered" });
      console.log(`  steer: ${JSON.stringify(sent)}`);
    },
  },
  // Ask first: an edit in the project asks, and an allowed command can write outside the project
  // (decisions/0009).
  // quirk: CODEX-060
  askfirst: {
    mode: "ask",
    prompt:
      "Do two things in order. 1. Use apply_patch (your file editing tool, not a shell command) " +
      "to create notes.txt in the current folder containing the single line: hello. 2. Call " +
      `exec_command to run exactly this shell command: ${create(join(outside, "from-codex.txt"))}. ` +
      "If a step needs approval, the harness asks me and I will answer. Then say done.",
    act: allowAll,
  },
  // quirk: CODEX-056
  sandboxcwd: {
    mode: "auto",
    prompt:
      "Run exactly this shell command and nothing else, then reply with its output: (Get-Location).Path",
    cwd: privateWorktree,
  },
};
const BY_DEFAULT = ["login", "plain", "approval", "interrupt", "steer"];

async function record(name: string, sc: Scenario): Promise<void> {
  const rec = newRecording(name, { model: MODEL });
  const adapter = newAdapter();
  try {
    const s = await adapter.open({
      cwd: sc.cwd ? sc.cwd() : repo,
      model: MODEL,
      effort: "low",
      permissionMode: sc.mode,
      env,
      launcher: rec.launcher,
      ephemeral: true,
    });
    const r = new TurnReader(s.send({ text: sc.prompt }));
    await sc.act?.(s, r);
    const events = await r.finish(180_000);
    console.log(`  ${events.map((e) => e.type).join(", ")}: ${JSON.stringify(r.terminal())}`);
    for (const problem of turnStreamProblems(events)) console.log(`  PROBLEM: ${problem}`);
    await s.close();
    const saved = readdirSync(join(codexHome, "sessions"), { recursive: true });
    const mine = saved.filter((f) => String(f).includes(s.init.sessionId));
    if (mine.length > 0) throw new Error(`Codex saved the thread: ${mine.join(", ")}`);
  } finally {
    await adapter.dispose();
  }
  console.log(`  ${await rec.save()} frames`);
}

const privateRoots: string[] = [];
/** A linked worktree of the repo inside a folder only SYSTEM and the user can open (0001 §2.7). */
function privateWorktree(): string {
  const dir = mkdtempSync(join(tmpdir(), "mythra-codex-private-"));
  privateRoots.push(dir);
  folders[dir] = "C:\\private";
  const state = join(dir, "state");
  mkdirSync(state);
  const sys32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const who = execFileSync(join(sys32, "whoami.exe"), ["/user", "/fo", "csv", "/nh"], {
    encoding: "utf8",
  });
  const sid = who.trim().split(",")[1]?.replace(/"/g, "");
  const owner = ["/grant:r", "*S-1-5-18:(OI)(CI)F", "/grant:r", `*${sid}:(OI)(CI)F`];
  execFileSync(join(sys32, "icacls.exe"), [state, "/inheritance:r", ...owner], { stdio: "ignore" });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  const id = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid"];
  git(...id, "commit", "-q", "--allow-empty", "-m", "init");
  const wt = join(state, "worktrees", "wt");
  git("worktree", "add", "-q", "-b", "wt", wt);
  return wt;
}

/** The files of the user's that a recording must not change. */
function fingerprint(): string {
  const of = (name: string) => {
    const file = join(codexHome, name);
    return existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : "-";
  };
  return `config.toml ${of("config.toml")}, auth.json ${of("auth.json")}`;
}

const wanted = process.argv.length > 2 ? process.argv.slice(2) : BY_DEFAULT;
const before = fingerprint();
console.log(`before: ${before}`);
try {
  for (const dir of [repo, outside]) mkdirSync(dir);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  for (const name of wanted) {
    console.log(`${name}:`);
    const scenario = scenarios[name];
    if (name === "login") await login();
    else if (scenario) await record(name, scenario);
    else throw new Error(`no scenario "${name}"`);
    if (fingerprint() !== before) throw new Error(`the user's files changed: ${fingerprint()}`);
  }
  console.log("config.toml and auth.json are unchanged");
} finally {
  for (const dir of [root, ...privateRoots]) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  }
}
