// Every Git command that talks to a remote runs through here: fetch, push, clone, ls-remote, and Git
// LFS. None prompts, and each has a deadline. To GitHub they're signed in as the account Mythra is
// signed in to; when there's none, or GitHub doesn't let that one in, with Git's own credentials.
import { GitError } from "./errors.ts";
import { configEnv } from "./git-config-env.ts";
import { GITHUB_SITE, type GitHubAccess, parseGitHubUrl, siteUrl } from "./github-url.ts";
import { networkConfig } from "./network-config.ts";
import { type Env, failed, type Git, type RunOptions, type RunResult } from "./run.ts";

export const NETWORK_TIMEOUT_MS = 120_000;

/** `git`, whose network commands are signed in to GitHub through `access`. */
export function withGitHub(git: Git, access: GitHubAccess): Git {
  return { ...git, github: access };
}

// quirk: GIT-004
/** Nobody would see a prompt; an empty GIT_ASKPASS also keeps `core.askPass` and SSH_ASKPASS out. */
const NO_PROMPT: Env = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", GIT_ASKPASS: "" };

const TOKEN = "MYTHRA_GITHUB_TOKEN";

// quirk: GIT-036
/**
 * The environment that signs one command in. The credential helper's text only names the variable the
 * token is in, so the token is on no command line and in no file. It answers `get`, and ignores `store`
 * and `erase`. The remote's configured URLs all become `to`, its address over https.
 */
function signedIn(site: string, token: string, o: Destination, to: string): Env {
  const helper = `credential.${site}.helper`;
  const answer = `printf 'username=x-access-token\\npassword=%s\\n' "$${TOKEN}"`;
  return {
    [TOKEN]: token,
    // Git's own traces hide what's in the Authorization header, unless this says otherwise.
    GIT_TRACE_REDACT: "1",
    // quirk: GIT-051
    // Only the site's own protocol: no SSH, remote helper or local path that the project's config names.
    GIT_ALLOW_PROTOCOL: new URL(site).protocol.slice(0, -1),
    // Git LFS doesn't look at that one. This says no in words that `refusal` knows.
    GIT_SSH_COMMAND: "f() { echo 'Authentication required' >&2; false; }; f",
    ...configEnv([
      // The empty one first drops all other helpers, for any host, so none is asked and none keeps the
      // token. A command that needs one for another host runs again without the token.
      ["credential.helper", ""],
      [helper, `!f() { if test "$1" = get; then ${answer}; fi; }; f`],
      // quirk: GIT-039
      // A hook is the project's own code, and it would have the token in its environment. So would the
      // maintenance a fetch leaves running.
      ["core.hooksPath", "/dev/null"],
      ["maintenance.auto", "false"],
      ["gc.auto", "0"],
      // More programs that a project's config can name (GIT-051).
      ["core.alternateRefsCommand", ":"],
      ["push.gpgSign", "false"],
      ["push.recurseSubmodules", o.checkSubmodules ? "check" : "no"],
      // The longest `insteadOf` wins, so the whole URL beats the user's own rules (to SSH, say).
      ...o.urls.flatMap((url) => [
        [`url.${to}.insteadOf`, url] as const,
        [`url.${to}.pushInsteadOf`, url] as const,
      ]),
      // Git LFS would find this out by itself, and write it to the repository's config.
      [`lfs.${to}/info/lfs.access`, "basic"],
    ]),
  };
}

type Refusal = "noCredential" | "denied" | "workflow";

/** Whether the server turned the command away over who's asking, so that nothing happened there. */
function refusal(r: RunResult): Refusal | null {
  if (r.code === 0) return null;
  const text = `${r.stderr}\n${r.stdout.subarray(0, 64 * 1024).toString("utf8")}`;
  // quirk: GIT-040
  if (/without `?workflows?`? (scope|permission)/i.test(text)) return "workflow";
  if (
    /could not read (Username|Password)|transport '[^']*' not allowed|terminal prompts disabled|Authentication failed|Invalid username or (password|token)|Bad credentials|error: 401|Cannot prompt because|Authentication required|Permission denied \(publickey|Host key verification failed/i.test(
      text,
    )
  ) {
    return "noCredential";
  }
  if (
    /error: 40[34]\b|Permission to \S+ denied|repository not granted|Repository not found|repository '[^']*' not found|Authorization error/i.test(
      text,
    )
  ) {
    return "denied";
  }
  return null;
}

/** Where a command goes: the URLs it's configured with, and the one address of them all on `site`. */
interface Destination {
  urls: string[];
  /** Null when any of them is somewhere else, or the user's own config sends it elsewhere. */
  address: string | null;
  /** The setting of the repository itself that could give the token away, so it isn't used. */
  unsafe: string | null;
  /** Whether a push must first look that the submodules' commits are on their remotes. */
  checkSubmodules: boolean;
}

