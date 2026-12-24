// The part of the stand-in GitHub (fake-github.ts) that knows repositories and pull requests: the REST
// calls Mythra makes about them, on the same bare repositories Git pushes to, merges included. And Git
// LFS's own API, which keeps the files in memory.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createGit, type Git, isGitError } from "@mythra/git";

export interface FakePull {
  repo: string;
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  state: "open" | "closed";
  merged: boolean;
  /** What GitHub says about merging it (`blocked`, `unstable`); worked out from Git when absent. */
  mergeState?: string;
}

export interface FakeRepo {
  private: boolean;
  description: string | null;
  /** Whether the account can push there. */
  push: boolean;
}

type Json = Record<string, unknown>;
interface Answer {
  status: number;
  body: unknown;
}
const no = (status: number, message: string): Answer => ({ status, body: { message } });

export class FakeRepositories {
  /** `owner/name`, last pushed first. */
  readonly repos = new Map<string, FakeRepo>();
  readonly pulls: FakePull[] = [];
  /** The next merge happens, and its answer is lost. */
  dropMerge = false;
  readonly #web: string;
  readonly #dir: (repo: string) => string;
  readonly #git: Git = createGit();
  /** What merging two commits gives, which never changes: every look at a pull request asks. */
  readonly #merged = new Map<string, Promise<string | null>>();

  constructor(web: string, dir: (repo: string) => string) {
    this.#web = web;
    this.#dir = dir;
  }

