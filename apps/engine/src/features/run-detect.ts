// "Find run command", the deterministic half (PLAN.md M3.9, I-S3): read the project's manifest
// files and list Run commands it probably wants, best first. It only reads files: nothing is run,
// installed or probed. The same reads become the facts a model pass sees.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { detectPackageManager, scriptCommand } from "@mythra/exec";

type Confidence = "low" | "medium" | "high";

export interface RunCandidate {
  /** What the Run menu would call it. */
  name: string;
  run: string;
  beforeEachRun: string | null;
  cwd?: string;
  reason: string;
  confidence: Confidence;
}

export interface Detected {
  candidates: RunCandidate[];
  /** Manifest excerpts, relative paths only, for a model pass. Bounded. */
  facts: string;
}

const RANK: Record<Confidence, number> = { high: 0, medium: 1, low: 2 };
/** package.json scripts that start an app, best first. */
const SCRIPTS = ["dev", "start", "serve", "develop", "watch", "preview"] as const;
const SCRIPT_NAMES: Record<(typeof SCRIPTS)[number], string> = {
  dev: "Dev server",
  start: "App",
  serve: "Server",
  develop: "Dev server",
  watch: "Watch",
  preview: "Preview",
};
const MAKE_TARGETS = ["run", "dev", "serve", "start"] as const;
const COMPOSE = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"];
const MAX_FACT = 2000;

async function readText(dir: string, rel: string): Promise<string | null> {
  try {
    // quirk: PLATFORM-014
    return (await readFile(path.join(dir, rel), "utf8")).replace(/^﻿/, "");
  } catch {
    return null;
  }
}

function clip(text: string, max = MAX_FACT): string {
  return text.length > max ? `${text.slice(0, max)}\n[...]` : text;
}