async function destination(
  git: Git,
  site: string,
  o: NetworkOptions & { lfs: boolean },
): Promise<Destination> {
  if (o.url !== undefined) {
    const address = siteUrl(o.url, site);
    return { urls: [o.url], address, unsafe: null, checkSubmodules: false };
  }
  const { entries, unsafe, checkSubmodules } = await networkConfig(git, o.cwd, o.lfs === true);
  const fetches: string[] = [];
  const pushes: string[] = [];
  const rewritten = new Set<string>();
  for (const [key, value] of entries) {
    if (key === `remote.${o.remote}.url`) fetches.push(value);
    else if (key === `remote.${o.remote}.pushurl`) pushes.push(value);
    else if (/^url\..*\.(push)?insteadof$/s.test(key)) rewritten.add(value);
  }
  const urls = o.push && pushes.length > 0 ? pushes : fetches;
  // A rule for exactly this URL is the user's wish, and Git would take it over Mythra's.
  const own = urls.some((url) => rewritten.has(url));
  const all = new Set(urls.map((url) => siteUrl(url, site)));
  const [only = null] = all;
  return { urls, address: own || all.size !== 1 ? null : only, unsafe, checkSubmodules };
}

export interface NetworkOptions extends Omit<RunOptions, "okCodes"> {
  /** The remote the command names, or the `url` it does. */
  remote?: string;
  url?: string;
  push?: boolean;
  /** Exit codes that aren't failures, once it's clear that GitHub let the command in. */
  okCodes?: readonly number[];
}

// quirk: GIT-039
/**
 * Runs a network command. Only one that GitHub turned away before anything happened runs again: with a
 * renewed token, and then with Git's own credentials, each once. When none of them gets in, the error
 * is `github-sign-in` or `github-denied`, in words for the user. `timeoutMs` is for all of it together.
 */
export async function runNetwork(
  git: Git,
  args: readonly string[],
  o: NetworkOptions,
): Promise<RunResult> {
  const { remote: _r, url: _u, push: _p, okCodes = [0], env, ...rest } = o;
  const timeoutMs = o.timeoutMs ?? NETWORK_TIMEOUT_MS;
  const ends = Date.now() + timeoutMs;
  const late = () =>
    new GitError("timeout", `git ${args[0]} timed out after ${timeoutMs} ms`, { args });
  const left = () => {
    const ms = ends - Date.now();
    if (ms > 0) return ms;
    throw late();
  };
  const site = git.github?.site ?? GITHUB_SITE;
  const to = await destination(git, site, { ...o, lfs: args[0] === "lfs" });
  const attempt = (signIn: Env = {}) =>
    git.run(args, {
      ...rest,
      timeoutMs: left(),
      env: { ...NO_PROMPT, ...env, ...signIn },
      okCodes: [0, 1, 2, 128, ...okCodes],
    });
  const done = (r: RunResult) => {
    if (okCodes.includes(r.code)) return r;
    throw failed(args, r.code, r.stderr);
  };

  const { address, unsafe } = to;
  if (!address) return done(await attempt());
  // A sign-in that has to be renewed first asks GitHub too, so it only gets the time there is.
  const soon = async (asked: Promise<string | null> | undefined) =>
    asked ? within(asked, left(), late) : null;
  let token = await soon(git.github?.token());
  const withheld = token !== null && unsafe !== null;
  if (withheld) token = null;
  let why: Refusal | null = null;
  let said = "";
  if (token) {
    let r = await attempt(signedIn(site, token, to, address));
    why = refusal(r);
    if (why === "noCredential") {
      token = await soon(git.github?.renew(token));
      if (token) {
        r = await attempt(signedIn(site, token, to, address));
        why = refusal(r);
      }
    }
    if (!why) return done(r);
    said = remoteSaid(r.stderr, token);
  }
  const r = await attempt();
  const own = refusal(r);
  if (!own) return done(r);
  if (withheld) {
    const message = `Mythra didn't use your GitHub sign-in here, because this repository's own Git config sets ${unsafe}, which could give the sign-in away. Remove that setting and try again.`;
    throw new GitError("github-denied", message, { args, exitCode: r.code, stderr: r.stderr });
  }
  throw notLetIn(token ? why : null, parseGitHubUrl(address, site), said, {
    args,
    exitCode: r.code,
    stderr: r.stderr,
  });
}

async function within<T>(asked: Promise<T>, ms: number, late: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(late()), ms);
  });
  return Promise.race([asked, limit]).finally(() => clearTimeout(timer));
}

/** GitHub's own sentence, when it gave one (`remote: Write access to repository not granted.`). */
function remoteSaid(stderr: string, token: string | null): string {
  const line = /^(?:remote|ERROR): *(\S.*)$/m.exec(stderr)?.[1]?.trim() ?? "";
  return (token ? line.split(token).join("…") : line).slice(0, 200);
}

function notLetIn(
  why: Refusal | null,
  repo: { owner: string; name: string } | null,
  said: string,
  details: { args: readonly string[]; exitCode: number; stderr: string },
): GitError {
  const name = repo ? `${repo.owner}/${repo.name}` : "this repository";
  if (why === "workflow") {
    const message =
      "This push changes GitHub Actions workflows, which your sign-in doesn't cover. Sign out under Settings › GitHub and sign in to GitHub again.";
    return new GitError("github-denied", message, details);
  }
  if (why === "denied") {
    const message = `GitHub doesn't let the account Mythra is signed in to do this in ${name}.${said ? ` GitHub said: ${said}` : ""}`;
    return new GitError("github-denied", message, details);
  }
  return new GitError("github-sign-in", `Sign in to GitHub in Mythra to use ${name}.`, details);
}