  /** Answers a request for `/repos/…`, `/user/repos` or `/graphql`; null for any other, or a lost answer. */
  async answer(method: string, url: URL, body: Json): Promise<Answer | null> {
    const path = url.pathname.replace(/^\/api/, "");
    if (path === "/user/repos" && method === "GET") {
      const list = [...this.repos].map(([full_name, r]) => ({ full_name, ...r }));
      const page = Number(url.searchParams.get("page") ?? 1) - 1;
      return { status: 200, body: list.slice(page * 100, page * 100 + 100) };
    }
    if (path === "/graphql") {
      const repository = { viewerDefaultMergeMethod: "SQUASH" };
      return { status: 200, body: { data: { repository } } };
    }
    const m = /^\/repos\/([^/]+\/[^/]+)(?:\/pulls(?:\/(\d+)(\/merge)?)?)?$/.exec(path);
    const name = m?.[1] ?? "";
    const repo = this.repos.get(name);
    if (!m) return null;
    if (!repo) return no(404, "Not Found");
    if (!path.includes("/pulls")) {
      const permissions = { pull: true, push: repo.push };
      const allowed = { allow_merge_commit: true, allow_squash_merge: true };
      return {
        status: 200,
        body: { full_name: name, private: repo.private, permissions, ...allowed },
      };
    }
    if (!m[2]) return method === "POST" ? this.#open(name, body) : this.#list(name, url);
    const pr = this.pulls.find((p) => p.repo === name && String(p.number) === m[2]);
    if (!pr) return no(404, "Not Found");
    if (m[3]) return this.#merge(pr, body);
    if (method === "PATCH") Object.assign(pr, { title: body.title, body: body.body });
    return { status: 200, body: await this.#show(pr) };
  }

  async #list(repo: string, url: URL): Promise<Answer> {
    const q = url.searchParams;
    const mine = this.pulls.filter(
      (p) =>
        p.repo === repo &&
        `${repo.split("/")[0]}:${p.head}` === q.get("head") &&
        p.base === q.get("base"),
    );
    const newest = mine.reverse().slice(0, Number(q.get("per_page")));
    return { status: 200, body: await Promise.all(newest.map((p) => this.#show(p))) };
  }

  async #open(repo: string, b: Json): Promise<Answer> {
    const [head, base] = [String(b.head), String(b.base)];
    const same = this.pulls.some(
      (p) => p.repo === repo && p.head === head && p.base === base && p.state === "open",
    );
    if (same) {
      const message = `A pull request already exists for ${repo.split("/")[0]}:${head}.`;
      return { status: 422, body: { message: "Validation Failed", errors: [{ message }] } };
    }
    if (!(await this.#tip(repo, head))) return no(422, "Validation Failed");
    const pr: FakePull = {
      repo,
      number: this.pulls.filter((p) => p.repo === repo).length + 1,
      title: String(b.title),
      body: String(b.body),
      head,
      base,
      state: "open",
      merged: false,
    };
    this.pulls.push(pr);
    return { status: 201, body: await this.#show(pr) };
  }

  async #show(p: FakePull) {
    const [sha, base] = [await this.#tip(p.repo, p.head), await this.#tip(p.repo, p.base)];
    const clean = Boolean(sha && base && (await this.#mergedTree(p.repo, base, sha)));
    return {
      number: p.number,
      html_url: `${this.#web}/${p.repo}/pull/${p.number}`,
      state: p.state,
      merged: p.merged,
      merged_at: p.merged ? "2026-12-23T12:00:00Z" : null,
      title: p.title,
      // As GitHub does.
      body: p.body.replaceAll("\n", "\r\n"),
      draft: false,
      head: { sha: sha ?? "" },
      mergeable: p.state === "open" ? clean : null,
      mergeable_state: p.mergeState ?? (clean ? "clean" : "dirty"),
    };
  }

  /** Merges in the bare repository, as GitHub does. */
  async #merge(p: FakePull, b: Json): Promise<Answer | null> {
    if (p.state !== "open" || p.mergeState === "blocked")
      return no(405, "Pull Request is not mergeable");
    const cwd = this.#dir(p.repo);
    const [head, base] = [await this.#tip(p.repo, p.head), await this.#tip(p.repo, p.base)];
    if (!head || !base) return no(404, "Not Found");
    if (b.sha !== head) return no(409, "Head branch was modified. Review and try the merge again.");
    const tree = await this.#mergedTree(p.repo, base, head);
    if (!tree) return no(405, "Pull Request is not mergeable");
    const who = { name: "GitHub", email: "noreply@github.example" };
    const parents = b.merge_method === "squash" ? [base] : [base, head];
    const commit = await this.#git.text(
      [
        "commit-tree",
        tree,
        ...parents.flatMap((c) => ["-p", c]),
        "-m",
        `${p.title} (#${p.number})`,
      ],
      {
        cwd,
        env: {
          GIT_AUTHOR_NAME: who.name,
          GIT_AUTHOR_EMAIL: who.email,
          GIT_COMMITTER_NAME: who.name,
          GIT_COMMITTER_EMAIL: who.email,
        },
      },
    );
    await this.#git.run(["update-ref", `refs/heads/${p.base}`, commit, base], { cwd });
    p.state = "closed";
    p.merged = true;
    if (this.dropMerge) {
      this.dropMerge = false;
      return null;
    }
    return { status: 200, body: { merged: true, sha: commit } };
  }

  async #tip(repo: string, branch: string): Promise<string | null> {
    const cwd = this.#dir(repo);
    if (!existsSync(cwd)) return null;
    // Pushes write a file per branch; only a packed one needs Git to find it.
    const file = join(cwd, "refs", "heads", branch);
    if (existsSync(file)) return readFileSync(file, "utf8").trim();
    const args = ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`];
    const r = await this.#git.run(args, { cwd, okCodes: [0, 1] });
    return r.code === 0 ? r.stdout.toString("utf8").trim() : null;
  }

  #mergedTree(repo: string, base: string, head: string): Promise<string | null> {
    const key = `${repo} ${base} ${head}`;
    const tree = this.#merged.get(key) ?? this.#mergeTree(this.#dir(repo), base, head);
    this.#merged.set(key, tree);
    return tree;
  }

  async #mergeTree(cwd: string, base: string, head: string): Promise<string | null> {
    return this.#git
      .text(["merge-tree", "--write-tree", base, head], { cwd })
      .then((out) => out.split("\n")[0] ?? null)
      .catch((err) => {
        if (isGitError(err)) return null;
        throw err;
      });
  }
}

/** Git LFS's batch API and its files, by object id. */
export class FakeLfs {
  readonly files = new Map<string, Buffer>();

  /** Answers `…/info/lfs/…`; `at` is that address. */
  answer(method: string, at: string, rest: string, raw: Buffer, auth: string): Answer | Buffer {
    const oid = /^files\/([0-9a-f]{64})$/.exec(rest)?.[1];
    if (oid && method === "PUT") {
      this.files.set(oid, raw);
      return { status: 200, body: {} };
    }
    if (oid) return this.files.get(oid) ?? no(404, "Not Found");
    // As GitHub does; without an answer, Git LFS turns this off in the repository's config.
    if (rest === "locks/verify") return { status: 200, body: { ours: [], theirs: [] } };
    if (rest !== "objects/batch") return no(404, "Not Found");
    const ask = JSON.parse(raw.toString("utf8")) as {
      operation: "upload" | "download";
      objects: { oid: string; size: number }[];
    };
    const objects = ask.objects.map((o) => {
      const has = this.files.has(o.oid);
      const action = { href: `${at}/files/${o.oid}`, header: { authorization: auth } };
      if (ask.operation === "upload")
        return { ...o, ...(has ? {} : { actions: { upload: action } }) };
      return has
        ? { ...o, actions: { download: action } }
        : { ...o, error: { code: 404, message: "Object does not exist" } };
    });
    return { status: 200, body: { transfer: "basic", objects } };
  }
}
