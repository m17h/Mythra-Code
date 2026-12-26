// `pnpm check`: everything an agent runs before handing back. Steps run in parallel, each with a
// hard timeout; the whole run must stay well under 90 s on the PC (PLAN.md section 6).
import { binPath, isMain, runNode } from "./lib/proc.mjs";

const STEP_TIMEOUT_MS = 90_000;
const SLOW_WARNING_MS = 45_000;

const steps = () => [
  { name: "lint+format (biome)", args: [binPath("@biomejs/biome", "biome"), "check", "."] },
  { name: "typecheck (tsc)", args: ["scripts/typecheck.mjs"] },
  {
    name: "boundaries (dependency-cruiser)",
    args: [
      binPath("dependency-cruiser", "depcruise"),
      "apps",
      "packages",
      "services",
      "scripts",
      "--config",
      ".dependency-cruiser.cjs",
    ],
  },
  { name: "file sizes", args: ["scripts/check-size.mjs"] },
  { name: "quirk citations", args: ["scripts/check-quirks.mjs"] },
  { name: "tests (vitest)", args: [binPath("vitest"), "run"] },
];

async function main() {
  const started = performance.now();
  const list = steps();
  const results = await Promise.all(
    list.map((s) => runNode(s.args, { timeoutMs: STEP_TIMEOUT_MS })),
  );

  let failed = 0;
  results.forEach((r, i) => {
    const ok = r.code === 0 && !r.timedOut;
    if (!ok) failed++;
    const output = r.output.trim();
    // Show full output for failures; for passes, only warnings worth reading.
    if (!ok || /\bwarn/i.test(output)) {
      console.log(`\n── ${list[i].name} ${"─".repeat(Math.max(0, 60 - list[i].name.length))}`);
      console.log(output);
      if (r.timedOut) console.log(`✖ stopped after the ${STEP_TIMEOUT_MS / 1000}s step limit`);
    }
  });

  console.log("");
  results.forEach((r, i) => {
    const ok = r.code === 0 && !r.timedOut;
    const mark = ok ? "✔" : "✖";
    console.log(`${mark} ${list[i].name.padEnd(34)} ${(r.ms / 1000).toFixed(1).padStart(5)}s`);
  });
  const total = performance.now() - started;
  console.log(
    `\n${failed ? `✖ ${failed} step(s) failed` : "✔ pnpm check passed"} in ${(total / 1000).toFixed(1)}s`,
  );
  if (total > SLOW_WARNING_MS) {
    console.log(
      `warn: pnpm check took over ${SLOW_WARNING_MS / 1000}s; the budget is 90s. Cut something.`,
    );
  }
  process.exitCode = failed ? 1 : 0;
}

if (isMain(import.meta.url)) await main();
