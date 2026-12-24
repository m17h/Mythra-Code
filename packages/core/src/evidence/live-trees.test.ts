// Watching a checkout's files (lifecycle.md §9.3) with a real folder and watcher, and a Git that
// counts its reads. Guards: a build or a dev server writing ignored files must not make Mythra hash
// the repository over and over, and an edit that lands while a read runs must not be lost.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { realClock } from "../engine/support.ts";
import { until } from "../engine/testing/harness.ts";
import { LiveTrees } from "./live-trees.ts";

let dir: string;
let trees: LiveTrees;
/** The paths Git was asked about, how often the files were read, and what the next read waits for. */
let asked: string[];
let reads: number;
let gate: Promise<void>;
/** What was known of the files, each time that changed. */
let told: string[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "mythra-trees-"));
  for (const f of [".git", "dist"]) mkdirSync(join(dir, f));
  asked = [];
  told = [];
  reads = 0;
  gate = Promise.resolve();
  trees = new LiveTrees({
    git: {
      liveTree: async () => {
        const tree = `tree-${++reads}`;
        await gate;
        return tree;
      },
      ignoredPaths: async (_, paths) => {
        asked.push(...paths);
        // macOS also tells that the folder itself was made, by its name, when that was just before.
        return new Set(paths.filter((p) => p.startsWith("dist") || p === basename(dir)));
      },
    },
    clock: realClock,
    log: () => {},
  });
  trees.listen({
    edited: (path) => trees.refresh(path, false),
    changed: (path) => {
      const { tree, behind } = trees.known(path);
      told.push(`${tree}${behind ? " behind" : ""}`);
    },
  });
  trees.follow(new Set([dir]));
  await trees.read(dir);
});

afterEach(async () => {
  await trees.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

it("reads the files again for an edit that counts, not for ignored ones or Git's own", async () => {
  writeFileSync(join(dir, ".git", "index"), "x");
  writeFileSync(join(dir, "dist", "app.js"), "x");
  await until(() => asked.includes("dist/app.js"));
  await trees.idle();
  expect(reads).toBe(1);

  writeFileSync(join(dir, "app.ts"), "x");
  await until(() => told.includes("tree-2"));
  expect(asked.filter((p) => p.startsWith(".git"))).toEqual([]);
});

it("reads again when an edit lands during a read, whose tree is already out of date", async () => {
  let open = () => {};
  gate = new Promise((r) => {
    open = r;
  });
  writeFileSync(join(dir, "a.ts"), "x");
  await until(() => reads === 2);
  writeFileSync(join(dir, "b.ts"), "x");
  await until(() => asked.includes("b.ts"));
  open();
  await until(() => told.includes("tree-3"));
  expect(told).toContain("tree-2 behind");
});
