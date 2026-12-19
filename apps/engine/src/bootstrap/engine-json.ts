// `engine.json` (protocol.md §1): written atomically after the engine listens, removed on a clean
// exit. It holds the bootstrap secret, so it lives in the user-only state folder and is created
// with mode 0600 (which only matters off Windows; there the folder's protected DACL does the work).
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { EngineJson } from "@mythra/protocol";

export function writeEngineJson(path: string, data: EngineJson): void {
  const valid = EngineJson.parse(data);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(valid, null, 2)}\n`, { mode: 0o600 });
  try {
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** The parsed file, or null when it's missing or malformed. */
export function readEngineJson(path: string): EngineJson | null {
  try {
    const parsed = EngineJson.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Remove the file only if it still describes this engine instance. */
export function removeEngineJsonIfOurs(path: string, instanceId: string): void {
  if (readEngineJson(path)?.instanceId === instanceId) rmSync(path, { force: true });
}
