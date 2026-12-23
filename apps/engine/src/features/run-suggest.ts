// The Run commands a project's files point to (`runConfig.suggest`): how to start it, test it and
// build it, best first, for the user to add with one click. Only files are read.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { detectPackageManager, scriptCommand, suggestChecks } from "@mythra/exec";
import type { RunCommandDraft } from "@mythra/protocol";
import { detectRunCommands } from "./run-detect.ts";

export type RunSuggestion = RunCommandDraft & { reason: string };

const MAX_SUGGESTIONS = 6;
const MAX_FOLDERS = 40;
const SKIP = /^(\.|node_modules$|dist$|build$|target$|vendor$|venv$)/;

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

async function packageJson(dir: string): Promise<Record<string, Record<string, unknown>> | null> {
  try {
    // quirk: PLATFORM-014
    const text = (await readFile(path.join(dir, "package.json"), "utf8")).replace(/^\uFEFF/, "");
    return JSON.parse(text) as Record<string, Record<string, unknown>>;
  } catch {
    return null;
  }
}

/** The ways one folder starts, best first. */
async function starts(dir: string): Promise<RunSuggestion[]> {
  const { candidates } = await detectRunCommands(dir);
  return candidates.map((c) => ({
    name: c.name,
    run: c.run,
    beforeEachRun: c.beforeEachRun,
    reason: c.reason,
  }));
}

/** For a project with no app at its root: its folders, and those under `apps`. */
async function inFolders(root: string): Promise<RunSuggestion[]> {
  const folders = async (rel: string) => {
    const all = await readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
    return all
      .filter((e) => e.isDirectory() && !SKIP.test(e.name))
      .slice(0, MAX_FOLDERS)
      .map((e) => (rel ? `${rel}/${e.name}` : e.name));
  };
  const all = [...(await folders("")), ...(await folders("apps"))];
  const found = await Promise.all(
    all.map(async (cwd) => {
      const [best] = await starts(path.join(root, cwd));
      return best ? [{ ...best, name: `${best.name} (${cwd})`.slice(0, 60), cwd }] : [];
    }),
  );
  return found.flat().slice(0, MAX_SUGGESTIONS - 2);
}

async function tests(dir: string): Promise<RunSuggestion[]> {
  const found = (await suggestChecks(dir)).find((s) => /\b(test|pytest)\b/.test(s.draft.command));
  return found
    ? [{ name: "Tests", run: found.draft.command, beforeEachRun: null, reason: found.reason }]
    : [];
}

async function build(dir: string): Promise<RunSuggestion[]> {
  const script = (await packageJson(dir))?.scripts?.build;
  if (typeof script !== "string") return [];
  const run = scriptCommand(await detectPackageManager(dir), "build");
  const reason = `package.json has a "build" script: ${script.slice(0, 120)}`;
  return [{ name: "Build", run, beforeEachRun: null, reason }];
}

/** `npm install` and the like, when the project has packages and none are installed here. */
async function install(dir: string): Promise<string | null> {
  const pkg = await packageJson(dir);
  if (!pkg?.dependencies && !pkg?.devDependencies) return null;
  if (await exists(path.join(dir, "node_modules"))) return null;
  return `${await detectPackageManager(dir)} install`;
}

export async function suggestRunCommands(dir: string): Promise<RunSuggestion[]> {
  const atRoot = await starts(dir);
  const all = [
    ...(atRoot.length ? atRoot : await inFolders(dir)),
    ...(await tests(dir)),
    ...(await build(dir)),
  ];
  const names = new Set<string>();
  const kept = all.filter((s) => !names.has(s.name) && names.add(s.name)).slice(0, MAX_SUGGESTIONS);
  return Promise.all(
    kept.map(async (s) => {
      if (s.beforeEachRun || !/^(pnpm|npm|yarn|bun)\b/.test(s.run)) return s;
      return { ...s, beforeEachRun: await install(path.join(dir, s.cwd ?? "")) };
    }),
  );
}
