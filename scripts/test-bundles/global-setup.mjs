// The programs the tests start by the hundred (the fake providers, the engine with them, its
// database worker), bundled into plain JavaScript once per run. Node spends about 50 ms stripping the types of
// even a tiny TypeScript program, as long as the rest of its start takes, and far longer on an engine.
// `builtScript` (provider-kit) finds a bundle by its source; a program without one, or anything
// started outside a test run, runs its TypeScript as usual.
// And the Git that tests start by name is the program itself, not the launcher in front of it, which
// takes more than twice as long (GIT-027; the engine passes it by on its own).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { gitProgram } from "../../packages/git/src/run.ts";

const PROGRAMS = {
  "fake-provider": "packages/provider-kit/src/fake/child.ts",
  "fake-claude": "packages/provider-claude/src/fake/fake-cli.ts",
  "fake-codex": "packages/provider-codex/src/testing/fake-server.ts",
  "fake-cursor": "packages/provider-cursor/src/testing/fake-acp.ts",
  "db-worker": "packages/core/src/store/worker.ts",
  "fake-engine": "apps/engine/src/testing/fake-engine.ts",
};

const root = resolve(import.meta.dirname, "..", "..");

/** Code that looks for a file beside itself still finds it beside its source. */
const atItsSource = {
  name: "at-its-source",
  setup(b) {
    b.onLoad({ filter: /[\\/](apps|packages)[\\/].*\.ts$/ }, ({ path }) => ({
      contents: readFileSync(path, "utf8").replaceAll(
        "import.meta.url",
        JSON.stringify(pathToFileURL(path).href),
      ),
      loader: "ts",
    }));
    // Their `.node` files load only from their own folders.
    b.onResolve({ filter: /^(node-pty|@napi-rs\/keyring)$/ }, ({ path, importer }) => ({
      path: pathToFileURL(createRequire(importer).resolve(path)).href,
      external: true,
    }));
  },
};

export default async function setup(project) {
  const git = gitProgram(process.env);
  if (git !== "git") process.env.PATH = `${dirname(git)}${delimiter}${process.env.PATH}`;
  // While watching, a program may change after it was bundled.
  if (project.config.watch) return;
  const dir = mkdtempSync(join(tmpdir(), "mythra-test-bundles-"));
  await build({
    absWorkingDir: root,
    entryPoints: PROGRAMS,
    outdir: dir,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    outExtension: { ".js": ".mjs" },
    // Some dependencies call require() at runtime; give the ESM output a real one.
    banner: {
      js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);",
    },
    plugins: [atItsSource],
    logLevel: "warning",
  });
  const built = Object.entries(PROGRAMS).map(([name, source]) => [
    resolve(root, source),
    join(dir, `${name}.mjs`),
  ]);
  const list = join(dir, "bundles.json");
  writeFileSync(list, JSON.stringify(Object.fromEntries(built)));
  // The test workers start later, with this environment.
  process.env.MYTHRA_TEST_BUNDLES = list;
  return () => rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
