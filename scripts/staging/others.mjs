// The real Mythra Code and its beta on this PC. The drill notes everything about them first and
// compares at the end: nothing it does may touch them.
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { exec } from "../lib/steps.mjs";

const local = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
const roaming = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
const APPS = [
  { name: "Mythra Code", publisher: "kiwi" },
  { name: "Mythra Code Beta", publisher: "mythra" },
];
const DATA = ["code", "code-beta", "code-beta-codex-server", "code-beta-cursor"];
/** 1.x's data, too much to look at every file: what's directly in its two folders. */
const LEGACY = [join(roaming, "com.kiwi.harness"), join(local, "com.kiwi.harness")];

/** Every file of theirs with its size and time, and their registry keys: one line each. */
export async function others(step) {
  const lines = [];
  const add = (path) => {
    const { size, mtimeMs } = statSync(path);
    lines.push(`${path} ${size} ${mtimeMs}`);
  };
  const folders = [
    ...APPS.map(({ name }) => join(local, name)),
    ...DATA.map((name) => join(homedir(), ".mythra", name)),
  ];
  for (const folder of folders.filter(existsSync)) {
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) add(join(entry.parentPath, entry.name));
    }
  }
  for (const folder of LEGACY.filter(existsSync)) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isFile()) add(join(folder, entry.name));
      else lines.push(join(folder, entry.name));
    }
  }
  for (const { name, publisher } of APPS) {
    const shortcuts = [
      join(roaming, "Microsoft", "Windows", "Start Menu", "Programs", `${name}.lnk`),
      join(homedir(), "Desktop", `${name}.lnk`),
    ];
    shortcuts.filter(existsSync).forEach(add);
    const keys = [
      `HKCU\\Software\\${publisher}\\${name}`,
      `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${name}`,
    ];
    for (const key of keys) {
      const { stdout } = await exec("reg.exe", ["query", key, "/s"], step);
      for (const line of stdout.split(/\r?\n/))
        if (line.trim()) lines.push(`${key} ${line.trim()}`);
    }
  }
  return new Set(lines);
}

/** What changed since `before`, or nothing. */
export async function changedOthers(before, step) {
  const after = await others(step);
  return [...before.symmetricDifference(after)];
}
