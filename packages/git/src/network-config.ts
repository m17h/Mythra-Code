// What the Git config around a repository says about its network commands: read once, sorted into the
// user's own settings and the repository's, and which of the repository's a command may run with.
import { splitNul } from "./parse.ts";
import type { Git } from "./run.ts";

export type Entry = readonly [key: string, value: string];

export interface NetworkConfig {
  /** Every setting, in Git's order. `own`: the repository's own, which its files or an agent may have set. */
  entries: { own: boolean; key: string; value: string }[];
}

// quirk: GIT-051
/**
 * With a token and in place, settings that no fixed value on the command can undo: whether GitHub's
 * certificate is checked and against what, and hooks named in config (Git 2.54). In the user's own config
 * they're the user's wish.
 */
const UNSAFE = /^(http\.(.*\.)?ssl(verify|cainfo|capath)|hook\..*\.command)$/s;
/** And for Git LFS, programs it starts itself. */
const UNSAFE_LFS = /^lfs\.((.*\.)?standalonetransferagent|customtransfer\..*|extension\..*)$/s;

// quirk: GIT-053
/**
 * The repository's own settings that go along into a private repository: where its remotes are, and
 * numbers. All others stay behind, so that a setting Git learns later is out until somebody looked at it.
 */
const CARRIED = new RegExp(
  `^(${[
    "remote\\..+\\.(url|pushurl|fetch|lfsurl|lfspushurl|promisor|partialclonefilter)",
    "url\\..+\\.(push)?insteadof",
    "http\\.(.+\\.)?(postbuffer|version|sslbackend|lowspeedlimit|lowspeedtime|maxrequests)",
    "credential\\.(.+\\.)?(username|usehttppath)",
    "lfs\\.(.+\\.)?(url|pushurl|access|locksverify|concurrenttransfers|activitytimeout)",
    "pack\\.(windowmemory|packsizelimit|threads)",
    "core\\.(compression|bigfilethreshold)",
    "protocol\\.version",
  ].join("|")})$`,
  "s",
);
/** A proxy sees what goes through it, so only where the certificate keeps it out. */
const PROXY = /^(http\.(.+\.)?|remote\..+\.)proxy$/s;
/** What's worth naming when a command failed without it. */
const MISSED =
  /^(core\.(sshcommand|gitproxy|askpass)|ssh\.variant|credential\.(.+\.)?helper|http\.(.+\.)?(ssl.*|proxy|extraheader|cookiefile)|remote\..+\.(vcs|uploadpack|receivepack|proxy)|protocol\.(.+\.)?allow|lfs\.((.+\.)?standalonetransferagent|customtransfer\..+|extension\..+))$/s;
/** Of the user's: a command gets no hooks, includes are resolved already, and the rest is about one repository. */
const NOT_USERS =
  /^(hook\..*|include\..*|includeif\..*|extensions\..*|core\.(repositoryformatversion|bare|worktree|hookspath))$/s;

const OFF = /^(no|false|off|0)$/i;

export async function networkConfig(git: Git, cwd: string): Promise<NetworkConfig> {
  const args = ["config", "-z", "--show-scope", "--get-regexp", "."];
  const parts = splitNul((await git.run(args, { cwd, okCodes: [0, 1] })).stdout);
  const all: NetworkConfig = { entries: [] };
  // The scope, then `<key>\n<value>`, by turns; a key alone is on.
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const scope = String(parts[i]);
    if (scope === "command") continue;
    const text = String(parts[i + 1]);
    const end = text.indexOf("\n");
    const [key, value] = end < 0 ? [text, "true"] : [text.slice(0, end), text.slice(end + 1)];
    all.entries.push({ own: scope === "local" || scope === "worktree", key, value });
  }
  return all;
}

/** The first setting of the repository's own that's unsafe with a token, where it's in force. */
export function unsafeSetting(c: NetworkConfig, lfs: boolean): string | null {
  const unsafe = (key: string) => UNSAFE.test(key) || (lfs && UNSAFE_LFS.test(key));
  return c.entries.find((e) => e.own && unsafe(e.key))?.key ?? null;
}

/** `push.recurseSubmodules`, or `submodule.recurse`, is on in some way. */
export function recursesOnPush(c: NetworkConfig): boolean {
  const keys = ["push.recursesubmodules", "submodule.recurse"];
  const last = c.entries.findLast((e) => keys.includes(e.key));
  return last !== undefined && !OFF.test(last.value);
}

/** The last value of `key`, as Git takes it. */
export const setting = (c: NetworkConfig, key: string): string | null =>
  c.entries.findLast((e) => e.key === key)?.value ?? null;

// quirk: GIT-053
/**
 * What a command in a private repository runs with: the user's own settings and the repository's harmless
 * ones. `https`: all its addresses are. `ignored`: what of the repository's might have mattered.
 */
export function carriedConfig(
  c: NetworkConfig,
  o: { https: boolean },
): { entries: Entry[]; ignored: string[] } {
  const unverified = c.entries.some(
    (e) => !e.own && /^http\.(.*\.)?sslverify$/s.test(e.key) && OFF.test(e.value),
  );
  const entries: Entry[] = [];
  const ignored = new Set<string>();
  for (const { own, key, value } of c.entries) {
    const goes = own
      ? CARRIED.test(key) || (PROXY.test(key) && o.https && !unverified)
      : !NOT_USERS.test(key);
    if (goes) entries.push([key, value]);
    else if (own && MISSED.test(key)) ignored.add(key);
  }
  return { entries, ignored: [...ignored] };
}
