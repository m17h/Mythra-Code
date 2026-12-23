// Who a repository's pull requests are asked of: GitHub, with Mythra's own sign-in; else the user's
// GitHub CLI, when Mythra isn't signed in or its account can't get at that repository.
import { type GitHubRepo, ghPullRequests, ghStatus, type PullRequests } from "@mythra/git";
import type { EngineCore } from "../engine/core.ts";
import { landWords } from "./words.ts";

export type PullTools =
  { pulls: PullRequests; via: "mythra" | "gh" } | { pulls: null; reason: string; signIn: boolean };

export async function pullTools(
  core: EngineCore,
  cwd: string,
  repo: GitHubRepo,
): Promise<PullTools> {
  const { gh } = core.ports.land;
  const hub = (await core.ports.features.github?.pullRequests?.(repo)) ?? null;
  if (hub?.state === "ready") return { pulls: hub.pulls, via: "mythra" };
  const status = await ghStatus(gh, cwd, repo.host);
  if (status.state === "ready") return { pulls: ghPullRequests(gh, cwd), via: "gh" };
  if (hub?.state === "refused") return { pulls: null, reason: hub.reason, signIn: false };
  if (hub?.canSignIn) return { pulls: null, reason: landWords.signIn, signIn: true };
  return { pulls: null, reason: status.reason, signIn: false };
}
