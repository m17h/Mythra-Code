// Finding the logs: where each provider program keeps them, and the checkout a logged folder
// belongs to, so a project's worktrees add up as one project. Read-only: nothing here writes.
//
// Worker-loadable: Node built-ins and relative imports only.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { LogFamily } from "./events.ts";

/** The folders searched for each family's logs. */
export interface LogRoots {
  readonly claude: readonly string[];
  readonly codex: readonly string[];
}

export interface LogFile {
  readonly path: string;
  readonly family: LogFamily;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface Discovery {
  readonly files: LogFile[];
  /** Whether any of a family's folders exists at all (a provider with none has no record). */
  readonly found: Record<LogFamily, boolean>;
}

/** Claude Code's `CLAUDE_CONFIG_DIR` (or `~/.claude`) and Codex's `CODEX_HOME` (or `~/.codex`). */
export function defaultRoots(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): LogRoots {
  const claude = (env.CLAUDE_CONFIG_DIR ?? "")
    .split(",")
    .map((d) => d.trim())
    .filter(Boolean);
  const codex = env.CODEX_HOME?.trim() || join(home, ".codex");
  return {
    claude: (claude.length > 0 ? claude : [join(home, ".claude")]).map((d) => join(d, "projects")),
    codex: [join(codex, "sessions"), join(codex, "archived_sessions")],
  };
}

const MAX_DEPTH = 8;

function walk(dir: string, family: LogFamily, out: LogFile[], depth: number): void {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return; // gone or unreadable: nothing to count
  }
  for (const e of entries) {
    const path = join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < MAX_DEPTH) walk(path, family, out, depth + 1);
    } else if (
      e.isFile() &&
      (e.name.endsWith(".jsonl") || (family === "codex" && e.name.endsWith(".jsonl.zst")))
    ) {
      try {
        const s = statSync(path);
        out.push({ path, family, size: s.size, mtimeMs: s.mtimeMs });
      } catch {
        // removed while listing
      }
    }
  }
}

const exists = (dir: string): boolean => {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

export function discover(roots: LogRoots): Discovery {
  const files: LogFile[] = [];
  const found = { "claude-code": false, codex: false };
  for (const family of ["claude-code", "codex"] as const) {
    for (const root of family === "codex" ? roots.codex : roots.claude) {
      if (!exists(root)) continue;
      found[family] = true;
      walk(root, family, files, 0);
    }
  }
  return { files, found };
}

const segments = (p: string): string[] => p.split(/[\\/]+/).filter((s) => s.length > 0);

/**
 * A folder that no longer exists, by the layouts worktree tools use: Claude Code's
 * `<repo>/.claude/worktrees/<name>`, the Codex app's `.codex/worktrees/<id>/<repo>`, and
 * `worktrees/<project>/<name>` (T3 Code, Mythra). Anything else stands for itself.
 */
export function guessProject(folder: string): string {
  const parts = segments(folder);
  const at = parts.lastIndexOf("worktrees");
  if (at < 1) return folder;
  const upTo = (n: number) => {
    const head = /^[\\/]{1,2}/.exec(folder)?.[0] ?? "";
    return head + parts.slice(0, n).join(folder.includes("\\") ? "\\" : "/");
  };
  const before = parts[at - 1];
  if (before === ".claude") return upTo(at - 1);
  if (before === ".codex") return parts.length > at + 2 ? upTo(at + 3) : folder;
  return parts.length > at + 2 ? upTo(at + 2) : folder;
}

/**
 * The checkout a folder belongs to: the main checkout of a git worktree, else the folder holding
 * `.git`, else the folder itself. A folder that's gone is placed by `guessProject`.
 */
export function projectOf(folder: string): string {
  if (!isAbsolute(folder) || !exists(folder)) return guessProject(folder);
  let dir = folder;
  for (let i = 0; i < 24; i++) {
    const git = join(dir, ".git");
    try {
      const s = statSync(git);
      if (s.isDirectory()) return dir;
      if (s.isFile()) return mainCheckout(dir, readFileSync(git, "utf8")) ?? dir;
    } catch {
      // no .git here
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return folder;
}

/** A worktree's `.git` file says `gitdir: <main>/.git/worktrees/<name>`. */
function mainCheckout(dir: string, dotGit: string): string | null {
  const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(dotGit)?.[1];
  if (!gitdir) return null;
  const abs = resolve(dir, gitdir);
  const parts = segments(abs);
  const at = parts.lastIndexOf("worktrees");
  if (at < 1 || parts[at - 1] !== ".git") return null;
  let main = abs;
  for (let n = parts.length; n > at - 1; n--) main = dirname(main);
  return main;
}