async function fromPackageJson(dir: string, facts: string[]): Promise<RunCandidate[]> {
  const text = await readText(dir, "package.json");
  if (text === null) return [];
  let scripts: Record<string, unknown>;
  try {
    scripts = (JSON.parse(text) as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch {
    return [];
  }
  facts.push(`package.json scripts:\n${clip(JSON.stringify(scripts, null, 2))}`);
  const pm = await detectPackageManager(dir);
  const found = SCRIPTS.filter((s) => typeof scripts[s] === "string");
  return found.map((s, i) => ({
    name: SCRIPT_NAMES[s],
    run: scriptCommand(pm, s),
    beforeEachRun: null,
    reason: `package.json has a "${s}" script: ${String(scripts[s]).slice(0, 120)}`,
    confidence: i === 0 && (s === "dev" || s === "start") ? "high" : "medium",
  }));
}

async function fromCargo(dir: string, facts: string[]): Promise<RunCandidate[]> {
  const text = await readText(dir, "Cargo.toml");
  if (text === null) return [];
  facts.push(`Cargo.toml:\n${clip(text, 1200)}`);
  const hasMain = (await readText(dir, path.join("src", "main.rs"))) !== null;
  const bin = /^\s*\[\[bin\]\]/m.test(text);
  if (!hasMain && !bin) return [];
  return [
    {
      name: "App",
      run: "cargo run",
      beforeEachRun: null,
      reason: hasMain ? "Cargo.toml with src/main.rs" : "Cargo.toml declares a binary",
      confidence: hasMain ? "high" : "medium",
    },
  ];
}

async function fromMake(dir: string, facts: string[]): Promise<RunCandidate[]> {
  for (const file of ["Makefile", "makefile", "GNUmakefile"]) {
    const text = await readText(dir, file);
    if (text === null) continue;
    const targets = [...text.matchAll(/^([A-Za-z][\w.-]*)\s*:(?!=)/gm)].map((m) => m[1] as string);
    facts.push(`${file} targets: ${targets.slice(0, 40).join(", ")}`);
    const t = MAKE_TARGETS.find((x) => targets.includes(x));
    if (!t) return [];
    return [
      {
        name: "App",
        run: `make ${t}`,
        beforeEachRun: null,
        reason: `${file} has a "${t}" target`,
        confidence: "medium",
      },
    ];
  }
  return [];
}

async function fromCompose(dir: string, facts: string[]): Promise<RunCandidate[]> {
  for (const file of COMPOSE) {
    const text = await readText(dir, file);
    if (text === null) continue;
    facts.push(`${file}:\n${clip(text, 1200)}`);
    return [
      {
        name: "Services",
        run: "docker compose up",
        beforeEachRun: null,
        reason: `${file} describes the app's services`,
        confidence: "medium",
      },
    ];
  }
  return [];
}

async function fromPython(dir: string, facts: string[]): Promise<RunCandidate[]> {
  const out: RunCandidate[] = [];
  const uv = (await readText(dir, "uv.lock")) !== null;
  const py = uv ? "uv run python" : "python";
  if ((await readText(dir, "manage.py")) !== null) {
    facts.push("manage.py (Django)");
    out.push({
      name: "Dev server",
      run: `${py} manage.py runserver`,
      beforeEachRun: null,
      reason: "a Django project (manage.py)",
      confidence: "high",
    });
  }
  const pyproject = await readText(dir, "pyproject.toml");
  if (pyproject !== null) {
    facts.push(`pyproject.toml:\n${clip(pyproject, 1200)}`);
    const scripts = /^\[project\.scripts\]\s*\n([\s\S]*?)(?:^\[|$(?![\s\S]))/m.exec(pyproject)?.[1];
    const name = scripts ? /^\s*([\w.-]+)\s*=/m.exec(scripts)?.[1] : undefined;
    if (name) {
      out.push({
        name: "App",
        run: uv ? `uv run ${name}` : name,
        beforeEachRun: null,
        reason: `pyproject.toml declares the "${name}" script`,
        confidence: "medium",
      });
    }
  }
  for (const file of ["main.py", "app.py"]) {
    if ((await readText(dir, file)) === null) continue;
    out.push({
      name: "App",
      run: `${py} ${file}`,
      beforeEachRun: null,
      reason: `${file} at the root`,
      confidence: "low",
    });
    break;
  }
  return out;
}

async function fromOthers(dir: string, facts: string[]): Promise<RunCandidate[]> {
  const out: RunCandidate[] = [];
  if ((await readText(dir, "go.mod")) !== null && (await readText(dir, "main.go")) !== null) {
    out.push({
      name: "App",
      run: "go run .",
      beforeEachRun: null,
      reason: "go.mod with main.go",
      confidence: "high",
    });
  }
  const deno = (await readText(dir, "deno.json")) ?? (await readText(dir, "deno.jsonc"));
  if (deno !== null) {
    facts.push(`deno.json:\n${clip(deno, 800)}`);
    const task = ["dev", "start"].find((t) => new RegExp(`"${t}"\\s*:`).test(deno));
    if (task) {
      out.push({
        name: "Dev server",
        run: `deno task ${task}`,
        beforeEachRun: null,
        reason: `deno.json has a "${task}" task`,
        confidence: "medium",
      });
    }
  }
  const procfile = await readText(dir, "Procfile");
  const web = procfile ? /^web:\s*(.+)$/m.exec(procfile)?.[1]?.trim() : undefined;
  if (web)
    out.push({
      name: "Server",
      run: web,
      beforeEachRun: null,
      reason: "the Procfile's web process",
      confidence: "medium",
    });
  return out;
}

async function listing(dir: string): Promise<string> {
  try {
    const names = (await readdir(dir, { withFileTypes: true }))
      .filter((e) => !e.name.startsWith(".git") && e.name !== "node_modules")
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort()
      .slice(0, 80);
    return `Top-level files: ${names.join(", ")}`;
  } catch {
    return "";
  }
}

/** Run command candidates for a project folder, best first. Reads files only. */
export async function detectRunCommands(dir: string): Promise<Detected> {
  const facts: string[] = [await listing(dir)];
  const groups = [
    await fromPackageJson(dir, facts),
    await fromCargo(dir, facts),
    await fromPython(dir, facts),
    await fromOthers(dir, facts),
    await fromMake(dir, facts),
    await fromCompose(dir, facts),
  ];
  const readme = (await readText(dir, "README.md")) ?? (await readText(dir, "readme.md"));
  if (readme) facts.push(`README.md (start):\n${clip(readme, 1500)}`);
  const seen = new Set<string>();
  const candidates = groups
    .flat()
    .filter((c) => !seen.has(c.run) && seen.add(c.run))
    .map((c, i) => ({ c, i }))
    .sort((x, y) => RANK[x.c.confidence] - RANK[y.c.confidence] || x.i - y.i)
    .map((x) => x.c);
  return { candidates, facts: facts.filter(Boolean).join("\n\n").slice(0, 12_000) };
}
