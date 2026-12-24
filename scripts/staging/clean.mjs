// `pnpm staging:clean`: uninstalls the staging app and deletes its data, the throwaway key, every
// staging build and the logs. Nothing of the staging kit is left on this machine.
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMain } from "../lib/proc.mjs";
import { createSteps, runMain } from "../lib/steps.mjs";
import { workDir } from "./kit.mjs";

const MIN = 60_000;

const MAC = process.platform === "darwin";
const { removeEverything } = await import(MAC ? "./mac/app.mjs" : "./app.mjs");
const { closeLegacy } = await import(MAC ? "./mac/legacy.mjs" : "./legacy-app.mjs");

async function main() {
  // Not in the kit's folder, which goes too.
  const logDir = join(tmpdir(), "mythra-staging-clean");
  const steps = createSteps({ logDir });
  await steps.task("remove the staging app", 3 * MIN, async (step) => {
    closeLegacy();
    await removeEverything(step);
  });
  await steps.task(`delete ${workDir}`, 3 * MIN, async () => {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });
  rmSync(logDir, { recursive: true, force: true });
}

if (isMain(import.meta.url)) await runMain(main);
