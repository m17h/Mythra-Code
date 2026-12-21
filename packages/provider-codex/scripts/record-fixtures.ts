// Records the committed Codex fixtures against the installed Codex (M2.3). Paid: four tiny turns on
// a cheap model in a throwaway Git repo, using the user's own CODEX_HOME (shared mode), and on
// Windows a fifth in a linked worktree below a user-only folder (CODEX-056).
//
//   MYTHRA_RECORD=1 node packages/provider-codex/scripts/record-fixtures.ts [scenario]
//
// Each scenario's raw frames land in MYTHRA_RECORD_DIR (default: a temp dir) and are copied, already
// scrubbed by the recorder, to fixtures/codex/<scenario>.jsonl. The throwaway repo, and the folder
// outside it that `askfirst` writes to, go in MYTHRA_RECORD_ROOT (default: the OS temp folder; keep
// it outside the temp folder, which a sandboxed command may write, so `askfirst` proves something).
// Codex may add a trust entry for the repo to config.toml (CODEX-048); remove it afterwards.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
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
import { fileURLToPath } from "node:url";
import {
  buildProviderEnv,
  createProcessLauncher,
  recorderFromEnv,
  TurnReader,
  turnStreamProblems,
} from "@mythra/provider-kit";
import { createCodexAdapter } from "../src/index.ts";

if (process.env.MYTHRA_RECORD !== "1") {
  console.error("Set MYTHRA_RECORD=1: this runs paid turns against the installed Codex.");
  process.exit(2);
}
const MODEL = process.env.CODEX_FIXTURE_MODEL ?? "gpt-6-luna";
const out = fileURLToPath(new URL("../fixtures/codex/", import.meta.url));
const recordDir = process.env.MYTHRA_RECORD_DIR ?? mkdtempSync(join(tmpdir(), "codex-rec-"));
const root = process.env.MYTHRA_RECORD_ROOT ?? tmpdir();
mkdirSync(root, { recursive: true });
const repo = mkdtempSync(join(root, "mythra-codex-fixture-"));
execFileSync("git", ["init", "-q"], { cwd: repo });
const home = homedir();
const configToml = join(process.env.CODEX_HOME ?? join(home, ".codex"), "config.toml");
const before = statSafe(configToml);
let last = before;

const adapter = createCodexAdapter({ supervisorOptions: { idleMs: 0 } });
// With MYTHRA_SPAWN_HELPER (a built `mythra-spawn`), Codex and everything it starts share a Job
// Object that closes with this script.
const launcher = createProcessLauncher({ helperPath: process.env.MYTHRA_SPAWN_HELPER ?? null });
const env = buildProviderEnv({ parent: process.env, allow: ["CODEX_HOME"] });

type Scenario = {
  name: string;
  mode: string;
  prompt: string | (() => string);
  /** `approve` answers the first request; `approveAll` allows every request until the turn ends. */
  act?: "approve" | "approveAll" | "interrupt";
  /** Where the turn runs; the repo by default. */
  cwd?: () => string;
};
const scenarios: Scenario[] = [
  { name: "plain", mode: "read-only", prompt: "Reply with exactly the word: hello" },
  {
    name: "approval",
    mode: "ask",
    prompt:
      "Run exactly this shell command and nothing else, then say done: New-Item -ItemType File hello.txt",
    act: "approve",
  },
  // Ask first: an edit in the project asks, and an allowed command can write outside the project
  // (decisions/0009).
  // quirk: CODEX-060
  {
    name: "askfirst",
    mode: "ask",
    prompt: () =>
      "Do two things in order. 1. Use apply_patch (your file editing tool, not a shell command) " +
      "to create notes.txt in the current folder containing the single line: hello. 2. Call " +
      `exec_command to run exactly this shell command: ${createOutside()}. If a step needs ` +
      "approval, the harness asks me and I will answer. Then say done.",
    act: "approveAll",
  },
  {
    name: "interrupt",
    mode: "full",
    prompt: "Run exactly this shell command and nothing else: Start-Sleep -Seconds 60",
    act: "interrupt",
  },
  // quirk: CODEX-056
  ...(process.platform === "win32"
    ? [
        {
          name: "sandboxcwd",
          mode: "auto",
          prompt:
            "Run exactly this shell command and nothing else, then reply with its output: (Get-Location).Path",
          cwd: privateWorktree,
        },
      ]
    : []),
];
let privateRoot: string | null = null;
let outside: string | null = null;

