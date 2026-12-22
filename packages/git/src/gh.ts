// The GitHub CLI for Land's pull requests and a new project's repository: is `gh` there and signed
// in, open a pull request, find one, read its state, make a private repository. It never signs in and never changes gh's or Git's config; prompts are off and
// every call has a deadline. A missing or signed-out gh is a reason to show, not an error to throw.
import { spawn } from "node:child_process";
import type { GitHubRepo } from "./remote.ts";
import type { Env } from "./run.ts";

export interface GhOptions {
  /** The program and its leading arguments; default `["gh"]` from PATH. Tests run a fake. */
  command?: readonly string[];
  env?: Env;
  timeoutMs?: number;
}

export interface GhResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type GhErrorCode = "missing" | "timeout" | "failed";

export class GhError extends Error {
  readonly code: GhErrorCode;
  readonly stderr: string;
  constructor(code: GhErrorCode, message: string, stderr = "") {
    super(message);
    this.name = "GhError";
    this.code = code;
    this.stderr = stderr;
  }
}

export interface Gh {
  run(args: readonly string[], o: { cwd: string; timeoutMs?: number }): Promise<GhResult>;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT = 1024 * 1024;

/** gh's environment: no prompts, colour, spinners or update checks. */
function ghEnv(base: Env): Env {
  return {
    ...base,
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
    GH_SPINNER_DISABLED: "1",
    NO_COLOR: "1",
    CLICOLOR: "0",
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "Never",
  };
}

export function createGh(o: GhOptions = {}): Gh {
  const [file = "gh", ...lead] = o.command ?? ["gh"];
  const env = ghEnv(o.env ?? process.env);
  return {
    run: (args, r) =>
      new Promise((resolve, reject) => {
        const child = spawn(file, [...lead, ...args], {
          cwd: r.cwd,
          env,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        let err = "";
        let failure: GhError | null = null;
        // Only ever the child this call spawned.
        const timer = setTimeout(
          () => {
            failure = new GhError("timeout", `gh ${args[0] ?? ""} didn't answer in time`);
            child.kill();
          },
          r.timeoutMs ?? o.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        );
        child.stdout.on("data", (b: Buffer) => {
          if (out.length < MAX_OUTPUT) out += b.toString("utf8");
        });
        child.stderr.on("data", (b: Buffer) => {
          if (err.length < MAX_OUTPUT) err += b.toString("utf8");
        });
        child.on("error", (e: NodeJS.ErrnoException) => {
          failure ??=
            e.code === "ENOENT"
              ? new GhError("missing", "The GitHub CLI (gh) isn't installed.")
              : new GhError("failed", `Couldn't run gh: ${e.message}`);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          if (failure) reject(failure);
          else resolve({ code: code ?? -1, stdout: out, stderr: err });
        });
      }),
  };
}

export type GhStatus =
  { state: "ready" } | { state: "missing" | "signedOut" | "error"; reason: string };

/** Whether gh can be used on `host`. Asks gh; never signs in. */
export async function ghStatus(gh: Gh, cwd: string, host: string): Promise<GhStatus> {
  let r: GhResult;
  try {
    r = await gh.run(["auth", "status", "--hostname", host], { cwd, timeoutMs: 20_000 });
  } catch (err) {
    if (err instanceof GhError && err.code === "missing")
      return { state: "missing", reason: err.message };
    return { state: "error", reason: `gh couldn't check its sign-in: ${(err as Error).message}` };
  }
  if (r.code === 0) return { state: "ready" };
  const text = `${r.stderr}\n${r.stdout}`;
  if (/not logged in|gh auth login|no accounts? /i.test(text)) {
    return { state: "signedOut", reason: `The GitHub CLI isn't signed in to ${host}.` };
  }
  return { state: "error", reason: `gh couldn't check its sign-in: ${firstLine(text)}` };
}

export interface PullRequest {
  number: number;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
}

function repoArg(repo: GitHubRepo): string {
  const path = `${repo.owner}/${repo.name}`;
  return repo.host === "github.com" ? path : `${repo.host}/${path}`;
}

function prFrom(raw: unknown): PullRequest | null {
  const p = raw as { number?: unknown; url?: unknown; state?: unknown };
  if (typeof p?.number !== "number" || typeof p.url !== "string") return null;
  const state = p.state === "MERGED" || p.state === "CLOSED" ? p.state : "OPEN";
  return { number: p.number, url: p.url, state };
}

function ghFailed(what: string, r: GhResult): GhError {
  return new GhError("failed", `gh ${what}: ${firstLine(`${r.stderr}\n${r.stdout}`)}`, r.stderr);
}

/** The newest pull request from `head` into `base`, open or not; null when there's none. */
export async function findPullRequest(
  gh: Gh,
  cwd: string,
  o: { repo: GitHubRepo; head: string; base: string },
): Promise<PullRequest | null> {
  const r = await gh.run(
    [
      "pr",
      "list",
      "--repo",
      repoArg(o.repo),
      "--head",
      o.head,
      "--base",
      o.base,
      "--state",
      "all",
      "--limit",
      "1",
      "--json",
      "number,url,state",
    ],
    { cwd },
  );
  if (r.code !== 0) throw ghFailed("pr list", r);
  const list = JSON.parse(r.stdout || "[]") as unknown[];
  return list.length > 0 ? prFrom(list[0]) : null;
}

/** A pull request's state now. */
export async function viewPullRequest(
  gh: Gh,
  cwd: string,
  o: { repo: GitHubRepo; number: number },
): Promise<PullRequest> {
  const r = await gh.run(
    ["pr", "view", String(o.number), "--repo", repoArg(o.repo), "--json", "number,url,state"],
    { cwd },
  );
  const pr = r.code === 0 ? prFrom(JSON.parse(r.stdout)) : null;
  if (!pr) throw ghFailed("pr view", r);
  return pr;
}

// quirk: GIT-026
/**
 * Opens a pull request. `gh pr create` isn't idempotent: when one already exists for the branch,
 * gh refuses and names it, and that one is returned (`existed`). Never retried here; a call that
 * timed out may have opened one, which only `findPullRequest` can tell.
 */
export async function createPullRequest(
  gh: Gh,
  cwd: string,
  o: { repo: GitHubRepo; head: string; base: string; title: string; body: string },
): Promise<PullRequest & { existed: boolean }> {
  const r = await gh.run(
    [
      "pr",
      "create",
      "--repo",
      repoArg(o.repo),
      "--head",
      o.head,
      "--base",
      o.base,
      "--title",
      o.title,
      "--body",
      o.body,
    ],
    { cwd },
  );
  const url = /https?:\/\/\S+\/pull\/(\d+)/.exec(r.code === 0 ? r.stdout : r.stderr);
  if (url?.[1] && (r.code === 0 || /already exists/i.test(r.stderr))) {
    return { number: Number(url[1]), url: url[0], state: "OPEN", existed: r.code !== 0 };
  }
  throw ghFailed("pr create", r);
}

export type CreatedRepo =
  | { state: "created"; url: string | null; connected: boolean }
  | {
      state: "refused";
      reason: "taken" | "signedOut" | "offline" | "missing" | "other";
      text: string;
    }
  /** gh stopped without an answer after it may have asked GitHub. */
  | { state: "unsure" };

const REPO_TIMEOUT_MS = 60_000;

// quirk: GIT-035
/**
 * Makes the private repository `name` on the signed-in account, as `cwd`'s `origin`. Nothing is
 * pushed (`pushFirstCommit` does that). Called once and never retried: a call that got no answer may have made it (`unsure`). gh
 * prints the new repository's URL before it adds the remote, so a failure with a URL still made it.
 * `name` mustn't start with `-`.
 */
export async function createPrivateRepo(gh: Gh, cwd: string, name: string): Promise<CreatedRepo> {
  let r: GhResult;
  try {
    r = await gh.run(["repo", "create", name, "--private", "--source", ".", "--remote", "origin"], {
      cwd,
      timeoutMs: REPO_TIMEOUT_MS,
    });
  } catch (err) {
    if (!(err instanceof GhError)) throw err;
    if (err.code === "timeout") return { state: "unsure" };
    const reason = err.code === "missing" ? "missing" : "other";
    return { state: "refused", reason, text: err.message };
  }
  const url = /https?:\/\/\S+/.exec(r.stdout)?.[0] ?? null;
  if (r.code === 0 || url) return { state: "created", url, connected: r.code === 0 };
  const refused = (reason: "taken" | "signedOut" | "offline" | "other"): CreatedRepo => ({
    state: "refused",
    reason,
    text: firstLine(r.stderr),
  });
  if (/already exists/i.test(r.stderr)) return refused("taken");
  if (/gh auth login|HTTP 401/i.test(r.stderr)) return refused("signedOut");
  // Never got through to GitHub.
  if (/error connecting|dial tcp|no such host|connection refused/i.test(r.stderr)) {
    return refused("offline");
  }
  // The connection broke, or a gateway gave up, after the request may have gone out.
  if (/\bEOF\b|timeout|connection reset|forcibly closed|HTTP 5\d\d/i.test(r.stderr)) {
    return { state: "unsure" };
  }
  return refused("other");
}

function firstLine(s: string): string {
  return (s.split(/\r?\n/).find((l) => l.trim() !== "") ?? "no answer").trim();
}
