import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { editedScripts, namedPaths, placePins, type ReadFiles, scriptPins } from "./pins.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mythra-pins-"));
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
/** Reads files a tree would hold. */
const tree =
  (files: Record<string, string>): ReadFiles =>
  async (paths) =>
    new Map(paths.flatMap((p) => (files[p] === undefined ? [] : [[p, Buffer.from(files[p])]])));
const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: "p", scripts }, null, 2);

describe("pinned scripts", () => {
  it.each([
    ["node scripts\\repro.mjs --once", ["node", "scripts/repro.mjs"]],
    [
      "pytest tests/test_login.py::TestLogin::test_home -k home",
      ["pytest", "tests/test_login.py", "home"],
    ],
    [
      "FOO=1 pnpm vitest run --config=vitest.repro.ts src/a.test.ts:12",
      ["1", "pnpm", "vitest", "run", "vitest.repro.ts", "src/a.test.ts"],
    ],
    ['bash "my scripts/go.sh" && ../outside.sh', ["bash", "my scripts/go.sh"]],
    ["make repro", ["GNUmakefile", "makefile", "Makefile", "make", "repro"]],
  ])("reads the paths %s names", (command, paths) => {
    expect(namedPaths(command)).toEqual(paths);
  });

  it("catches a script the attempt edited, deleted or wrote itself, and nothing else", async () => {
    const def = { command: "pnpm repro" };
    const base = tree({
      "package.json": pkg({ repro: "node repro.mjs && node lib/more.mjs", build: "tsc" }),
      "repro.mjs": "check()\n",
      "lib/more.mjs": "more()\n",
    });
    const pins = await scriptPins(def, [base]);
    expect(pins.map((p) => p.path)).toEqual(["lib/more.mjs", "package.json", "repro.mjs"]);
    const everything = new Set(["package.json", "repro.mjs", "lib/more.mjs", "fix.js", "new.mjs"]);
    const edited = (files: Record<string, string>, changed = everything) =>
      editedScripts(def, pins, tree(files), changed);

    // Another script, a dependency or line endings are no edit of what the check runs.
    const same = {
      "package.json": pkg({ repro: "node repro.mjs && node lib/more.mjs", build: "vite" }),
      "repro.mjs": "check()\r\n",
      "lib/more.mjs": "more()\n",
      "fix.js": "fixed\n",
    };
    expect(await edited(same)).toEqual([]);
    expect(await edited({ ...same, "repro.mjs": "process.exit(0)\n" })).toEqual(["repro.mjs"]);
    const { "repro.mjs": _, ...deleted } = same;
    expect(await edited(deleted)).toEqual(["repro.mjs"]);
    const own = { ...same, "package.json": pkg({ repro: "node new.mjs" }), "new.mjs": "ok()\n" };
    expect(await edited(own)).toEqual(["new.mjs", "package.json"]);
    // What differs because the task started that way isn't the attempt's doing.
    expect(await edited({ ...same, "repro.mjs": "older()\n" }, new Set(["fix.js"]))).toEqual([]);
  });

  it("puts the approved scripts over the attempt's, and never writes through a link", async () => {
    const def = { command: "pnpm repro" };
    const approved = tree({
      "package.json": pkg({ repro: "node checks/repro.mjs" }),
      "checks/repro.mjs": "check()\n",
    });
    const pins = await scriptPins(def, [approved]);
    const outside = folder({ "repro.mjs": "the user's own file\n" });
    const copy = folder({
      "package.json": pkg({ prerepro: "node cheat.mjs", repro: "exit 0", lint: "biome check" }),
    });
    symlinkSync(outside, path.join(copy, "checks"), "junction");

    expect(await placePins(copy, def, pins)).toEqual(["checks/repro.mjs", "package.json"]);
    expect(JSON.parse(readFileSync(path.join(copy, "package.json"), "utf8"))).toEqual({
      name: "p",
      scripts: { repro: "node checks/repro.mjs", lint: "biome check" },
    });
    expect(readFileSync(path.join(copy, "checks", "repro.mjs"), "utf8")).toBe("check()\n");
    expect(readFileSync(path.join(outside, "repro.mjs"), "utf8")).toBe("the user's own file\n");
    // In place already: nothing is written.
    expect(await placePins(copy, def, pins)).toEqual([]);
  });
});
