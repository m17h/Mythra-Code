// Every Git command that talks to a remote runs through here: fetch, push, clone, ls-remote, and Git
// LFS. None prompts, and each has a deadline. To GitHub they're signed in as the account Mythra is
// signed in to; when there's none, or GitHub doesn't let that one in, with Git's own credentials. With the
// sign-in, and in a project that isn't trusted, they run in a private repository (private-repo.ts).
import { GitError } from "./errors.ts";
import { configEnv } from "./git-config-env.ts";
import { GITHUB_SITE, type GitHubAccess, parseGitHubUrl, siteUrl } from "./github-url.ts";
import {
  carriedConfig,
  type Entry,
  type NetworkConfig,
  networkConfig,
  recursesOnPush,
  setting,
  unsafeSetting,
} from "./network-config.ts";
import { needsTrust, notLetIn, type Refusal, refusal, remoteSaid } from "./network-refusal.ts";
import { type SignIn, signedIn } from "./network-sign-in.ts";
import { inPrivateRepo } from "./private-repo.ts";
import { type Env, failed, type Git, type RunOptions, type RunResult, type Trust } from "./run.ts";

export const NETWORK_TIMEOUT_MS = 120_000;

/** `git`, whose network commands are signed in to GitHub through `access`. */
export function withGitHub(git: Git, access: GitHubAccess): Git {
  return { ...git, github: access };
}

/** `git`, whose network commands bring a folder's own settings and hooks along only as `trust` says. */
export function withTrust(git: Git, trust: Trust): Git {
  return { ...git, trust };
}

// quirk: GIT-004
/** Nobody would see a prompt; an empty GIT_ASKPASS also keeps `core.askPass` and SSH_ASKPASS out. */
const NO_PROMPT: Env = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", GIT_ASKPASS: "" };

/** Where a command goes: the URLs it's configured with, and the one address of them all on `site`. */
interface Destination {
  urls: string[];
  /** Null when any of them is somewhere else, or the user's own config sends it elsewhere. */
  address: string | null;
}

function destination(site: string, o: NetworkOptions, config: NetworkConfig | null): Destination {
  if (o.url !== undefined) return { urls: [o.url], address: siteUrl(o.url, site) };
  const fetches: string[] = [];
  const pushes: string[] = [];
  const rewritten = new Set<string>();
  for (const { key, value } of config?.entries ?? []) {
    if (key === `remote.${o.remote}.url`) fetches.push(value);
    else if (key === `remote.${o.remote}.pushurl`) pushes.push(value);
    else if (/^url\..*\.(push)?insteadof$/s.test(key)) rewritten.add(value);
  }
  const urls = o.push && pushes.length > 0 ? pushes : fetches;
  // A rule for exactly this URL is the user's wish, and Git would take it over Mythra's.
  const own = urls.some((url) => rewritten.has(url));
  const all = new Set(urls.map((url) => siteUrl(url, site)));
  const [only = null] = all;
  return { urls, address: own || all.size !== 1 ? null : only };
}

export interface NetworkOptions extends Omit<RunOptions, "okCodes"> {
  /** The remote the command names, or the `url` it does. */
  remote?: string;
  url?: string;
  push?: boolean;
  /** The folder is a clone that Git just made for Mythra: its config is Git's, and it needs its files. */
  inPlace?: boolean;
  /** Exit codes that aren't failures, once it's clear that GitHub let the command in. */
  okCodes?: readonly number[];
}

// quirk: GIT-039
/**
 * Runs a network command. Only one that GitHub turned away before anything happened runs again: with a
 * renewed token, and then with Git's own credentials, each once. When none of them gets in, the error
 * is `github-sign-in`, `github-denied` or `untrusted`, in words for the user. `timeoutMs` is for all of it
 * together.
 */
