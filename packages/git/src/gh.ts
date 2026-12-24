// The GitHub CLI, for pull requests when Mythra isn't signed in to GitHub itself (pulls.ts): is `gh`
// there and signed in, open a pull request, find one, change its words. It never signs in and never changes gh's or Git's config; prompts are off and
// every call has a deadline. A missing or signed-out gh is a reason to show, not an error to throw.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { GitHubRepo } from "./github-url.ts";
import { type Env, gitChildEnv } from "./run.ts";

export interface GhOptions {
  /** The program and its leading arguments; default `["gh"]` from PATH. Tests run a fake. */
  command?: readonly string[];
  env?: Env;
  timeoutMs?: number;
}

interface GhResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** `signIn`: Mythra's own sign-in to GitHub ended, and signing in again is the way on. */
export type GhErrorCode = "missing" | "timeout" | "failed" | "signIn";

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
  run(
    args: readonly string[],
    o: { cwd: string; timeoutMs?: number; input?: string },
  ): Promise<GhResult>;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT = 1024 * 1024;

/**
 * gh's environment: no prompts, colour, spinners or update checks, and nothing that points the Git it
 * runs at another repository (GIT-003).
 */
function ghEnv(base: Env): Env {
  return {
    ...gitChildEnv(base),
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
    GH_SPINNER_DISABLED: "1",
    NO_COLOR: "1",
    CLICOLOR: "0",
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
          stdio: ["pipe", "pipe", "pipe"],
        });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        const read = (into: Buffer[]) => {
          let bytes = 0;
          return (b: Buffer) => {
            if (bytes < MAX_OUTPUT) into.push(b);
            bytes += b.length;
          };
        };
        let failure: GhError | null = null;
        // Only ever the child this call spawned.
        const timer = setTimeout(
          () => {
            failure = new GhError("timeout", `gh ${args[0] ?? ""} didn't answer in time`);
            child.kill();
          },
          r.timeoutMs ?? o.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        );
        child.stdout.on("data", read(out));
        child.stderr.on("data", read(err));
        // quirk: PLATFORM-015
        child.stdin.on("error", () => {});
        child.stdin.end(r.input);
        child.on("error", (e: NodeJS.ErrnoException) => {
          // A folder that's gone is reported the same way as a program that is.
          if (e.code === "ENOENT" && !existsSync(r.cwd)) {
            failure ??= new GhError("failed", `The project folder isn't there: ${r.cwd}`);
          } else if (e.code === "ENOENT") {
            failure ??= new GhError("missing", "The GitHub CLI (gh) isn't installed.");
          } else failure ??= new GhError("failed", `Couldn't run gh: ${e.message}`);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          if (failure) reject(failure);
          else {
            const text = (parts: Buffer[]) => Buffer.concat(parts).toString("utf8");
            resolve({ code: code ?? -1, stdout: text(out), stderr: text(err) });
          }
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

export function repoArg(repo: GitHubRepo): string {
  const path = `${repo.owner}/${repo.name}`;
  return repo.host === "github.com" ? path : `${repo.host}/${path}`;
}

export function pullRequestFrom(raw: unknown): PullRequest | null {
  const p = raw as { number?: unknown; url?: unknown; state?: unknown };
  if (typeof p?.number !== "number" || typeof p.url !== "string") return null;
  const state = p.state === "MERGED" || p.state === "CLOSED" ? p.state : "OPEN";
  return { number: p.number, url: p.url, state };
}

export function ghFailed(what: string, r: GhResult): GhError {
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
  return list.length > 0 ? pullRequestFrom(list[0]) : null;
}

/** Replaces a pull request's title and body. */
export async function updatePullRequest(
  gh: Gh,
  cwd: string,
  o: { repo: GitHubRepo; number: number; title: string; body: string },
): Promise<void> {
  const args = ["pr", "edit", String(o.number), "--repo", repoArg(o.repo), "--title", o.title];
  const r = await gh.run([...args, "--body-file", "-"], { cwd, input: o.body });
  if (r.code !== 0) throw ghFailed("pr edit", r);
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
      // Not as an argument: a long commit message wouldn't fit Windows' command line (PLATFORM-006).
      "--body-file",
      "-",
    ],
    { cwd, input: o.body },
  );
  const url = /https?:\/\/\S+\/pull\/(\d+)/.exec(r.code === 0 ? r.stdout : r.stderr);
  if (url?.[1] && (r.code === 0 || /already exists/i.test(r.stderr))) {
    return { number: Number(url[1]), url: url[0], state: "OPEN", existed: r.code !== 0 };
  }
  throw ghFailed("pr create", r);
}

function firstLine(s: string): string {
  return (s.split(/\r?\n/).find((l) => l.trim() !== "") ?? "no answer").trim();
}
