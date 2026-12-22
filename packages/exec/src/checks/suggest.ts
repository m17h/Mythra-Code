// Suggest checks from a project's files (product.md §2.7). Suggesting only reads files: it never
// runs, installs or probes anything. Morgan approves a suggestion before it becomes a check.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CheckDraft } from "@mythra/protocol";

export interface CheckSuggestion {
  draft: CheckDraft;
  /** The file it came from, relative to the project. */
  source: string;
  reason: string;
}

export type PackageManager = "pnpm" | "yarn" | "bun" | "npm";

/** Script names worth checking, best first. `build` is left out: it's slow and rarely a verdict. */
const SCRIPT_NAMES = ["test", "check", "typecheck", "type-check", "tsc", "lint"] as const;
/** npm's own placeholder test script. */
const PLACEHOLDER = /no test specified/i;
const MAKE_TARGETS = ["test", "check", "lint"] as const;

async function readText(file: string): Promise<string | null> {
  try {
    // quirk: PLATFORM-014
    return (await readFile(file, "utf8")).replace(/^﻿/, "");
  } catch {
    return null;
  }
}

async function exists(dir: string, name: string): Promise<boolean> {
  return (await readText(path.join(dir, name))) !== null;
}

export async function detectPackageManager(dir: string): Promise<PackageManager> {
  const pkg = await readText(path.join(dir, "package.json"));
  const declared = pkg ? /"packageManager"\s*:\s*"(pnpm|yarn|bun|npm)@/.exec(pkg)?.[1] : undefined;
  if (declared) return declared as PackageManager;
  if (await exists(dir, "pnpm-lock.yaml")) return "pnpm";
  if (await exists(dir, "yarn.lock")) return "yarn";
  if ((await exists(dir, "bun.lock")) || (await exists(dir, "bun.lockb"))) return "bun";
  return "npm";
}

/** The command that runs a package.json script with this package manager. */
export function scriptCommand(pm: PackageManager, script: string): string {
  if (script === "test") return `${pm} test`;
  return pm === "npm" ? `npm run ${script}` : `${pm} run ${script}`;
}

async function fromPackageJson(dir: string): Promise<CheckSuggestion[]> {
  const text = await readText(path.join(dir, "package.json"));
  if (text === null) return [];
  let scripts: Record<string, unknown>;
  try {
    scripts = (JSON.parse(text) as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch {
    return [];
  }
  const pm = await detectPackageManager(dir);
  const out: CheckSuggestion[] = [];
  let sawTypecheck = false;
  for (const name of SCRIPT_NAMES) {
    const body = scripts[name];
    if (typeof body !== "string" || !body.trim() || PLACEHOLDER.test(body)) continue;
    const isTypecheck = name === "typecheck" || name === "type-check" || name === "tsc";
    if (isTypecheck && sawTypecheck) continue;
    sawTypecheck ||= isTypecheck;
    out.push({
      draft: {
        name,
        command: scriptCommand(pm, name),
        kind: "candidate",
        inputs: ["package.json"],
      },
      source: "package.json",
      reason: `package.json script "${name}": ${body}`,
    });
  }
  return out;
}

async function fromCargo(dir: string): Promise<CheckSuggestion[]> {
  const text = await readText(path.join(dir, "Cargo.toml"));
  if (text === null || !/^\s*\[(package|workspace)\]/m.test(text)) return [];
  const workspace = /^\s*\[workspace\]/m.test(text) ? " --workspace" : "";
  const draft = (name: string, command: string): CheckSuggestion => ({
    draft: { name, command, kind: "candidate", inputs: ["Cargo.toml"] },
    source: "Cargo.toml",
    reason: `Rust ${/^\s*\[workspace\]/m.test(text) ? "workspace" : "crate"} in Cargo.toml`,
  });
  return [
    draft("cargo test", `cargo test${workspace}`),
    draft("cargo check", `cargo check${workspace}`),
  ];
}

async function fromPyproject(dir: string): Promise<CheckSuggestion[]> {
  const text = await readText(path.join(dir, "pyproject.toml"));
  if (text === null) return [];
  const run = (await exists(dir, "uv.lock"))
    ? "uv run "
    : (await exists(dir, "poetry.lock"))
      ? "poetry run "
      : "";
  const out: CheckSuggestion[] = [];
  const add = (name: string, tool: string, why: string) =>
    out.push({
      draft: { name, command: `${run}${tool}`, kind: "candidate", inputs: ["pyproject.toml"] },
      source: "pyproject.toml",
      reason: why,
    });
  if (/^\s*\[tool\.pytest/m.test(text) || /["'\s]pytest\b/.test(text)) {
    add("pytest", "pytest", "pyproject.toml configures or depends on pytest");
  }
  if (/^\s*\[tool\.ruff/m.test(text)) add("ruff", "ruff check .", "pyproject.toml configures ruff");
  if (/^\s*\[tool\.mypy/m.test(text)) add("mypy", "mypy .", "pyproject.toml configures mypy");
  return out;
}

/** Targets declared in a Makefile or justfile (`name:` at the start of a line). */
function declaredTargets(text: string): Set<string> {
  const names = new Set<string>();
  for (const m of text.matchAll(/^([A-Za-z][\w-]*)(?:\s+[\w\s-]*)?\s*:(?!=)/gm)) {
    names.add(m[1] as string);
  }
  return names;
}

async function fromMake(dir: string): Promise<CheckSuggestion[]> {
  const out: CheckSuggestion[] = [];
  for (const [file, tool] of [
    ["Makefile", "make"],
    ["justfile", "just"],
  ] as const) {
    const text = await readText(path.join(dir, file));
    if (text === null) continue;
    const targets = declaredTargets(text);
    for (const t of MAKE_TARGETS) {
      if (!targets.has(t)) continue;
      out.push({
        draft: { name: `${tool} ${t}`, command: `${tool} ${t}`, kind: "candidate", inputs: [file] },
        source: file,
        reason: `${file} has a "${t}" target`,
      });
    }
  }
  return out;
}

/** Checks a project probably wants, from its manifest files. Reads files only. */
export async function suggestChecks(projectDir: string): Promise<CheckSuggestion[]> {
  const groups = await Promise.all([
    fromPackageJson(projectDir),
    fromCargo(projectDir),
    fromPyproject(projectDir),
    fromMake(projectDir),
  ]);
  const seen = new Set<string>();
  return groups.flat().filter((s) => {
    if (seen.has(s.draft.command)) return false;
    seen.add(s.draft.command);
    return true;
  });
}

/** The file that says what a tool's command does: what a suggestion for that tool pins too. */
const DEFINED_IN: Record<string, string> = {
  pnpm: "package.json",
  npm: "package.json",
  yarn: "package.json",
  bun: "package.json",
  cargo: "Cargo.toml",
  pytest: "pyproject.toml",
  ruff: "pyproject.toml",
  mypy: "pyproject.toml",
  make: "Makefile",
  just: "justfile",
};

/** The files that pin a command the user gave, as its suggestion would; only those that exist. */
export async function inputsFor(projectDir: string, command: string): Promise<string[]> {
  const files = new Set<string>();
  for (const word of command.split(/[\s;|&()]+/)) {
    const file = Object.hasOwn(DEFINED_IN, word) ? DEFINED_IN[word] : undefined;
    if (file && (await exists(projectDir, file))) files.add(file);
  }
  return [...files];
}
