// The database an engine in a test starts on (`@mythra/core/testing`). Making one runs every
// migration, half of what starting an engine costs, and gives the same file each time. So each
// worker makes it once, and a test's engine opens a copy, as it would after a restart.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { builtScript } from "@mythra/provider-kit";
import { openStore } from "../store.ts";

/** For a test that opens an engine's database itself: its history needs these to be read. */
export { registerPacking } from "../pack.ts";

/** The store's worker for engines in a test: every one starts it, and the bundle starts faster. */
export const DB_WORKER: URL = pathToFileURL(builtScript(new URL("../worker.ts", import.meta.url)));

const FILE = "mythra.db";

// On `globalThis`, because the modules are fresh in every test file (vitest.setup.ts).
const KEY = Symbol.for("mythra.newStore");
const made = globalThis as { [KEY]?: Promise<Buffer> };

async function make(): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), "mythra-new-store-"));
  try {
    const store = await openStore({ dataDir: dir, dbFileName: FILE, workerUrl: DB_WORKER });
    await store.close();
    return readFileSync(join(dir, FILE));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Puts a new, empty database in `dataDir`, unless an engine already ran there. */
export async function newStore(dataDir: string): Promise<void> {
  made[KEY] ??= make();
  const file = await made[KEY];
  mkdirSync(dataDir, { recursive: true });
  try {
    writeFileSync(join(dataDir, FILE), file, { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
}
