// mythra-engine entry point. The shell starts it detached through `mythra-spawn --detach`
// (0001 §2.4), with stdio on NUL, so everything worth knowing goes to the log file.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  createFileLog,
  createShutdown,
  EXIT_LOCKED,
  EXIT_START_FAILED,
  enginePaths,
  resolveHome,
  type SecureDir,
  secureDirWith,
  startEngine,
} from "./bootstrap/index.ts";
import { wiredPackages } from "./index.ts";
import { BUNDLED, DEV_BUILD, ENGINE_VERSION } from "./version.ts";

const paths = enginePaths(resolveHome());
const log = createFileLog(paths.logDir);
const shutdown = createShutdown({ log });
shutdown.installSignalHandlers();
process.on("uncaughtException", (e) => {
  log(`uncaught: ${e.stack ?? e.message}`);
  void shutdown.shutdown("uncaught exception", 1);
});

const exe = process.platform === "win32" ? "mythra-spawn.exe" : "mythra-spawn";
const helper = process.env.MYTHRA_SPAWN || join(dirname(process.execPath), exe);
// The packaged engine always has its helper next to node; refusing to start is safer than writing
// the bootstrap secret into a folder other accounts can read. Run from source, warn and go on.
const secureDir: SecureDir =
  BUNDLED || existsSync(helper)
    ? secureDirWith(helper)
    : async (dir) => {
        mkdirSync(dir, { recursive: true });
        log(`warning: ${exe} not found, state folder left with inherited permissions`);
      };

// QA hook for the tray Quit prompt until real work exists (apps/desktop/README.md).
const qaWork = Number(process.env.MYTHRA_QA_ACTIVE_WORK) || 0;

try {
  const result = await startEngine({
    paths,
    version: ENGINE_VERSION,
    dev: DEV_BUILD,
    secureDir,
    shutdown,
    log,
    activeWork: () => qaWork,
  });
  if (result.kind === "locked") {
    log(`another engine owns the lock (pid ${result.ownerPid ?? "unknown"}); exiting`);
    process.exit(EXIT_LOCKED);
  }
  log(`${wiredPackages().length} packages wired`);
} catch (e) {
  log(`start failed: ${(e as Error).stack ?? e}`);
  await shutdown.shutdown("start failed", EXIT_START_FAILED);
}
