// Input hashes pin an approved check (protocol.md §5.3, lifecycle.md §9.2). They cover the command
// and cwd, plus the parts of each input file the command depends on: for package.json, only the
// scripts the command reaches, so a dependency bump doesn't force a re-approval but an edited
// "test" script does.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CheckDefinition } from "@mythra/protocol";

export type CheckInputs = Pick<CheckDefinition, "command"> &
  Partial<Pick<CheckDefinition, "cwd" | "inputs">>;

/** The key under which the command itself is hashed. */
export const COMMAND_KEY = "$command";
const MISSING = "missing";
const RUNNER = /^(?:pnpm|npm|yarn|bun)(?=\s|$)(?:\s+(?:--?[\w-]+(?:=\S+)?\s+)*)?/;

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Script names a command or script body runs: `npm test`, `pnpm run lint`, `yarn check`, ... */
export function referencedScripts(line: string): string[] {
  const names: string[] = [];
  for (const part of line.split(/&&|\|\||;|\|/)) {
    const m = RUNNER.exec(part.trim());
    if (!m) continue;
    const rest = part.trim().slice(m[0].length).trim().split(/\s+/);
    let [first, second] = rest;
    if (first === "run" || first === "run-script") first = second;
    else if (first === "t") first = "test";
    if (first && /^[\w:.-]+$/.test(first) && !first.startsWith("-")) names.push(first);
  }
  return names;
}

/** The scripts a command reaches, with npm's pre/post hooks, followed through nested runs. */
export function reachableScripts(
  command: string,
  scripts: Record<string, unknown>,
): Record<string, string> {
  const out: Record<string, string> = {};
  const queue = referencedScripts(command);
  for (let i = 0; i < queue.length && i < 64; i++) {
    const name = queue[i] as string;
    for (const n of [`pre${name}`, name, `post${name}`]) {
      const body = scripts[n];
      if (typeof body !== "string" || n in out) continue;
      out[n] = body;
      if (n === name) queue.push(...referencedScripts(body));
    }
  }
  return out;
}

async function hashInput(projectDir: string, rel: string, command: string): Promise<string> {
  let text: string;
  try {
    // quirk: PLATFORM-014
    text = (await readFile(path.resolve(projectDir, rel), "utf8")).replace(/^﻿/, "");
  } catch {
    return MISSING;
  }
  if (path.basename(rel) === "package.json" && referencedScripts(command).length > 0) {
    try {
      const pkg = JSON.parse(text) as { scripts?: Record<string, unknown> };
      const used = reachableScripts(command, pkg.scripts ?? {});
      const sorted = Object.fromEntries(
        Object.entries(used).sort(([a], [b]) => a.localeCompare(b)),
      );
      return sha256(`package.json#scripts\n${JSON.stringify(sorted)}`);
    } catch {
      // Not JSON: fall through to the whole file.
    }
  }
  return sha256(text.replace(/\r\n/g, "\n"));
}

/** The hashes to store when a check is approved. */
export async function computeInputHashes(
  projectDir: string,
  def: CheckInputs,
): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {
    [COMMAND_KEY]: sha256(JSON.stringify([def.command.trim(), def.cwd ?? ""])),
  };
  const inputs = [...new Set(def.inputs ?? [])].sort();
  const values = await Promise.all(inputs.map((rel) => hashInput(projectDir, rel, def.command)));
  inputs.forEach((rel, i) => {
    hashes[rel] = values[i] as string;
  });
  return hashes;
}

export interface InputCheck {
  ok: boolean;
  /** Keys whose hash differs (`$command` or input paths), including added or removed ones. */
  changed: string[];
}

/** Compare an approved definition with the project as it is now (K3/K4). */
export async function verifyInputHashes(
  projectDir: string,
  def: CheckInputs & Pick<CheckDefinition, "inputHashes">,
): Promise<InputCheck> {
  const now = await computeInputHashes(projectDir, def);
  const keys = new Set([...Object.keys(now), ...Object.keys(def.inputHashes)]);
  const changed = [...keys].filter((k) => now[k] !== def.inputHashes[k]).sort();
  return { ok: changed.length === 0, changed };
}
