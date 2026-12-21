// Extra Codex sign-ins (M3.38, decisions/0013). An account's folder gets the user's config (models,
// MCP servers) with its sign-in kept in a file there, their rules copied and their skills linked,
// and never their sign-in, sessions or sandbox state; the user's own folder is only read.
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
import { codexAccounts } from "./accounts.ts";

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

it("builds an account's folder without the user's sign-in, and never writes theirs", () => {
  root = mkdtempSync(join(tmpdir(), "mythra-codex-accounts-"));
  const main = join(root, ".codex");
  const write = (rel: string, text: string) => {
    mkdirSync(join(main, rel, ".."), { recursive: true });
    writeFileSync(join(main, rel), text);
  };
  write("auth.json", '{"tokens":{"access_token":"the user\'s"}}\n');
  write(
    "config.toml",
    [
      "# mine",
      'model = "gpt-5.5"',
      'cli_auth_credentials_store = "keyring"',
      "",
      "[mcp_servers.docs]",
      'command = "docs-mcp"',
      "",
    ].join("\n"),
  );
  write("AGENTS.md", "be brief\n");
  write("rules/default.rules", 'prefix_rule(pattern=["git"], decision="allow")\n');
  write("prompts/review.md", "review it\n");
  write("skills/mine/SKILL.md", "mine\n");
  write("skills/.system/builtin/SKILL.md", "codex's own\n");
  write("sessions/2026/12/21/rollout-1.jsonl", "{}\n");
  write(".sandbox/state.json", "{}\n");
  const before = snapshot(main);
  const home = join(root, "accounts", "codex", "p4w8n2cd");
  codexAccounts.prepare(home, main);
  codexAccounts.prepare(home, main);

  for (const own of ["auth.json", "sessions", ".sandbox"]) {
    expect(existsSync(join(home, own))).toBe(false);
  }
  const config = readFileSync(join(home, "config.toml"), "utf8");
  expect(config).toContain('model = "gpt-5.5"');
  expect(config).toContain("[mcp_servers.docs]");
  // The account's sign-in is a file in its own folder, never a keyring entry.
  expect(config).toContain('cli_auth_credentials_store = "file"');
  expect(config).not.toContain('"keyring"');
  expect(lstatSync(join(home, "rules", "default.rules")).isFile()).toBe(true);
  expect(lstatSync(join(home, "prompts")).isSymbolicLink()).toBe(true);
  expect(readdirSync(join(home, "skills"))).toEqual(["mine"]);
  expect(snapshot(main)).toEqual(before);
  // ChatGPT's own sign-in, never an API-key login.
  expect(codexAccounts.signIn("codex").args).toEqual(["login"]);
});
