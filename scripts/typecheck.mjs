// Type-check every TypeScript project in the repo (root tooling config, apps/*, packages/*, services/*).
// Each project runs `tsc -p` with its own options; projects run in parallel.
import { existsSync, readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, relative } from "node:path";
import { binPath, isMain, mapLimit, repoRoot, runNode } from "./lib/proc.mjs";

const TIMEOUT_MS = 60_000;

export function findProjects(root = repoRoot) {
  const projects = [];
  if (existsSync(join(root, "tsconfig.json"))) projects.push(root);
  for (const group of ["apps", "packages", "services"]) {
    const groupDir = join(root, group);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      const dir = join(groupDir, entry.name);
      if (entry.isDirectory() && existsSync(join(dir, "tsconfig.json"))) projects.push(dir);
    }
  }
  return projects;
}

async function main() {
  const tsc = binPath("typescript", "tsc");
  const projects = findProjects();
  const results = await mapLimit(projects, Math.max(2, availableParallelism() - 1), (dir) =>
    runNode([tsc, "-p", dir, "--pretty"], { timeoutMs: TIMEOUT_MS }),
  );
  let failed = 0;
  results.forEach((r, i) => {
    const name = relative(repoRoot, projects[i]) || "(root)";
    if (r.code === 0 && !r.timedOut) return;
    failed++;
    console.error(`\n✖ ${name}${r.timedOut ? ` timed out after ${TIMEOUT_MS / 1000}s` : ""}`);
    process.stderr.write(r.output);
  });
  console.log(`typecheck: ${projects.length - failed}/${projects.length} projects clean`);
  process.exitCode = failed ? 1 : 0;
}

if (isMain(import.meta.url)) {
  await main();
}
