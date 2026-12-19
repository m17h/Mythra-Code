import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Node-only side of the local Vite ticket exchange. Never define this file's
// contents in the browser environment or embed them in the built application.
export async function readDevEngine(): Promise<unknown> {
  const home = process.env.MYTHRA_HOME?.trim() || join(homedir(), ".mythra", "code-dev");
  return JSON.parse(await readFile(join(home, "engine.json"), "utf8"));
}
