// Suggestions for the Run button: what a user without a terminal gets offered. A wrong one is a
// button that fails on its first press.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Store } from "@mythra/core";
import { engine } from "@mythra/core";
import { afterEach, describe, expect, it } from "vitest";
import { suggestRunCommands } from "./run-suggest.ts";

let dir = "";
function project(files: Record<string, string>): string {
  dir = mkdtempSync(join(tmpdir(), "mythra-run-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
afterEach(() => rmSync(dir || join(tmpdir(), "none"), { recursive: true, force: true }));

const pkg = (scripts: Record<string, string>) =>
  JSON.stringify({ scripts, dependencies: { vite: "1" } });

describe("suggestRunCommands", () => {
  it("offers start, tests and build, with an install while the packages are missing", async () => {
    const root = project({
      "package.json": pkg({ dev: "vite", test: "vitest run", build: "vite build" }),
      "pnpm-lock.yaml": "",
    });
    const brief = async () =>
      (await suggestRunCommands(root)).map((s) => [s.name, s.run, s.beforeEachRun]);
    expect(await brief()).toEqual([
      ["Dev server", "pnpm run dev", "pnpm install"],
      ["Tests", "pnpm test", "pnpm install"],
      ["Build", "pnpm run build", "pnpm install"],
    ]);
    mkdirSync(join(root, "node_modules"));
    expect((await brief())[0]).toEqual(["Dev server", "pnpm run dev", null]);
  });

  it("looks in the folders of a project with no app at its root", async () => {
    const root = project({
      "frontend/package.json": pkg({ dev: "vite" }),
      "backend/manage.py": "",
      "docs/readme.txt": "",
    });
    expect(await suggestRunCommands(root)).toMatchObject([
      { name: "Dev server (backend)", run: "python manage.py runserver", cwd: "backend" },
      { name: "Dev server (frontend)", run: "npm run dev", cwd: "frontend" },
    ]);
  });
});

describe("a Run config from before there were several commands", () => {
  it("keeps its command as the default", async () => {
    const doc = JSON.stringify({ run: "pnpm dev", beforeEachRun: "pnpm i", cwd: "web" });
    const store = { get: async () => ({ doc }) } as unknown as Store;
    const { commands } = await engine.loadRunConfig(store, "prj_1");
    expect(commands).toEqual([
      { id: "rcm_first", name: "App", run: "pnpm dev", beforeEachRun: "pnpm i", cwd: "web" },
    ]);
  });
});
