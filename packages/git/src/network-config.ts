// What a repository's Git config says about its network commands, and which of its own settings could
// give a sign-in away.
import { splitNul } from "./parse.ts";
import type { Git } from "./run.ts";

// quirk: GIT-051
/**
 * Settings that no fixed value on the command can undo: whether GitHub's certificate is checked and
 * against what, and hooks named in config (Git 2.54). In the user's own config they're the user's
 * wish; in the repository's, an agent or whoever made the folder may have put them there.
 */
const UNSAFE = /^(http\.(.*\.)?ssl(verify|cainfo|capath)|hook\..*\.command)$/s;
/** And for Git LFS, programs it starts itself. */
const UNSAFE_LFS = /^lfs\.((.*\.)?standalonetransferagent|customtransfer\..*|extension\..*)$/s;

const OFF = /^(no|false|off|0)$/i;

export interface NetworkConfig {
  /** Each `remote.*` and `url.*` setting, in Git's order. */
  entries: [key: string, value: string][];
  /** The first setting of the repository's own that's unsafe with a token. */
  unsafe: string | null;
  /** `push.recurseSubmodules`, or `submodule.recurse`, is on in some way. */
  checkSubmodules: boolean;
}

export async function networkConfig(git: Git, cwd: string, lfs: boolean): Promise<NetworkConfig> {
  const which = "^(remote|url|http|hook|lfs|push|submodule)\\.";
  const args = ["config", "-z", "--show-scope", "--get-regexp", which];
  const parts = splitNul((await git.run(args, { cwd, okCodes: [0, 1] })).stdout);
  const all: NetworkConfig = { entries: [], unsafe: null, checkSubmodules: false };
  // The scope, then `<key>\n<value>`, by turns.
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const scope = String(parts[i]);
    const [key = "", value = ""] = String(parts[i + 1]).split("\n");
    if (/^(remote|url)\./.test(key)) all.entries.push([key, value]);
    else if (key === "push.recursesubmodules" || key === "submodule.recurse") {
      all.checkSubmodules = !OFF.test(value);
    }
    const own = scope === "local" || scope === "worktree";
    if (own && (UNSAFE.test(key) || (lfs && UNSAFE_LFS.test(key)))) all.unsafe ??= key;
  }
  return all;
}
