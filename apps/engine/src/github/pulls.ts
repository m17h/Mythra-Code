// Pull requests through GitHub's REST API, with Mythra's sign-in. Every request goes out once (a refused
// token aside, which did nothing); one that got no answer is a `timeout`, since it may have worked.
import {
  GhError,
  type GitHubRepo,
  gitHubRepo,
  mergeRules,
  type PullRequest,
  type PullRequests,
} from "@mythra/git";
import type { Ask, Reply } from "./http.ts";

export type Api = (
  o: { path: string } & Pick<Ask, "method" | "json" | "timeoutMs">,
) => Promise<Reply>;

type Json = Record<string, unknown>;
const json = (v: unknown) => (v ?? {}) as Json;
const text = (v: unknown) => (typeof v === "string" ? v : "");

/** GitHub's own sentence for why it said no. */
export function githubSaid(status: number, body: Json): string {
  const errors = Array.isArray(body.errors) ? body.errors : [];
  const first = errors.map((e) => text(json(e).message)).find((m) => m !== "");
  return (first || text(body.message) || `HTTP ${status}`).slice(0, 300);
}

/** The answer, when there is one. */
export function answered(r: Reply): Extract<Reply, { kind: "reply" }> {
  if (r.kind === "offline") {
    throw new GhError("failed", "GitHub couldn't be reached. Check your internet connection.");
  }
  if (r.kind === "noAnswer" || r.status >= 500) {
    throw new GhError("timeout", "GitHub didn't answer in time.");
  }
  return r;
}

const refused = (r: { status: number; body: Json }) =>
  new GhError("failed", `GitHub said: ${githubSaid(r.status, r.body)}`);

function pullFrom(v: unknown): PullRequest | null {
  const p = json(v);
  if (typeof p.number !== "number" || typeof p.html_url !== "string") return null;
  const merged = p.merged === true || typeof p.merged_at === "string";
  const state = merged ? "MERGED" : p.state === "closed" ? "CLOSED" : "OPEN";
  return { number: p.number, url: p.html_url, state };
}

// quirk: GIT-052
/** The API's path for `r`. Escaping leaves `..` as it is, so the names are looked at too. */
export function repoPath(r: GitHubRepo, more = ""): string {
  if (!gitHubRepo(r.host, r.owner, r.name)) {
    throw new GhError("failed", "The remote's address isn't one of a repository on GitHub.");
  }
  return `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}${more}`;
}

export function restPullRequests(api: Api): PullRequests {
  const at = repoPath;
  const get = async (path: string) => {
    const r = answered(await api({ path }));
    if (r.status !== 200) throw refused(r);
    return r.body;
  };
  const find: PullRequests["find"] = async ({ repo, head, base }) => {
    const q = new URLSearchParams({ head: `${repo.owner}:${head}`, base, state: "all" });
    q.set("per_page", "1");
    const list = (await get(at(repo, `/pulls?${q}`))) as unknown;
    return Array.isArray(list) ? pullFrom(list[0]) : null;
  };
  return {
    find,
    async view({ repo, number }) {
      const p = await get(at(repo, `/pulls/${number}`));
      const pr = pullFrom(p);
      if (!pr) throw new GhError("failed", "GitHub's answer has no pull request in it.");
      return {
        ...pr,
        title: text(p.title),
        body: text(p.body),
        head: text(json(p.head).sha),
        draft: p.draft === true,
        mergeable: typeof p.mergeable === "boolean" ? p.mergeable : null,
        mergeState: text(p.mergeable_state) || "unknown",
      };
    },
    // quirk: GIT-026
    async create({ repo, ...pr }) {
      const r = answered(
        await api({ path: at(repo, "/pulls"), method: "POST", json: pr, timeoutMs: 60_000 }),
      );
      const made = r.status === 201 ? pullFrom(r.body) : null;
      if (made) return { ...made, existed: false };
      if (r.status === 422 && /already exists/i.test(githubSaid(r.status, r.body))) {
        const open = await find({ repo, head: pr.head, base: pr.base });
        if (open?.state === "OPEN") return { ...open, existed: true };
      }
      throw refused(r);
    },
    async update({ repo, number, title, body }) {
      const path = at(repo, `/pulls/${number}`);
      const r = answered(await api({ path, method: "PATCH", json: { title, body } }));
      if (r.status !== 200) throw refused(r);
    },
    async rules(repo) {
      const { permissions, ...r } = await get(at(repo));
      // Only GraphQL knows which way GitHub's own button starts on.
      const query =
        "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){viewerDefaultMergeMethod}}";
      const variables = { owner: repo.owner, name: repo.name };
      const g = await api({ path: "/graphql", method: "POST", json: { query, variables } });
      const said = g.kind === "reply" ? json(json(g.body.data).repository) : {};
      const settings = {
        mergeCommitAllowed: r.allow_merge_commit,
        squashMergeAllowed: r.allow_squash_merge,
        rebaseMergeAllowed: r.allow_rebase_merge,
        viewerDefaultMergeMethod: said.viewerDefaultMergeMethod,
      };
      return mergeRules(settings, json(permissions).push === true);
    },
    // quirk: GIT-043
    async merge({ repo, number, method, head }) {
      const r = answered(
        await api({
          path: at(repo, `/pulls/${number}/merge`),
          method: "PUT",
          json: { merge_method: method, sha: head },
          timeoutMs: 60_000,
        }),
      );
      if (r.status === 200 && r.body.merged === true) return null;
      if (r.status === 409)
        return "The pull request got new commits since this was shown. Look again.";
      return `GitHub didn't merge it: ${githubSaid(r.status, r.body)}`;
    },
  };
}
