// The folder helpers behind extra sign-ins (M3.38, decisions/0013). Removing an account deletes
// its folder and nothing else: never a folder outside the accounts folder, and never what one of
// its links points at, which is the user's own. Shared files are copied again only when the
// user's copy changed, and the user's folder is never written.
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
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { removeAccountFolder, shareEntries, shareFiles, shareFolder } from "./accounts.ts";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** Every file under `dir` with its content hash and modified time: what "unchanged" means. */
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

function setup() {
  root = mkdtempSync(join(tmpdir(), "mythra-accounts-"));
  const main = join(root, "main");
  mkdirSync(join(main, "skills", "mine"), { recursive: true });
  writeFileSync(join(main, "skills", "mine", "SKILL.md"), "mine\n");
  writeFileSync(join(main, "auth.json"), "the user's sign-in\n");
  writeFileSync(join(main, "config.toml"), 'model = "a"\n');
  const accounts = join(root, "accounts");
  const home = join(accounts, "codex", "k7q2m9xa");
  mkdirSync(home, { recursive: true });
  return { main, accounts, home };
}

it("deletes an account's folder, never what its links point at, never outside the accounts folder", () => {
  const { main, accounts, home } = setup();
  shareFolder(join(main, "skills"), join(home, "skills"));
  shareEntries(join(main, "skills"), join(home, "prompts-like"));
  writeFileSync(join(home, "auth.json"), "the account's own sign-in\n");
  const before = snapshot(main);

  for (const outside of [accounts, root ?? "", main, join(accounts, "..", "main")]) {
    expect(() => removeAccountFolder(accounts, outside)).toThrow(/inside the accounts folder/);
  }
  removeAccountFolder(accounts, home);
  expect(existsSync(home)).toBe(false);
  expect(snapshot(main)).toEqual(before);
  // Gone already: nothing to do.
  removeAccountFolder(accounts, home);
});

it("copies a shared file again only when the user's changed it, and never writes theirs", () => {
  const { main, home } = setup();
  const before = snapshot(main);
  expect(shareFiles(main, home, ["config.toml", "missing.md"])).toEqual(["config.toml"]);
  // The account's own edit stands until the user's copy changes.
  writeFileSync(join(home, "config.toml"), 'model = "account"\n');
  expect(shareFiles(main, home, ["config.toml"])).toEqual([]);
  expect(readFileSync(join(home, "config.toml"), "utf8")).toBe('model = "account"\n');
  expect(snapshot(main)).toEqual(before);

  writeFileSync(join(main, "config.toml"), 'model = "b"\n');
  const later = new Date(Date.now() + 5_000);
  utimesSync(join(main, "config.toml"), later, later);
  expect(shareFiles(main, home, ["config.toml"])).toEqual(["config.toml"]);
  expect(readFileSync(join(home, "config.toml"), "utf8")).toBe('model = "b"\n');
});

it("links shared folders, follows the user's removals, and keeps the account's own entries", () => {
  const { main, home } = setup();
  mkdirSync(join(main, "skills", ".system"), { recursive: true });
  mkdirSync(join(main, "skills", "gone"), { recursive: true });
  shareEntries(join(main, "skills"), join(home, "skills"), [".system"]);
  expect(readdirSync(join(home, "skills")).sort()).toEqual(["gone", "mine"]);
  expect(lstatSync(join(home, "skills", "mine")).isSymbolicLink()).toBe(true);

  mkdirSync(join(home, "skills", "own"));
  rmSync(join(main, "skills", "gone"), { recursive: true });
  shareEntries(join(main, "skills"), join(home, "skills"), [".system"]);
  expect(readdirSync(join(home, "skills")).sort()).toEqual(["mine", "own"]);
  expect(readFileSync(join(home, "skills", "mine", "SKILL.md"), "utf8")).toBe("mine\n");
});
