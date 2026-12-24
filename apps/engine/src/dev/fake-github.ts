// A stand-in for GitHub on this computer, for the UI dev harness and the sign-in's tests: the page
// that asks the user and sends the browser back, the token endpoint (which checks the app, the code and
// PKCE), the API calls Mythra makes (fake-github-api.ts has those about repositories), and Git over
// HTTP (Git's own `http-backend`) that lets nobody in without the token. `browse` is the user's browser.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { createGit } from "@mythra/git";
import type { GitHubSite } from "../github/http.ts";
import type { OAuthApp } from "../github/oauth-app.ts";
import { FakeLfs, FakeRepositories } from "./fake-github-api.ts";

export interface FakeGitHub {
  site: GitHubSite;
  app: OAuthApp;
  /** What the user answers on the page. */
  user: "approve" | "deny";
  /** The user's browser opens the page: where GitHub sends it, without going there. */
  authorize(url: string): Promise<string>;
  /** The same, and goes there: what the browser then shows. */
  browse(url: string): Promise<string>;
  /** Whether tokens end after 8 hours and come with a refresh token, as new OAuth Apps' do. */
  expiring: boolean;
  /** How the next `POST /user/repos` goes wrong. */
  repos: "ok" | "exists" | "drop";
  /** Tokens it takes, newest last. Emptying it revokes them all. */
  tokens: string[];
  /** The refresh tokens it takes, each once. */
  refresh: string[];
  /** Every request as `METHOD /path`, in order. */
  requests: string[];
  /** The bare repository `name` (the account's own) or `owner/name`. */
  repoDir(name: string): string;
  /** Makes the bare repository `owner/name`, as if it had been on GitHub all along. */
  addRepo(name: string, o?: { private?: boolean; description?: string }): Promise<string>;
  repositories: FakeRepositories;
  lfs: FakeLfs;
  /** Whether the account may only read: every push is refused, as GitHub does it. */
  denyPush: boolean;
  /** Runs before each answer to Git, which waits for it. */
  hold: (() => Promise<void>) | null;
  close(): Promise<void>;
}

export const FAKE_ACCOUNT = { id: 4242, login: "sam-rivera", name: "Sam Rivera" };

