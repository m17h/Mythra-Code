// The real Mythra Code and its beta on this Mac: what others.mjs is on Windows. The user may have the real
// one open, and what it writes meanwhile isn't the drill's doing.
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { exec } from "../../lib/steps.mjs";
import { filesIn } from "../others.mjs";

const APPS = ["Mythra Code", "Mythra Code Beta"].map((name) =>
  join("/Applications", `${name}.app`),
);
const OURS = ["code", "code-window", "code-beta", "code-beta-codex-server", "code-beta-cursor"];
const library = (...path) => join(homedir(), "Library", ...path);
/** 1.x's data, too much to look at every file: what's directly in its folders. */
const LEGACY = ["Application Support", "WebKit", "Preferences"].map((place) => library(place));

/** Whether one of them is open. */
async function open(step) {
  const { stdout } = await exec("/bin/ps", ["-axo", "comm="], step);
  return stdout.split("\n").some((program) => APPS.some((app) => program.startsWith(`${app}/`)));
}

/** Every file of theirs with its size and time, one line each, and whether their data can be compared. */
export async function others(step) {
  const lines = APPS.flatMap(filesIn);
  const data = OURS.map((name) => join(homedir(), ".mythra", name)).flatMap(filesIn);
  for (const place of LEGACY.filter(existsSync)) {
    for (const name of readdirSync(place).filter((n) =>
      /^com\.(kiwi\.harness|mythra\.code\.beta)/.test(n),
    )) {
      const { size, mtimeMs } = statSync(join(place, name));
      data.push(`${join(place, name)} ${size} ${mtimeMs}`);
    }
  }
  return { lines: new Set(lines), data: new Set(data), open: await open(step) };
}

/** What changed since `before`, and whether their data was looked at too. */
export async function changedOthers(before, step) {
  const after = await others(step);
  const changed = [...before.lines.symmetricDifference(after.lines)];
  const compared = !before.open && !after.open;
  if (compared) changed.push(...before.data.symmetricDifference(after.data));
  return { changed, compared };
}