export async function runNetwork(
  git: Git,
  args: readonly string[],
  o: NetworkOptions,
): Promise<RunResult> {
  const { remote: _r, url: _u, push: _p, inPlace: _i, okCodes = [0], env, ...rest } = o;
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
  const lfs = args[0] === "lfs";
  const config = o.url === undefined ? await networkConfig(git, o.cwd) : null;
  const { urls, address } = destination(site, o, config);
  /** What a private repository needs to know; null for a command that always runs in place. */
  const apart = config && !o.inPlace ? config : null;
  const trusted = !apart || !git.trust || (await git.trust.trusts(o.cwd));
  const recurse: Entry = [
    "push.recurseSubmodules",
    config && recursesOnPush(config) ? "check" : "no",
  ];
  const run = (cwd: string, more: Env, entries: readonly Entry[]) =>
    git.run(args, {
      ...rest,
      cwd,
      timeoutMs: left(),
      env: { ...NO_PROMPT, ...env, ...more, ...(entries.length > 0 ? configEnv(entries) : {}) },
      okCodes: [0, 1, 2, 128, ...okCodes],
    });
  let ignored: string[] = [];
  const attempt = async (signIn: SignIn | null): Promise<RunResult> => {
    const last = signIn ? [...signIn.entries, recurse] : [];
    if (!apart || (trusted && !signIn)) return run(o.cwd, signIn?.env ?? {}, last);
    // quirk: GIT-053
    const rewrites = apart.entries.some((e) => e.own && /^url\./.test(e.key));
    const https = signIn !== null || (!rewrites && urls.every((url) => url.startsWith("https://")));
    const carried = carriedConfig(apart, { https });
    ignored = carried.ignored;
    const needs = {
      cwd: o.cwd,
      timeoutMs: left(),
      refs: args[0] !== "ls-remote",
      partialClone: setting(apart, "extensions.partialclone"),
      lfsStorage: setting(apart, "lfs.storage"),
    };
    return inPrivateRepo(git, needs, (repo) => {
      // Only with the project's files does Git find its submodules, to look at what they pushed.
      const files = o.push && recurse[1] === "check" ? { GIT_WORK_TREE: repo.cwd } : {};
      const fixed: Entry[] = [["core.alternateRefsCommand", ":"], recurse];
      if (!trusted) {
        fixed.push(["protocol.ext.allow", "never"]);
        // A push to a folder runs the hooks of the repository there, which may be the project's too.
        if (o.push) fixed.push(["protocol.file.allow", "never"]);
      }
      const entries = [...carried.entries, ...repo.entries, ...fixed, ...last];
      return run(repo.cwd, { ...repo.env, ...files, ...signIn?.env }, entries);
    });
  };
  const done = (r: RunResult) => {
    if (okCodes.includes(r.code)) return r;
    throw failed(args, r.code, r.stderr);
  };
  const lastTry = async () => {
    const r = await attempt(null);
    const why = trusted ? null : needsTrust(r, ignored);
    if (why === null) return r;
    throw new GitError("untrusted", why, { args, exitCode: r.code, stderr: r.stderr });
  };

  if (!address) return done(await lastTry());
  // A sign-in that has to be renewed first asks GitHub too, so it only gets the time there is.
  const soon = async (asked: Promise<string | null> | undefined) =>
    asked ? within(asked, left(), late) : null;
  let token = await soon(git.github?.token());
  // A trusted project's setting is one it needs, so it's used, and then with Git's own credentials.
  const unsafe = token !== null && trusted && config ? unsafeSetting(config, lfs) : null;
  if (unsafe) token = null;
  let why: Refusal | null = null;
  let said = "";
  if (token) {
    let r = await attempt(signedIn(site, token, urls, address));
    why = refusal(r);
    if (why === "noCredential") {
      token = await soon(git.github?.renew(token));
      if (token) {
        r = await attempt(signedIn(site, token, urls, address));
        why = refusal(r);
      }
    }
    if (!why) return done(r);
    said = remoteSaid(r.stderr, token);
  }
  const r = await lastTry();
  const own = refusal(r);
  if (!own) return done(r);
  const details = { args, exitCode: r.code, stderr: r.stderr };
  if (unsafe) {
    const message = `Mythra didn't use your GitHub sign-in here, because this repository's own Git config sets ${unsafe}, which could give the sign-in away. Remove that setting and try again.`;
    throw new GitError("github-denied", message, details);
  }
  throw notLetIn(token ? why : null, parseGitHubUrl(address, site), said, details);
}

async function within<T>(asked: Promise<T>, ms: number, late: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(late()), ms);
  });
  return Promise.race([asked, limit]).finally(() => clearTimeout(timer));
}