try {
  for (const sc of scenarios.filter((s) => !process.argv[2] || s.name === process.argv[2])) {
    const recorder = recorderFromEnv(
      { ...process.env, MYTHRA_RECORD_DIR: recordDir },
      { provider: "codex", scenario: sc.name, scrub: { homeDir: home } },
    );
    const s = await adapter.open({
      cwd: sc.cwd ? sc.cwd() : repo,
      model: MODEL,
      effort: "low",
      permissionMode: sc.mode,
      env,
      launcher,
      recorder,
      onSessionEvent: (e) => console.log("  session:", JSON.stringify(e).slice(0, 200)),
    });
    console.log(
      `${sc.name}: thread ${s.init.sessionId}, ${s.init.auth.label}, codex ${s.init.version}`,
    );
    const prompt = typeof sc.prompt === "string" ? sc.prompt : sc.prompt();
    const r = new TurnReader(s.send({ text: prompt }));
    if (sc.act === "approve") {
      const req = await r.waitFor("request.opened", 120_000);
      const allow = req.options.find((o) => o.kind === "allow");
      console.log("  request:", JSON.stringify(req).slice(0, 300));
      if (allow) await s.respond(req.requestId, { kind: "approval", optionId: allow.id });
    } else if (sc.act === "approveAll") {
      const answered = new Set<string>();
      for (;;) {
        // Ends when the turn ends without another request.
        const req = await r
          .waitFor("request.opened", 180_000, (e) => !answered.has(e.requestId))
          .catch(() => null);
        if (!req) break;
        answered.add(req.requestId);
        const allow = req.options.find((o) => o.kind === "allow");
        console.log("  request:", JSON.stringify(req).slice(0, 300));
        if (allow) await s.respond(req.requestId, { kind: "approval", optionId: allow.id });
      }
    } else if (sc.act === "interrupt") {
      await r.waitFor("tool.started", 120_000);
      await s.interrupt();
    }
    const events = await r.finish(180_000);
    console.log("  events:", events.map((e) => e.type).join(", "));
    console.log("  end:", JSON.stringify(r.terminal()), "problems:", turnStreamProblems(events));
    await s.close();
    if (outside) {
      const made = (p: string) => (existsSync(p) ? "made" : "missing");
      console.log(
        `  notes.txt in the repo: ${made(join(repo, "notes.txt"))}; ` +
          `the file outside it: ${made(join(outside, "from-codex.txt"))}`,
      );
    }
    const now = statSafe(configToml);
    console.log(`  config.toml changed by this scenario: ${now !== last}`);
    last = now;
  }
} finally {
  await adapter.dispose();
  rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  if (privateRoot) rmSync(privateRoot, { recursive: true, force: true, maxRetries: 10 });
  if (outside) rmSync(outside, { recursive: true, force: true, maxRetries: 10 });
}

mkdirSync(out, { recursive: true });
for (const f of readdirSync(recordDir)) {
  const m = f.match(/^codex-([a-z]+)-/);
  if (m) copyFileSync(join(recordDir, f), join(out, `${m[1]}.jsonl`));
}
const after = statSafe(configToml);
console.log(`config.toml unchanged: ${before === after} (${configToml})`);
for (const f of readdirSync(out))
  console.log(`fixture ${f}: ${readFileSync(join(out, f), "utf8").split("\n").length} lines`);

/** A linked worktree of the repo inside a folder only SYSTEM and the user can open (0001 §2.7). */
function privateWorktree(): string {
  privateRoot = mkdtempSync(join(tmpdir(), "mythra-codex-private-"));
  const state = join(privateRoot, "state");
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

/** A folder beside the repo, outside every sandbox root, and the command that makes a file in it. */
function createOutside(): string {
  outside = mkdtempSync(join(root, "mythra-codex-outside-"));
  const file = join(outside, "from-codex.txt");
  return process.platform === "win32"
    ? `New-Item -ItemType File -Path '${file}'`
    : `touch '${file}'`;
}

function statSafe(path: string): string {
  try {
    const s = statSync(path);
    return `${s.size}:${s.mtimeMs}:${readFileSync(path, "utf8").length}`;
  } catch {
    return "missing";
  }
}
