// The programs the tests start by the hundred (the fake providers, the engine with them, its
// database worker), bundled into plain JavaScript once per run. Node spends about 50 ms stripping the types of
// even a tiny TypeScript program, as long as the rest of its start takes, and far longer on an engine.
// `builtScript` (provider-kit) finds a bundle by its source; a program without one, or anything
// started outside a test run, runs its TypeScript as usual.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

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

const PREFIX = "mythra-test-bundles-";

/** Removes what runs that were stopped halfway left; a run ends long before an hour is over. */
function sweep() {
  for (const name of readdirSync(tmpdir()).filter((n) => n.startsWith(PREFIX))) {
    const dir = join(tmpdir(), name);
    try {
      if (Date.now() - statSync(dir).mtimeMs > 3_600_000) rmSync(dir, { recursive: true });
    } catch {
      // Another run is removing it.
    }
  }
}

export default async function setup(project) {
  // While watching, a program may change after it was bundled.
  if (project.config.watch) return;
  sweep();
  const dir = mkdtempSync(join(tmpdir(), PREFIX));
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
