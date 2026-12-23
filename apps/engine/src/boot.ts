// The packaged engine's entry point: what makes the engine itself (main.ts) start sooner. Keep its
// imports small, as nothing runs before they're loaded.
//
// Node compiles the engine's 2 MB of code again at every start unless it may keep the result. That goes
// in the state folder, and never in an environment variable: agents and Git inherit those. A folder per
// version, because the bundle's file names change with it.
import { readdirSync, rmSync } from "node:fs";
import { enableCompileCache, flushCompileCache } from "node:module";
import { join } from "node:path";
import { enginePaths, resolveHome } from "./bootstrap/paths.ts";
import { secureEarly } from "./helper.ts";
import { ENGINE_VERSION } from "./version.ts";

const { home, codeCache } = enginePaths(resolveHome());
enableCompileCache(join(codeCache, ENGINE_VERSION));
// The helper takes about as long as loading the engine does, so they run side by side.
secureEarly(home);
await import("./main.ts");

/** By then a window has connected, so what that ran is kept too. An engine that's killed keeps it. */
setTimeout(() => {
  flushCompileCache();
  try {
    for (const old of readdirSync(codeCache)) {
      if (old !== ENGINE_VERSION) rmSync(join(codeCache, old), { recursive: true, force: true });
    }
  } catch {
    // Without the cache the engine only starts slower.
  }
}, 30_000).unref();
