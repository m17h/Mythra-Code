// `git.remote` (protocol.md §6 "Remotes"): how the branch in the project folder compares with the one it
// goes to on its remote, asked of the remote now. A read: it moves no branch and writes no config.
import {
  type Git,
  type GitHubRepo,
  isGitError,
  locateHead,
  parseGitHubUrl,
  remoteDistance,
  remoteUrl,
  upstreamOf,
} from "@mythra/git";
import type { Project, ProjectId, RemoteStatus } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { EngineError, notFound } from "../engine/errors.ts";
import { loadProject } from "../engine/rows.ts";

export async function gitProject(core: EngineCore, id: ProjectId): Promise<Project> {
  const p = await loadProject(core.store, id);
  if (!p) throw notFound("project", id);
  if (p.kind !== "git") throw new EngineError("NOT_GIT", "This project isn't a Git repository.");
  return p;
}

/** The GitHub repository at a remote's URL, where Mythra signs in or on a company's own GitHub. */
export const gitHubRepoAt = (git: Git, url: string | null): GitHubRepo | null =>
  url ? parseGitHubUrl(url, git.github?.site) : null;

function pageOf(git: Git, repo: GitHubRepo): string {
  const site = git.github?.site;
  const at = site && new URL(site).host === repo.host ? site : `https://${repo.host}`;
  return `${at}/${repo.owner}/${repo.name}`;
}

/** Why a command to `remote` failed, in words. */
export function remoteProblem(err: unknown, remote: string): string {
  if (!isGitError(err)) return err instanceof Error ? err.message : String(err);
  if (err.code === "timeout") return `${remote} didn't answer in time.`;
  if (
    /Could not resolve host|Failed to connect|unable to access.*(timed out|refused)/i.test(
      err.stderr,
    )
  ) {
    return `${remote} couldn't be reached. Check your internet connection.`;
  }
  const text = err.message
    .replace(/^git \S+: /, "")
    .replace(/^(remote: )?(error|fatal): /, "")
    .trim();
  if (err.code !== "git-failed") return text;
  return `Git said: ${text.endsWith(".") ? text : `${text}.`}`;
}

export async function remoteStatus(
  core: EngineCore,
  p: { projectId: ProjectId },
): Promise<RemoteStatus> {
  const { git } = core.ports.land;
  const { path } = await gitProject(core, p.projectId);
  const { branch: ref, head } = await locateHead(git, path);
  const branch = head && ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
  const none: RemoteStatus = {
    branch,
    commit: branch ? head : null,
    remote: null,
    remoteBranch: null,
    repo: null,
    url: null,
    tip: null,
    ahead: 0,
    behind: 0,
    problem: null,
    signIn: false,
  };
  const up = await upstreamOf(git, path, branch ?? "HEAD");
  if (!up) return none;
  const repo = gitHubRepoAt(git, await remoteUrl(git, path, up.remote));
  const known: RemoteStatus = {
    ...none,
    remote: up.remote,
    remoteBranch: branch ? up.branch : null,
    repo: repo && `${repo.owner}/${repo.name}`,
    url: repo && pageOf(git, repo),
  };
  if (!branch || !head) return known;
  try {
    return { ...known, ...(await remoteDistance(git, path, { ...up, commit: head })) };
  } catch (err) {
    return {
      ...known,
      problem: remoteProblem(err, up.remote),
      signIn: isGitError(err, "github-sign-in"),
      ...(isGitError(err, "untrusted") ? { trust: true } : {}),
    };
  }
}
