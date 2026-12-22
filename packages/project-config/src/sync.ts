// Keeping AGENTS.md and CLAUDE.md consistent in one folder.
//
// The approach: AGENTS.md is the one copy of the text, and CLAUDE.md imports it with `@AGENTS.md`.
// - Codex reads AGENTS.md itself and never reads CLAUDE.md.
// - Claude Code never reads AGENTS.md, but expands `@path` imports in CLAUDE.md.
// quirk: CODEX-049, CLAUDE-069
// So both providers see the same text, with nothing to copy and nothing to drift. A mirrored copy
// drifts the first time someone edits one file by hand, and a symlink needs Developer Mode on Windows
// and checks out as a plain text file when Git's `core.symlinks` is off. Claude-only additions can
// stay in CLAUDE.md below the import line.
//
// Nothing is overwritten silently: two files with different text are `diverged`, and linking them
// needs an explicit resolution plus the revisions the user saw.

import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { InstructionsSyncState, InstructionsSyncStatus } from "@mythra/protocol";
import { samePath } from "./paths.ts";
import { readTextFile, type TextFile, type WriteResult, writeTextFile } from "./textfile.ts";

/** `@path` imports Claude Code would expand, resolved to absolute paths. Code spans and fences don't count. */
export function claudeImports(file: string, text: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const plain = line.replace(/`[^`]*`/g, " ");
    for (const m of plain.matchAll(/(?:^|\s)@((?:~[\\/]|\.{1,2}[\\/]|[\w-])[^\s]*)/g)) {
      const spec = m[1] ?? "";
      out.push(
        spec.startsWith("~") ? join(homedir(), spec.slice(2)) : resolve(dirname(file), spec),
      );
    }
  }
  return out;
}

export function importsFile(claude: TextFile, target: string): boolean {
  return claude.exists && claudeImports(claude.path, claude.text).some((p) => samePath(p, target));
}

/** The import line for a CLAUDE.md at `claudePath` pointing at `agentsPath`. */
export function importLine(claudePath: string, agentsPath: string): string {
  const rel = relative(dirname(claudePath), agentsPath).split(sep).join("/");
  return `@${rel}`;
}

async function sameFile(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map((p) => realpath(p).catch(() => null)));
  return !!x && !!y && samePath(x, y);
}

function sameText(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/[ \t]+$/gm, "").trim();
  return norm(a) === norm(b);
}

export interface SyncFiles {
  status: InstructionsSyncStatus;
  agents: TextFile;
  claude: TextFile;
}

/** Reads both files in `dir`. CLAUDE.md wins over `.claude/CLAUDE.md` when both exist. */
export async function readSyncFiles(dir: string): Promise<SyncFiles> {
  const agents = await readTextFile(join(dir, "AGENTS.md"));
  let claude = await readTextFile(join(dir, "CLAUDE.md"));
  if (!claude.exists) {
    const inDir = await readTextFile(join(dir, ".claude", "CLAUDE.md"));
    if (inDir.exists) claude = inDir;
  }
  let state: InstructionsSyncState;
  if (!agents.exists) state = claude.exists ? "claudeOnly" : "none";
  else if (!claude.exists) state = "agentsOnly";
  else if (importsFile(claude, agents.path)) state = "linked";
  // One is a link to the other: writing the import would go through it and replace the rules.
  else if (await sameFile(agents.path, claude.path)) state = "linked";
  else if (agents.editable && claude.editable && sameText(agents.text, claude.text))
    state = "mirrored";
  else state = "diverged";
  const status: InstructionsSyncStatus = {
    dir,
    state,
    agents: { path: agents.path, revision: agents.revision },
    claude: { path: claude.path, revision: claude.revision },
  };
  return { status, agents, claude };
}

/**
 * For `diverged` files: `useAgents` drops CLAUDE.md's text; `useClaude` moves CLAUDE.md's text into
 * AGENTS.md; `keepBoth` keeps CLAUDE.md's text below the import, so Claude sees both and nothing is lost.
 */
export type LinkResolution = "useAgents" | "useClaude" | "keepBoth";

export type LinkResult =
  | { status: "linked"; written: string[]; sync: InstructionsSyncStatus }
  | { status: "unchanged"; sync: InstructionsSyncStatus }
  | { status: "needsResolution"; sync: InstructionsSyncStatus }
  | { status: "conflict"; sync: InstructionsSyncStatus }
  | { status: "refused"; reason: string; sync: InstructionsSyncStatus }
  /** AGENTS.md was written but CLAUDE.md changed underneath; nothing was lost, re-read and retry. */
  | { status: "partial"; written: string[]; failure: WriteResult; sync: InstructionsSyncStatus };

export interface LinkOptions {
  /** The revisions the user saw (`InstructionsSyncStatus`); a change since then is a conflict. */
  expected: { agents: string | null; claude: string | null };
  resolution?: LinkResolution;
}

/** Makes AGENTS.md the canonical text and CLAUDE.md an import of it. */
export async function linkInstructions(dir: string, opts: LinkOptions): Promise<LinkResult> {
  const { status, agents, claude } = await readSyncFiles(dir);
  if (agents.revision !== opts.expected.agents || claude.revision !== opts.expected.claude) {
    return { status: "conflict", sync: status };
  }
  if (status.state === "linked") return { status: "unchanged", sync: status };
  if (status.state === "none")
    return { status: "refused", reason: "no instruction files", sync: status };
  if ((agents.exists && !agents.editable) || (claude.exists && !claude.editable)) {
    return { status: "refused", reason: "a file isn't editable text", sync: status };
  }
  const resolution = status.state === "diverged" ? opts.resolution : undefined;
  if (status.state === "diverged" && !resolution)
    return { status: "needsResolution", sync: status };

  const stub = `${importLine(claude.path, agents.path)}\n`;
  let agentsText: string | null = null;
  let claudeText = stub;
  if (status.state === "claudeOnly" || resolution === "useClaude") agentsText = claude.text;
  if (resolution === "keepBoth") claudeText = `${stub}\n${claude.text}`;

  const written: string[] = [];
  const style = { eol: agents.exists ? agents.eol : claude.eol, bom: false };
  if (agentsText !== null) {
    const r = await writeTextFile(agents.path, agentsText, agents.revision, {
      newFileStyle: style,
    });
    if (r.status !== "written")
      return { status: "conflict", sync: (await readSyncFiles(dir)).status };
    written.push(agents.path);
  }
  const r = await writeTextFile(claude.path, claudeText, claude.revision, { newFileStyle: style });
  const sync = (await readSyncFiles(dir)).status;
  if (r.status !== "written") {
    return written.length
      ? { status: "partial", written, failure: r, sync }
      : { status: "conflict", sync };
  }
  written.push(claude.path);
  return { status: "linked", written, sync };
}