export async function fakeGitHub(dir: string): Promise<FakeGitHub> {
  const root = join(dir, "repos");
  mkdirSync(root, { recursive: true });
  let minted = 0;
  let given = 0;
  /** The codes that weren't used yet, each with what the token request has to match. */
  const codes = new Map<string, { redirectUri: string; challenge: string }>();
  const server = createServer((req, res) => {
    void answer(req, res).catch(() => res.destroy());
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const web = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const hub: FakeGitHub = {
    site: { web, api: `${web}/api` },
    app: { clientId: "fake-client-id", clientSecret: "fake-client-secret" },
    user: "approve",
    async authorize(url) {
      const res = await fetch(url, { redirect: "manual" });
      const to = res.headers.get("location");
      if (!to) throw new Error(`GitHub's page said: ${await res.text()}`);
      return to;
    },
    browse: async (url) => (await fetch(await hub.authorize(url))).text(),
    expiring: true,
    repos: "ok",
    tokens: [],
    refresh: [],
    requests: [],
    repoDir: (name) =>
      join(root, `${name.includes("/") ? name : `${FAKE_ACCOUNT.login}/${name}`}.git`),
    async addRepo(name, o = {}) {
      const dir = hub.repoDir(name);
      mkdirSync(dir, { recursive: true });
      await createGit().run(["init", "--bare", "--quiet", "--initial-branch=main"], { cwd: dir });
      appendFileSync(join(dir, "config"), "[http]\n\treceivepack = true\n");
      const shown = { private: o.private ?? true, description: o.description ?? null, push: true };
      hub.repositories.repos.set(name, shown);
      return dir;
    },
    repositories: new FakeRepositories(web, (name) => hub.repoDir(name)),
    lfs: new FakeLfs(),
    denyPush: false,
    hold: null,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };

  function mint(): Record<string, unknown> {
    minted += 1;
    const token = `gho_fake${minted}secret`;
    hub.tokens = [token];
    if (!hub.expiring) return { access_token: token, token_type: "bearer", scope: "repo" };
    const refresh = `ghr_fake${minted}secret`;
    hub.refresh.push(refresh);
    return {
      access_token: token,
      token_type: "bearer",
      scope: "repo",
      expires_in: 28_800,
      refresh_token: refresh,
      refresh_token_expires_in: 15_897_600,
    };
  }

  function tokenReply(body: Record<string, unknown>): Record<string, unknown> {
    const { clientId, clientSecret } = hub.app;
    if (body.client_id !== clientId || body.client_secret !== clientSecret) {
      return { error: "incorrect_client_credentials" };
    }
    if (body.grant_type === "refresh_token") {
      const at = hub.refresh.indexOf(String(body.refresh_token));
      if (at < 0) return { error: "bad_refresh_token" };
      hub.refresh.splice(at, 1);
      return mint();
    }
    const code = codes.get(String(body.code));
    codes.delete(String(body.code));
    const proof = createHash("sha256").update(String(body.code_verifier)).digest("base64url");
    if (!code || proof !== code.challenge) return { error: "bad_verification_code" };
    if (body.redirect_uri !== code.redirectUri) return { error: "redirect_uri_mismatch" };
    return mint();
  }

  async function answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", web);
    hub.requests.push(`${req.method} ${url.pathname}`);
    const raw = await read(req);
    const send = (status: number, body: unknown, headers: OutgoingHttpHeaders = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const json = () => JSON.parse(raw.toString("utf8") || "{}") as Record<string, unknown>;

    if (url.pathname === "/login/oauth/authorize") {
      const q = url.searchParams;
      const back = q.get("redirect_uri") ?? "";
      const challenge = q.get("code_challenge") ?? "";
      // Registered as `http://127.0.0.1/callback`; the port is the app's to choose (GIT-037).
      const known = /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(back);
      const pkce = q.get("code_challenge_method") === "S256" && challenge.length === 43;
      if (!known || !pkce || q.get("client_id") !== hub.app.clientId) return send(400, "refused");
      const to = new URL(back);
      to.searchParams.set("state", q.get("state") ?? "");
      if (hub.user === "deny") to.searchParams.set("error", "access_denied");
      else {
        given += 1;
        codes.set(`fakecode${given}`, { redirectUri: back, challenge });
        to.searchParams.set("code", `fakecode${given}`);
      }
      return send(302, "", { location: to.href });
    }
    if (url.pathname === "/login/oauth/access_token") return send(200, tokenReply(json()));
    if (url.pathname === `/api/applications/${hub.app.clientId}/token`) {
      const basic = Buffer.from(`${hub.app.clientId}:${hub.app.clientSecret}`).toString("base64");
      if (req.headers.authorization !== `Basic ${basic}`) return send(401, {});
      hub.tokens = hub.tokens.filter((t) => t !== json().access_token);
      return void res.writeHead(204).end();
    }
    if (url.pathname.startsWith("/api/")) {
      const token = (req.headers.authorization ?? "").replace("Bearer ", "");
      if (!hub.tokens.includes(token)) return send(401, { message: "Bad credentials" });
      if (url.pathname === "/api/user") {
        return send(200, { ...FAKE_ACCOUNT, email: "sam.private@example.com" });
      }
      if (url.pathname !== "/api/user/repos" || req.method === "GET") {
        const said = await hub.repositories.answer(req.method ?? "GET", url, json());
        return said ? send(said.status, said.body) : void res.destroy();
      }
      const name = String(json().name);
      if (hub.repos === "exists") {
        const errors = [{ field: "name", message: "name already exists on this account" }];
        return send(422, { message: "Repository creation failed.", errors });
      }
      const isPrivate = json().private === true;
      await hub.addRepo(`${FAKE_ACCOUNT.login}/${name}`, { private: isPrivate });
      if (hub.repos === "drop") return void res.destroy();
      return send(201, { full_name: `${FAKE_ACCOUNT.login}/${name}`, private: isPrivate });
    }

    const basic = Buffer.from((req.headers.authorization ?? "").replace("Basic ", ""), "base64");
    const password = basic.toString("utf8").split(":").slice(1).join(":");
    if (!hub.tokens.includes(password)) {
      return send(401, "", { "www-authenticate": 'Basic realm="GitHub"' });
    }
    const lfs = /^(.*\/info\/lfs)\/(.+)$/.exec(url.pathname);
    if (lfs?.[1] && lfs[2]) {
      const auth = req.headers.authorization ?? "";
      const said = hub.lfs.answer(req.method ?? "GET", web + lfs[1], lfs[2], raw, auth);
      if (Buffer.isBuffer(said)) return void res.end(said);
      return send(said.status, said.body, { "content-type": "application/vnd.git-lfs+json" });
    }
    if (hub.denyPush && url.search.includes("git-receive-pack")) {
      return send(403, "Write access to repository not granted.", { "content-type": "text/plain" });
    }
    await hub.hold?.();
    await backend(req, url, raw, res);
  }

  /**
   * Git's answer to the first question of a fetch: what it can do, the same for every repository here.
   * Answering takes two processes, so it's kept.
   */
  let abilities: { headers: Record<string, string>; body: Buffer } | null = null;

  /** Runs Git's CGI program for one request. */
  async function backend(
    req: IncomingMessage,
    url: URL,
    body: Buffer,
    res: ServerResponse,
  ): Promise<void> {
    const asksAbilities =
      url.search === "?service=git-upload-pack" && req.headers["git-protocol"] === "version=2";
    if (asksAbilities && abilities && existsSync(join(root, url.pathname, "..", ".."))) {
      res.writeHead(200, abilities.headers);
      return void res.end(abilities.body);
    }
    const child = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        REMOTE_USER: FAKE_ACCOUNT.login,
        REQUEST_METHOD: req.method ?? "GET",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        CONTENT_LENGTH: String(body.length),
        GIT_PROTOCOL: String(req.headers["git-protocol"] ?? ""),
        ...(req.headers["content-encoding"]
          ? { HTTP_CONTENT_ENCODING: String(req.headers["content-encoding"]) }
          : {}),
      },
    });
    child.stdin.on("error", () => {});
    child.stdin.end(body);
    const out: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.resume();
    await new Promise((done, fail) => child.on("close", done).on("error", fail));
    const all = Buffer.concat(out);
    const end = all.indexOf("\r\n\r\n");
    const headers: Record<string, string> = {};
    for (const line of all.subarray(0, end).toString("utf8").split("\r\n")) {
      const colon = line.indexOf(":");
      if (colon > 0) headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
    }
    const { status, ...rest } = headers;
    const answer = all.subarray(end + 4);
    if (asksAbilities && !status) abilities = { headers: rest, body: answer };
    res.writeHead(Number.parseInt(status ?? "200", 10), rest);
    res.end(answer);
  }

  return hub;
}

async function read(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts);
}
