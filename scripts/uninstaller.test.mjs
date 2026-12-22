// An uninstall of 2.0 must never delete what 1.x left (decisions/0011). 2.0 has 1.x's identifier: the box
// in Tauri's uninstaller deletes the folders named after it (PLATFORM-043), and Tauri would have put the
// window's files in one of them (PLATFORM-044). `pnpm staging:drill` uninstalls for real; these are the
// parts that a change here or an update of Tauri could break unseen.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { flavorConf } from "../apps/desktop/scripts/desktop.mjs";
import { enginePaths } from "../apps/engine/src/bootstrap/paths.ts";
import { KEY_ACCOUNTS } from "../apps/engine/src/testing/keychain.ts";
import { repoRoot } from "./lib/proc.mjs";

const tauriDir = join(repoRoot, "apps", "desktop", "src-tauri");
const source = (...path) => readFileSync(join(tauriDir, ...path), "utf8");
const hooks = source("nsis", "hooks.nsh");

/** The CLI this repo builds with. Tauri's NSIS script and texts are in it, as they were written. */
function tauriCli() {
  const cli = createRequire(join(repoRoot, "apps", "desktop", "package.json")).resolve(
    "@tauri-apps/cli/package.json",
  );
  const require = createRequire(cli);
  for (const name of Object.keys(require(cli).optionalDependencies)) {
    try {
      return readFileSync(require.resolve(name), "latin1").replaceAll("\r\n", "\n");
    } catch {
      // Another platform's.
    }
  }
  throw new Error("no Tauri CLI for this platform");
}

/** Instructions only: no comments, and nothing that only runs when setup is built. */
const instructions = (text) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^(;|#|!(define|ifndef|error|endif)\b)/.test(line));

/** What stands between `from` and the next `to`. */
function between(text, from, to) {
  const start = text.indexOf(from) + from.length;
  expect(start, from).toBeGreaterThanOrEqual(from.length);
  const end = text.indexOf(to, start);
  expect(end, to).toBeGreaterThan(-1);
  return text.slice(start, end);
}

/** The names in one of the shell's lists. */
function list(file, name) {
  const [, items] = source("src", file).match(
    new RegExp(`const ${name}: \\[&str; \\d+\\] = \\[([^\\]]*)\\]`),
  );
  return [...items.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
}

const deletes = (text) => instructions(text).filter((line) => /^(RMDir|Delete)\s/i.test(line));
const strings = (text) =>
  Object.fromEntries(
    [...text.matchAll(/^LangString (\w+) \$\{LANG_ENGLISH\} (".*")$/gm)].map((m) => m.slice(1)),
  );

describe("the uninstaller", () => {
  it("is built with our hooks and our text for the box, whatever the identity", () => {
    for (const flavor of ["beta", "release", "staging"]) {
      expect(flavorConf(flavor).bundle.windows.nsis).toEqual({
        installMode: "currentUser",
        installerHooks: "./nsis/hooks.nsh",
        languages: ["English"],
        customLanguageFiles: { English: "./nsis/English.nsh" },
      });
    }
  });

  it("switches off the only part of Tauri's script that deletes the user's data", () => {
    const cli = tauriCli();
    const section = between(cli, "\nSection Uninstall\n", "\nSectionEnd");
    const [before, after] = section.split(/\$\{If\} \$DeleteAppDataCheckboxState = 1\n/);
    const [cleanup] = after.split(/\$\{EndIf\}/);
    const recursive = /^\s*RMDir\s.*\/r\b.*$/gim;
    const folders = cleanup
      .match(recursive)
      ?.map((line) => line.trim().replace(/\$\{BUNDLEID\}/, "ID"));
    expect(folders).toEqual(['RmDir /r "$APPDATA\\ID"', 'RmDir /r "$LOCALAPPDATA\\ID"']);
    expect(cli.match(recursive)).toHaveLength(2);
    // Our hook runs first, and nothing sets the variable again.
    const [, rest] = before.split("!insertmacro NSIS_HOOK_PREUNINSTALL\n");
    expect(rest).not.toContain("$DeleteAppDataCheckboxState");

    const hook = between(hooks, "!macro NSIS_HOOK_PREUNINSTALL\n", "!macroend");
    expect(instructions(hook).slice(0, 2)).toEqual([
      "StrCpy $MythraErase $DeleteAppDataCheckboxState",
      "StrCpy $DeleteAppDataCheckboxState 0",
    ]);
    // What the user asked for is done by the helper, which goes by exact names (below).
    expect(deletes(hooks)).toEqual([]);
  });

  it("deletes 2.0's own folders and keys when asked, all of them and no others", () => {
    const root = join("home", ".mythra", "code");
    const beside = Object.values(enginePaths(root))
      .filter((path) => path !== root && dirname(path) === dirname(root))
      .map((path) => basename(path).replace("code-", ""));
    expect(list("erase.rs", "BESIDE")).toEqual(beside.sort());
    expect(list("erase.rs", "KEYS")).toEqual([...KEY_ACCOUNTS].sort());
    // This one is the window's.
    expect(beside).not.toContain("window");
  });

  it("deletes the window's files where the window has them, which is never 1.x's folder", () => {
    // These builds have them in the folder named after the identifier, and an uninstall deletes that.
    const named = list("paths.rs", "NEVER_1X");
    for (const flavor of ["release", "staging"]) {
      expect(named).not.toContain(flavorConf(flavor).identifier);
    }
    // The window and the eraser ask the same function.
    for (const file of ["chrome.rs", "erase.rs"]) {
      expect(source("src", file), file).toContain("window_files(");
    }
  });

  it("says so in the box, and has Tauri's own words everywhere else", () => {
    const { deleteAppData: box, ...ours } = strings(source("nsis", "English.nsh"));
    const { deleteAppData: _, ...tauris } = strings(tauriCli());
    expect(ours).toEqual(tauris);
    expect(box).toContain("1.x data is kept");
  });
});
