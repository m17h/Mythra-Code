// What Mythra never puts in a commit it makes from files nobody has reviewed (a project's first commit,
// and "Commit them first" on the new-thread screen): likely secrets, very large files, and repositories
// inside the folder. Every path left out is reported, so nothing goes missing silently.
import { lstat } from "node:fs/promises";
import path from "node:path";
import type { Git } from "./run.ts";

export type LeftOutReason = "secret" | "large" | "repository";

export interface LeftOut {
  /** Relative to the repository, with `/`; a repository inside ends without one. */
  path: string;
  reason: LeftOutReason;
}

/** GitHub warns from 50 MB on and refuses 100 MB. */
export const LARGE_FILE_BYTES = 50 * 1024 * 1024;

/** Example files are meant to be shared: `.env.example`, `secrets.sample.json`. */
const EXAMPLE = /(^|[._-])(example|sample|template|dist|defaults?)([._-]|$)/i;

const SECRET_NAMES: readonly RegExp[] = [
  /^\.env(\..*)?$/i,
  /\.env$/i,
  /\.(pem|key|p12|pfx|p8|pkcs12|jks|keystore|ppk|kdbx?|ovpn|asc|gpg)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/i,
  /^(\.netrc|_netrc|\.pypirc|\.pgpass|\.htpasswd|\.git-credentials|\.dockercfg|wallet\.dat)$/i,
  /^credentials?(\.(json|ya?ml|toml|ini|txt|csv|xml))?$/i,
  /^secrets?(\.[\w-]+)*\.(json|ya?ml|toml|ini|txt|properties)$/i,
  /^(client_secret|service[-_]?account).*\.json$/i,
  /\.tfstate(\..*)?$/i,
  /\.tfvars(\.json)?$/i,
];
const SECRET_FOLDERS = /(^|\/)\.(ssh|aws|gnupg|azure|kube)\//i;

/** Whether a file's name says it holds a key, a password or other settings that shouldn't be shared. */
export function looksSecret(file: string): boolean {
  if (SECRET_FOLDERS.test(file)) return true;
  const name = file.slice(file.lastIndexOf("/") + 1);
  return SECRET_NAMES.some((p) => p.test(name)) && !EXAMPLE.test(name.replace(/^\.env\b/i, ""));
}

/**
 * Keys by how they look, for a file with an ordinary name. Each is a form the issuer documents, long
 * enough that code which only mentions one ("starts with ghp_") doesn't match.
 */
const SECRET_TEXT: readonly string[] = [
  "^-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY( BLOCK)?-----[[:space:]]*$",
  "(^|[^A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{36}",
  "github_pat_[A-Za-z0-9_]{60}",
  "sk-ant-[A-Za-z0-9_-]{60}",
  "sk-(proj|or-v1)-[A-Za-z0-9_-]{48}",
  "(^|[^A-Za-z0-9])AKIA[0-9A-Z]{16}([^A-Za-z0-9]|$)",
  "xox[abpr]-[0-9]{8,}-[A-Za-z0-9-]{16}",
  "(sk|rk)_live_[A-Za-z0-9]{24}",
  // A variable (`_authToken=${NPM_TOKEN}`) is fine.
  "_authToken=[A-Za-z0-9_-]{20}",
];

/**
 * The tracked and non-ignored files in `cwd` with a key in their text. Reads the files where they are,
 * so nothing of them is stored in the repository. Binary files are skipped.
 */
async function withSecretText(git: Git, cwd: string): Promise<ReadonlySet<string>> {
  const patterns = SECRET_TEXT.flatMap((p) => ["-e", p]);
  const args = ["grep", "--untracked", "--no-recurse-submodules", "-I", "-l", "-z", "-E"];
  const r = await git.run([...args, ...patterns], { cwd, okCodes: [0, 1] });
  return new Set(r.stdout.toString("utf8").split("\0").filter(Boolean));
}

async function sizeOf(file: string): Promise<number> {
  try {
    const s = await lstat(file);
    return s.isFile() ? s.size : 0;
  } catch {
    return 0; // Gone, or unreadable: `git add` says so.
  }
}

/** By name and size alone: what goes in, how much that is, and what stays out. */
export async function sortFiles(cwd: string, files: readonly string[]) {
  const take: string[] = [];
  const leftOut: LeftOut[] = [];
  let bytes = 0;
  for (let i = 0; i < files.length; i += 64) {
    const some = files.slice(i, i + 64);
    const sizes = await Promise.all(some.map((f) => sizeOf(path.join(cwd, f))));
    for (const [n, file] of some.entries()) {
      const size = sizes[n] ?? 0;
      if (file.endsWith("/")) leftOut.push({ path: file.slice(0, -1), reason: "repository" });
      else if (looksSecret(file)) leftOut.push({ path: file, reason: "secret" });
      else if (size > LARGE_FILE_BYTES) leftOut.push({ path: file, reason: "large" });
      else {
        take.push(file);
        bytes += size;
      }
    }
  }
  return { take, leftOut, bytes };
}

/** `take` without the files that have a key in their text, which join what's left out. */
export async function withoutSecretText(
  git: Git,
  cwd: string,
  take: readonly string[],
): Promise<{ take: string[]; leftOut: LeftOut[] }> {
  const found = take.length > 0 ? await withSecretText(git, cwd) : new Set<string>();
  return {
    take: take.filter((f) => !found.has(f)),
    leftOut: take.filter((f) => found.has(f)).map((f) => ({ path: f, reason: "secret" as const })),
  };
}
