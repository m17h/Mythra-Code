// Where Codex may write. Codex's Windows sandbox grants write per writable root, so the roots Mythra
// sends, plus the temp folder Codex adds by default, are all a sandboxed command can change: the
// thread's checkout, and a linked worktree's shared Git dir so `git commit` works. Only Auto (Edit
// files) has writable roots: Read only writes nowhere, and Ask and Full access have no sandbox, so
// there is nothing here to guard for them (decisions/0009). Every root passes one guard before
// anything is sent, and the app-server itself starts in an empty folder of Mythra's own, never the
// profile or a project.
// quirk: CODEX-032, CODEX-057
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { ProviderError } from "@mythra/provider-kit";

/** Windows and macOS compare paths without case by default. */
function fold(p: string, platform: NodeJS.Platform): string {
  return platform === "win32" || platform === "darwin" ? p.toLowerCase() : p;
}

/** `\\?\C:\x` is `C:\x` and `\\?\UNC\s\x` is `\\s\x`: the same folder, spelled for Win32. */
function plain(p: string): string {
  if (p.startsWith("\\\\?\\UNC\\")) return `\\\\${p.slice(8)}`;
  if (p.startsWith("\\\\?\\") || p.startsWith("\\\\.\\")) return p.slice(4);
  return p;
}

/** The path, and where it really leads when it exists (a junction, a symlink, an 8.3 name). */
function spellings(p: string): string[] {
  const lexical = resolve(plain(p));
  try {
    const real = resolve(plain(realpathSync.native(lexical)));
    return real === lexical ? [lexical] : [lexical, real];
  } catch {
    return [lexical];
  }
}

/** True when `child` is `parent` or inside it. */
function inside(child: string, parent: string, platform: NodeJS.Platform): boolean {
  const rel = relative(fold(parent, platform), fold(child, platform));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function same(a: string, b: string, platform: NodeJS.Platform): boolean {
  const bs = spellings(b).map((x) => fold(x, platform));
  return spellings(a).some((x) => bs.includes(fold(x, platform)));
}

function isFilesystemRoot(p: string): boolean {
  return dirname(p) === p || parse(p).root === p;
}

/** What makes a folder too broad to write, as written or where it leads, or null. */
function tooBroad(path: string, home: string, platform: NodeJS.Platform): string | null {
  const homes = spellings(home);
  for (const form of spellings(path)) {
    if (isFilesystemRoot(form)) return "a whole drive";
    if (homes.some((h) => inside(h, form, platform))) {
      return homes.some((h) => inside(form, h, platform))
        ? "your home folder"
        : "a folder that holds your home folder";
    }
  }
  return null;
}

function refuse(root: string, why: string, hint = ""): ProviderError {
  return new ProviderError(
    "unsupported",
    `Mythra won't let Codex write to ${root}: it's ${why}. Nothing was sent.${hint && ` ${hint}`}`,
  );
}

export interface RootContext {
  /** The thread's working folder: its checkout. */
  cwd: string;
  home: string;
  /** A linked worktree's shared Git dir, already confirmed to link back to `cwd`. */
  gitCommonDir: string | null;
  platform?: NodeJS.Platform;
}

/**
 * Refuses any writable root that is a drive or filesystem root, the home folder or a folder above
 * it, or outside the checkout (except its confirmed Git common dir). Each root is checked as written
 * and where it really leads, so a junction to the home folder is refused too.
 */
export function guardWritableRoots(roots: readonly string[], ctx: RootContext): string[] {
  const platform = ctx.platform ?? process.platform;
  const checkouts = spellings(ctx.cwd);
  for (const root of roots) {
    if (!isAbsolute(root)) throw refuse(root, "not an absolute path");
    const broad = tooBroad(root, ctx.home, platform);
    if (broad) throw refuse(root, broad, "Open a project folder inside it, or use Read only.");
    const inCheckout = spellings(root).every((f) => checkouts.some((c) => inside(f, c, platform)));
    const common = ctx.gitCommonDir !== null && same(root, ctx.gitCommonDir, platform);
    if (!inCheckout && !common) throw refuse(root, "outside this thread's checkout");
  }
  return [...roots];
}

/**
 * A linked worktree's shared Git dir, read from disk without running Git, and whether Git's own
 * back-link confirms it: the `.git` file names `<common>/worktrees/<name>`, whose `gitdir` file names
 * this checkout's `.git` again. Without that check, a `.git` file (which a sandboxed command can
 * rewrite) could name any folder as its Git data. Null for a plain repository, a submodule, a
 * separate Git dir or a non-Git folder.
 */
export function linkedWorktree(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): { commonDir: string; linked: boolean } | null {
  const dotGit = resolve(cwd, ".git");
  let gitDir: string;
  let commonDir: string;
  try {
    if (!statSync(dotGit).isFile()) return null;
    const m = readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+?)\s*$/m);
    if (!m?.[1]) return null;
    gitDir = resolve(cwd, m[1]);
    commonDir = resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim());
  } catch {
    return null;
  }
  let linked = false;
  try {
    const back = readFileSync(join(gitDir, "gitdir"), "utf8").trim();
    linked =
      fold(basename(dirname(gitDir)), platform) === "worktrees" &&
      same(dirname(dirname(gitDir)), commonDir, platform) &&
      same(resolve(gitDir, back), dotGit, platform);
  } catch {
    linked = false;
  }
  return { commonDir, linked };
}

/** The thread's writable roots for `workspaceWrite`, guarded; throws `unsupported` if any fails. */
export function writableRoots(
  cwd: string,
  home: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const link = linkedWorktree(cwd, platform);
  if (link && !link.linked) {
    throw new ProviderError(
      "unsupported",
      `This checkout's .git file points to Git data in ${link.commonDir}, which doesn't list this ` +
        "checkout as one of its worktrees, so Mythra won't let Codex write there. Nothing was sent. " +
        'If the worktree was moved, run "git worktree repair" in it.',
    );
  }
  const commonDir = link?.commonDir ?? null;
  return guardWritableRoots([cwd, ...(commonDir ? [commonDir] : [])], {
    cwd,
    home,
    gitCommonDir: commonDir,
    platform,
  });
}

/** The app-server's start folder when the engine names none: an empty folder of Mythra's own. */
export function defaultServerFolder(): string {
  return join(tmpdir(), "mythra-codex-server");
}

/**
 * Makes sure the app-server's start folder exists and is neutral: a plain folder, not a link, a
 * drive, or the home folder or one above it. Codex treats its own folder as a writable root for
 * `command/exec`, so it must never be the profile or a project. quirk: CODEX-057
 */
export function prepareServerFolder(
  dir: string,
  home: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const fail = (why: string) =>
    new ProviderError("unsupported", `Codex wasn't started: its start folder ${dir} ${why}.`);
  if (!isAbsolute(dir)) throw fail("isn't an absolute path");
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw fail(`couldn't be created (${err instanceof Error ? err.message : String(err)})`);
  }
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw fail("isn't a plain folder");
  const broad = tooBroad(dir, home, platform);
  if (broad) throw fail(`is ${broad}`);
  return dir;
}
