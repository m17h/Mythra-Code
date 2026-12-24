// Pull requests, whoever is asked: GitHub's REST API with Mythra's sign-in (the engine's
// `github/pulls.ts`), or the GitHub CLI when Mythra isn't signed in. Both throw a `GhError`; `timeout`
// means that it may have happened, and only a look can tell.
import {
  createPullRequest,
  findPullRequest,
  type Gh,
  GhError,
  ghFailed,
  type PullRequest,
  pullRequestFrom,
  repoArg,
  updatePullRequest,
} from "./gh.ts";
import type { GitHubRepo } from "./github-url.ts";

export type MergeMethod = "merge" | "squash" | "rebase";
const METHODS: readonly MergeMethod[] = ["merge", "squash", "rebase"];

export interface PullRequestDetail extends PullRequest {
  title: string;
  body: string;
  /** The commit GitHub would merge. */
  head: string;
  draft: boolean;
  /** Null while GitHub works it out. */
  mergeable: boolean | null;
  /** GitHub's word: `clean`, `blocked`, `behind`, `dirty`, `unstable`, `draft`, `unknown`, … */
  mergeState: string;
}

export interface MergeRules {
  /** Whether the signed-in account may merge there at all. */
  allowed: boolean;
  /** What the repository's settings allow. */
  methods: MergeMethod[];
  /** GitHub's own choice for this account: the one it used last, else the repository's. */
  preferred: MergeMethod | null;
}

export interface NewPullRequest {
  repo: GitHubRepo;
  head: string;
  base: string;
  title: string;
  body: string;
}

export interface PullRequests {
  /** The newest one from `head` into `base`, open or not. */
  find(o: { repo: GitHubRepo; head: string; base: string }): Promise<PullRequest | null>;
  view(o: { repo: GitHubRepo; number: number }): Promise<PullRequestDetail>;
  /** `existed`: there already was one, and it's this. */
  create(o: NewPullRequest): Promise<PullRequest & { existed: boolean }>;
  update(o: { repo: GitHubRepo; number: number; title: string; body: string }): Promise<void>;
  rules(repo: GitHubRepo): Promise<MergeRules>;
  /**
   * Merges it, provided it's still at `head`. Null when it did, else GitHub's reason why nothing was
   * merged. Asked once.
   */
  merge(o: {
    repo: GitHubRepo;
    number: number;
    method: MergeMethod;
    head: string;
  }): Promise<string | null>;
}

const methodOf = (v: unknown): MergeMethod | null =>
  METHODS.find((m) => m === String(v).toLowerCase()) ?? null;

/** Rules from the repository's settings, as GraphQL and `gh` name them. */
export function mergeRules(r: Record<string, unknown>, allowed: boolean): MergeRules {
  const on = {
    merge: r.mergeCommitAllowed,
    squash: r.squashMergeAllowed,
    rebase: r.rebaseMergeAllowed,
  };
  const methods = METHODS.filter((m) => on[m] === true);
  const preferred = methodOf(r.viewerDefaultMergeMethod);
  return {
    allowed,
    methods,
    preferred: preferred && methods.includes(preferred) ? preferred : null,
  };
}

/** The GitHub CLI's pull requests, with its own sign-in. */
export function ghPullRequests(gh: Gh, cwd: string): PullRequests {
  const json = async (what: string, args: string[]) => {
    const r = await gh.run(args, { cwd });
    if (r.code !== 0) throw ghFailed(what, r);
    return JSON.parse(r.stdout) as Record<string, unknown>;
  };
  return {
    find: (o) => findPullRequest(gh, cwd, o),
    create: (o) => createPullRequest(gh, cwd, o),
    update: (o) => updatePullRequest(gh, cwd, o),
    async view({ repo, number }) {
      const fields = "number,url,state,title,body,headRefOid,isDraft,mergeable,mergeStateStatus";
      const v = await json("pr view", [
        "pr",
        "view",
        String(number),
        "--repo",
        repoArg(repo),
        "--json",
        fields,
      ]);
      const pr = pullRequestFrom(v);
      if (!pr) throw new GhError("failed", "gh pr view: no pull request in the answer");
      return {
        ...pr,
        title: String(v.title ?? ""),
        body: String(v.body ?? ""),
        head: String(v.headRefOid ?? ""),
        draft: v.isDraft === true,
        mergeable:
          v.mergeable === "MERGEABLE" ? true : v.mergeable === "CONFLICTING" ? false : null,
        mergeState: String(v.mergeStateStatus ?? "unknown").toLowerCase(),
      };
    },
    async rules(repo) {
      const fields =
        "viewerPermission,viewerDefaultMergeMethod,mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed";
      const v = await json("repo view", ["repo", "view", repoArg(repo), "--json", fields]);
      return mergeRules(v, /^(ADMIN|MAINTAIN|WRITE)$/.test(String(v.viewerPermission)));
    },
    async merge({ repo, number, method, head }) {
      const r = await gh.run(
        [
          "pr",
          "merge",
          String(number),
          "--repo",
          repoArg(repo),
          `--${method}`,
          "--match-head-commit",
          head,
        ],
        { cwd },
      );
      return r.code === 0 ? null : ghFailed("pr merge", r).message;
    },
  };
}
