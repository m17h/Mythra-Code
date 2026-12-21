// Extra Claude sign-ins (M3.38, decisions/0013). An account's folder gets the user's settings with
// no credential in them, links to their skills, and never their sign-in or sessions; the user's
// own folder is only read. A conversation moves to another account by its own transcript.
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { claudeAccounts } from "./accounts.ts";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** Every file under `dir` with its content hash and modified time. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, e.name);
      const key = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path, key);
      else {
        const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
        out[key] = `${hash}:${statSync(path).mtimeMs}`;
      }
    }
  };
  walk(dir, "");
  return out;
}

const SESSION = "7b0c9d1e-0000-4000-8000-00000000c1a5";

function userFolder() {
  root = mkdtempSync(join(tmpdir(), "mythra-claude-accounts-"));
  const main = join(root, ".claude");
  const write = (rel: string, text: string) => {
    mkdirSync(join(main, rel, ".."), { recursive: true });
    writeFileSync(join(main, rel), text);
  };
  write(".credentials.json", '{"claudeAiOauth":{"accessToken":"the user\'s"}}\n');
  write(".claude.json", '{"oauthAccount":{"emailAddress":"user@example.invalid"}}\n');
  write(
    "settings.json",
    JSON.stringify({
      model: "opus",
      apiKeyHelper: "/usr/local/bin/key",
      forceLoginMethod: "console",
      env: { ANTHROPIC_API_KEY: "sk-ant-test", CLAUDE_CODE_USE_BEDROCK: "1", MY_FLAG: "1" },
    }),
  );
  write("CLAUDE.md", "be brief\n");
  write("skills/mine/SKILL.md", "mine\n");
  write(`projects/C--work-demo/${SESSION}.jsonl`, '{"type":"user"}\n');
  write(`projects/C--work-demo/${SESSION}/subagents/agent-1.jsonl`, '{"type":"assistant"}\n');
  write("projects/C--work-demo/another.jsonl", '{"type":"user"}\n');
  return { main, home: join(root, "accounts", "claude", "k7q2m9xa") };
}

it("builds an account's folder without the user's sign-in or any key, and never writes theirs", () => {
  const { main, home } = userFolder();
  const before = snapshot(main);
  claudeAccounts.prepare(home, main);
  claudeAccounts.prepare(home, main);

  expect(existsSync(join(home, ".credentials.json"))).toBe(false);
  expect(existsSync(join(home, ".claude.json"))).toBe(false);
  expect(existsSync(join(home, "projects"))).toBe(false);
  expect(JSON.parse(readFileSync(join(home, "settings.json"), "utf8"))).toEqual({
    model: "opus",
    env: { MY_FLAG: "1" },
  });
  expect(readFileSync(join(home, "CLAUDE.md"), "utf8")).toBe("be brief\n");
  expect(lstatSync(join(home, "skills")).isSymbolicLink()).toBe(true);
  expect(readFileSync(join(home, "skills", "mine", "SKILL.md"), "utf8")).toBe("mine\n");
  expect(snapshot(main)).toEqual(before);
  // The subscription sign-in (claude.ai), never the Console's API-key one.
  expect(claudeAccounts.signIn("claude").args).toEqual([
    "--setting-sources",
    "",
    "auth",
    "login",
    "--claudeai",
  ]);
});

it("drops a settings copy it can't read rather than keep a key in it", () => {
  const { main, home } = userFolder();
  writeFileSync(join(main, "settings.json"), '{ "env": { "ANTHROPIC_API_KEY": "sk-ant-test" }, }');
  claudeAccounts.prepare(home, main);
  expect(existsSync(join(home, "settings.json"))).toBe(false);
});

it("carries a conversation by copying its transcript and its own folder, nothing else", () => {
  const { main, home } = userFolder();
  const before = snapshot(main);
  expect(claudeAccounts.carry?.(SESSION, main, home)).toBe(true);
  const projects = join(home, "projects", "C--work-demo");
  expect(readdirSync(projects).sort()).toEqual([SESSION, `${SESSION}.jsonl`]);
  expect(readFileSync(join(projects, SESSION, "subagents", "agent-1.jsonl"), "utf8")).toContain(
    "assistant",
  );
  expect(snapshot(main)).toEqual(before);
  // Nothing to carry, or a name that would reach outside the folder.
  expect(claudeAccounts.carry?.("0b1e2d3c-0000-4000-8000-000000000000", main, home)).toBe(false);
  expect(claudeAccounts.carry?.("../../.credentials", main, home)).toBe(false);
});
