// Repositories inside a checkout: submodules, and folders somebody ran `git init` or `git clone` in. Git
// records only the commit such a folder is at, never its files, so a snapshot can't hold them and Undo
// can't bring them back. What is in one is summed up when a turn starts and again when it ends, to say so
// when the turn changed it.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { type ObjectFormat, readHead, readStatus } from "./repo.ts";
import type { Git } from "./run.ts";

/** Each costs a Git command at both ends of a turn; the rest of them goes unwatched. */
const MAX_REPOS = 16;
const AT_ONCE = 4;
/** Changed files looked at in one; of more than that, only the names count. */
const MAX_FILES = 2_000;

/** Folder (relative, `/`) to what is in it, in one string; null when Git couldn't say. */
export type NestedRepos = ReadonlyMap<string, string | null>;

// An index entry (version 2 and 3): 40 bytes with the mode at 24, the object id, 2 bytes of flags.
const MODE_AT = 24;
const ID_AT = 40;
const GITLINK = Buffer.from([0x00, 0x00, 0xe0, 0x00]);
const EXTENDED = 0x4000;

/**
 * The folders an index has as a link to another repository. It looks for the mode's bytes instead of
 * reading every entry, so an index without one costs next to nothing.
 */
export function gitlinks(index: Buffer, format: ObjectFormat): string[] {
  const found: string[] = [];
  const flagsAt = ID_AT + (format === "sha256" ? 32 : 20);
  for (let at = index.indexOf(GITLINK); at >= 0; at = index.indexOf(GITLINK, at + 1)) {
    const entry = at - MODE_AT;
    // The same bytes by chance (in an id, say) don't sit where an entry's mode does.
    if (entry < 12 || (entry - 12) % 8 !== 0) continue;
    if (entry + flagsAt + 2 > index.length) continue;
    const flags = index.readUInt16BE(entry + flagsAt);
    const nameAt = entry + flagsAt + (flags & EXTENDED ? 4 : 2);
    const end = index.indexOf(0, nameAt);
    if (end <= nameAt || (flags & 0xfff) !== Math.min(end - nameAt, 0xfff)) continue;
    found.push(index.toString("utf8", nameAt, end));
  }
  return found;
}

/** What is in each of the repositories at `folders` now. One without a `.git` (not checked out) is left out. */
export async function readNested(
  git: Git,
  root: string,
  folders: readonly string[],
): Promise<NestedRepos> {
  // Without its own `.git`, a command in there would answer for the repository around it.
  const all = folders.filter((f) => existsSync(path.join(root, f, ".git"))).slice(0, MAX_REPOS);
  const states = new Map<string, string | null>();
  const next = all.values();
  const worker = async () => {
    for (const folder of next) {
      states.set(folder, await stateOf(git, path.join(root, folder)).catch(() => null));
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, all.length) }, worker));
  return states;
}

/** Its commit, and each changed file with its size and time: an edit of one changed before shows too. */
async function stateOf(git: Git, dir: string): Promise<string> {
  const [status, head] = await Promise.all([readStatus(git, dir), readHead(git, dir)]);
  const hash = createHash("sha256").update(head ?? "unborn");
  for (const [i, { path: file }] of status.entries()) {
    const s = i < MAX_FILES ? await lstat(path.join(dir, file)).catch(() => null) : null;
    hash.update(`\0${file}\0${s ? `${s.size} ${s.mtimeMs}` : "none"}`);
  }
  return hash.digest("hex");
}

/** The folders whose content differs, made or gone ones included. Unknown at either end is left out. */
export function changedNested(before: NestedRepos, after: NestedRepos): string[] {
  const all = new Set([...before.keys(), ...after.keys()]);
  return [...all]
    .filter((f) => {
      const [a, b] = [before.get(f), after.get(f)];
      return a !== null && b !== null && a !== b;
    })
    .sort();
}
