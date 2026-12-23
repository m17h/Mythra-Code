// mythra-engine entry point. The shell starts it detached through `mythra-spawn --detach`
// (0001 §2.4), with stdio on NUL, so everything worth knowing goes to the log file.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { GITHUB_ACCOUNT, keyringBackend, PROVIDER_KEY_ACCOUNTS } from "@mythra/voice";
import {
  createFileLog,
  createShutdown,
  EXIT_LOCKED,
  EXIT_START_FAILED,
  enginePaths,
  resolveHome,
  type SecureDir,
  secureDirWith,
} from "./bootstrap/index.ts";
import { hadV1 } from "./bootstrap/v1.ts";
import { startComposedEngine } from "./compose.ts";
import { createFeaturePorts } from "./features/index.ts";
import { APP_ID, BUNDLED, DEV_BUILD, ENGINE_VERSION, githubApp } from "./version.ts";

const paths = enginePaths(resolveHome());
const log = createFileLog(paths.logDir);
// Closing provider sessions lets Claude save its transcript (CLAUDE-015, up to 5 s); the budget
// still bounds the whole stop.
const shutdown = createShutdown({ log, budgetMs: 12_000 });
shutdown.installSignalHandlers();
process.on("uncaughtException", (e) => {
  log(`uncaught: ${e.stack ?? e.message}`);
  void shutdown.shutdown("uncaught exception", 1);
});
process.on("unhandledRejection", (e) => {
  log(`unhandled rejection: ${(e as Error)?.stack ?? e}`);
});

// The voice key lives in the OS keychain under the build's own identity. The OpenRouter provider
// runs on the same entry (decisions/0010). The API keys Claude and Codex can bill have an entry
// each under the same identity (decisions/0011). The release shares 1.x's identity but none of its
// entry names, so neither ever reads the other's keys.
const keyStore = keyringBackend({ service: APP_ID });
const providerKeys = {
  claude: keyringBackend({ service: APP_ID, account: PROVIDER_KEY_ACCOUNTS.claude }),
  codex: keyringBackend({ service: APP_ID, account: PROVIDER_KEY_ACCOUNTS.codex }),
};

// Mythra's sign-in to GitHub, in an entry of its own (decisions/0017).
const github = {
  backend: keyringBackend({ service: APP_ID, account: GITHUB_ACCOUNT }),
  app: githubApp(),
};
// Agents and Git inherit the engine's environment.
delete process.env.MYTHRA_GITHUB_CLIENT_ID;
delete process.env.MYTHRA_GITHUB_CLIENT_SECRET;

const exe = process.platform === "win32" ? "mythra-spawn.exe" : "mythra-spawn";
const helper = process.env.MYTHRA_SPAWN || join(dirname(process.execPath), exe);
const haveHelper = BUNDLED || existsSync(helper);
// The packaged engine always has its helper next to node; refusing to start is safer than writing
// the bootstrap secret into a folder other accounts can read. Run from source, warn and go on.
const secureDir: SecureDir = haveHelper
  ? secureDirWith(helper)
  : async (dir) => {
      mkdirSync(dir, { recursive: true });
      log(`warning: ${exe} not found, state folder left with inherited permissions`);
    };
if (!haveHelper) log(`warning: ${exe} not found, child processes run without a Job Object`);

try {
  const result = await startComposedEngine({
    paths,
    version: ENGINE_VERSION,
    dev: DEV_BUILD,
    secureDir,
    shutdown,
    log,
    spawnHelper: haveHelper ? helper : null,
    keyStore,
    providerKeys,
    usedBefore: hadV1(),
    features: (ctx) =>
      createFeaturePorts({
        dataDir: paths.home,
        reviewsDir: paths.reviews,
        spawner: ctx.spawner,
        voice: { backend: keyStore, keyChanged: ctx.keyChanged },
        providerKeys: { backends: providerKeys, changed: ctx.providerKeyChanged },
        accounts: { changed: ctx.accountChanged },
        github,
        programUpdates: { changed: ctx.programChanged },
        pricing: ctx.pricing,
        // The provider logs, read-only (decisions/0012), extra accounts' included (M3.38); the
        // bundle ships the scan worker apart.
        usageHistory: {
          accountsRoot: paths.accounts,
          ...(BUNDLED ? { workerUrl: new URL("./usage-worker.mjs", import.meta.url) } : {}),
        },
      }),
    // The bundle ships the store's worker as its own entry point (0001 §2.3).
    ...(BUNDLED ? { storeWorkerUrl: new URL("./db-worker.mjs", import.meta.url) } : {}),
  });
  if (result.kind === "locked") {
    log(`another engine owns the lock (pid ${result.ownerPid ?? "unknown"}); exiting`);
    process.exit(EXIT_LOCKED);
  }
} catch (e) {
  log(`start failed: ${(e as Error).stack ?? e}`);
  await shutdown.shutdown("start failed", EXIT_START_FAILED);
}
