// The files of a checkout into a throwaway index, for a snapshot (snapshots.ts). `git add -A` stops at
// the first file it can't read. One that Git can never hold (a file `nul`) would then cost a thread every
// Receipt and Undo from there on, so such files are left out, and anything else still stops it.
import { setTimeout as sleep } from "node:timers/promises";
import { isGitError } from "./errors.ts";
import { configEnv } from "./git-config-env.ts";
import { type Env, failed, type Git, MAX_STDERR } from "./run.ts";

/** What Git for Windows says when another process is just storing the same object. */
const OBJECT_BUSY = /unable to write file \S*objects[\\/]\S+: Permission denied/;
/** What it says of a file another program has open for itself alone, which is often over at once. */
const FILE_BUSY = /open\(".*"\): Permission denied/;

/**
 * Runs a Git command that only adds objects, and runs it again when it met another one storing the
 * same new file at that moment. What the other has stored is skipped then, so each try gets further.
 * A file some program has open for itself gets two more tries.
 * quirk: GIT-033
 */
export async function storing<T>(run: () => Promise<T>): Promise<T> {
  for (let tried = 1; ; tried++) {
    try {
      return await run();
    } catch (e) {
      const said = isGitError(e) ? e.stderr : "";
      const tries = OBJECT_BUSY.test(said) ? 6 : FILE_BUSY.test(said) ? 3 : 1;
      if (tried >= tries) throw e;
      await sleep(20 + Math.random() * 60);
    }
  }
}

/** Whether Windows keeps this name for a device, or drops part of it, so Git can't open the file. */
function isReservedName(name: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return false;
  return /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])\s*(?:[.:]|$)|[. ]$/i.test(name);
}

/** The paths `git add --ignore-errors` left out, or null when it went wrong in another way too. */
function leftOut(stderr: string): string[] | null {
  if (Buffer.byteLength(stderr) >= MAX_STDERR) return null; // Cut: there may be more.
  const paths = [...stderr.matchAll(/unable to index file '(.*)'\r?$/gm)].map((m) => m[1] ?? "");
  if (paths.length === 0 || /^fatal:/m.test(stderr)) return null;
  const never = paths.every(
    (p) =>
      p.split("/").some((part) => isReservedName(part)) ||
      // A repository somebody made in there and hasn't committed to: there's nothing to link to.
      stderr.includes(`'${p}' does not have a commit checked out`),
  );
  return never ? paths : null;
}

/** Folders that are repositories without a commit, which `git add` has nothing to link to for. */
const NO_COMMIT = /'(.*)' does not have a commit checked out/g;

/**
 * Sets every tracked and non-ignored file as it is on disk in the index `env` names. `changed`:
 * whether that changed the index; `unborn`: repositories in there it left out. `sparse`: that index has the user's skip-worktree marks (`markSkipped`), so what
 * isn't in the checkout stays, and what was made outside its folders is taken along.
 * With `paths`, exactly those files and no others (relative to `cwd`).
 * quirk: PLATFORM-060
 */
export async function addAll(
  git: Git,
  o: { cwd: string; env: Env; sparse: boolean; paths?: readonly string[] },
): Promise<{ changed: boolean; unborn: string[] }> {
  const sparse = o.sparse ? ["--sparse"] : [];
  // `-v` names each entry it sets or removes.
  // On stdin, since a command line can't hold many paths.
  const what = o.paths ? ["--pathspec-from-file=-", "--pathspec-file-nul"] : ["--", "."];
  const args = ["add", "-A", "-v", "--ignore-errors", ...sparse, ...what];
  // The user's `core.safecrlf` warns about, or refuses, a file for a commit nobody is making here.
  const quiet = configEnv([
    ["core.safecrlf", "false"],
    ["advice.addEmbeddedRepo", "false"],
  ]);
  const run = {
    cwd: o.cwd,
    env: { ...o.env, ...quiet },
    maxOutputBytes: Number.MAX_SAFE_INTEGER,
    okCodes: [0, 1],
    ...(o.paths ? { input: `${o.paths.join("\0")}\0` } : {}),
  };
  return storing(async () => {
    const r = await git.run(args, run);
    if (r.code !== 0 && !leftOut(r.stderr)) throw failed(args, r.code, r.stderr);
    const unborn = [...r.stderr.matchAll(NO_COMMIT)].map((m) => (m[1] ?? "").replace(/\/$/, ""));
    return { changed: r.stdout.length > 0, unborn };
  });
}
