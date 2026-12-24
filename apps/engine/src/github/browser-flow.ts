// Signing in to GitHub in the user's own browser (RFC 8252 with PKCE): opens GitHub's page, and waits
// on a port of this computer for the browser to come back with a code. The listener is on 127.0.0.1
// only, takes one callback, the one with this sign-in's `state`, and is gone after it, on Cancel, or
// when the time is up.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { errorWord, type Grant } from "./tokens.ts";

// quirk: GIT-040
/**
 * Private repositories, pushes and pull requests take `repo`; GitHub has nothing smaller for an OAuth
 * App. Without `workflow` it refuses every push that changes a file in `.github/workflows`. The
 * account's id, login and name are public, so the identity for commits needs no scope.
 */
const SCOPE = "repo workflow";

const LIMIT_MS = 5 * 60_000;

export interface BrowserSignIn {
  /** GitHub, `https://github.com`. */
  web: string;
  clientId: string;
  signal: AbortSignal;
  limitMs?: number | undefined;
  /** Shows the page in the user's browser. */
  open(url: string): Promise<void>;
  /** Turns the code into a sign-in; gives why that didn't work, or null. Mustn't throw. */
  complete(grant: Grant): Promise<string | null>;
}

const secret = () => randomBytes(32).toString("base64url");
const sha256 = (s: string) => createHash("sha256").update(s).digest();

// quirk: GIT-037
/** Runs one sign-in to its end: null when it worked or was cancelled, else why it didn't. */
export async function browserSignIn(o: BrowserSignIn): Promise<string | null> {
  const state = secret();
  const verifier = secret();
  // Not imported: that would load undici with it, at every start (bootstrap/http.ts).
  const server = process.getBuiltinModule("node:http").createServer();
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, done);
  });
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const redirectUri = `http://${host}/callback`;
  const page = new URL(`${o.web}/login/oauth/authorize`);
  page.search = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: redirectUri,
    scope: SCOPE,
    state,
    code_challenge: sha256(verifier).toString("base64url"),
    code_challenge_method: "S256",
  }).toString();

  async function finish(query: URLSearchParams, res: ServerResponse): Promise<string | null> {
    const code = query.get("code");
    const error = errorWord(query.get("error"));
    let problem: string | null;
    if (code) problem = await o.complete({ code, verifier, redirectUri });
    else if (error === "access_denied") problem = "The sign-in was cancelled on GitHub.";
    else problem = `GitHub refused the sign-in (${error ?? "it gave no reason"}).`;
    // The browser gets its answer before the listener goes.
    await new Promise<void>((sent) => {
      res.once("close", sent);
      if (res.destroyed) return sent();
      answer(res, 200, problem === null ? SIGNED_IN : ["Signing in didn't work", problem]);
    });
    return problem;
  }

  let timer: NodeJS.Timeout | undefined;
  let cancel = () => {};
  try {
    return await new Promise<string | null>((end) => {
      cancel = () => end(null);
      o.signal.addEventListener("abort", cancel);
      if (o.signal.aborted) return cancel();
      timer = setTimeout(
        () => end("The sign-in wasn't finished in time. Sign in again."),
        o.limitMs ?? LIMIT_MS,
      );
      let taken = false;
      server.on("request", (req, res) => {
        const query = callback(req, host, state);
        if (!query || taken) return answer(res, 400, NOT_THIS_ONE);
        taken = true;
        clearTimeout(timer);
        // Nothing can connect from here on; this request still gets its answer.
        server.close();
        void finish(query, res).then(end);
      });
      o.open(page.href).catch(() => end("Your browser couldn't be opened."));
    });
  } finally {
    clearTimeout(timer);
    o.signal.removeEventListener("abort", cancel);
    server.close();
    server.closeAllConnections();
  }
}

/** The callback's parameters, when the request is this sign-in's. */
function callback(req: IncomingMessage, host: string, state: string): URLSearchParams | null {
  // A web page whose own name points at this computer comes with another Host.
  if (req.method !== "GET" || req.headers.host !== host) return null;
  const at = `http://${host}${req.url ?? "/"}`;
  const url = URL.canParse(at) ? new URL(at) : null;
  if (url?.pathname !== "/callback") return null;
  const given = sha256(url.searchParams.get("state") ?? "");
  return timingSafeEqual(given, sha256(state)) ? url.searchParams : null;
}

type Said = readonly [title: string, text: string];
const SIGNED_IN: Said = ["You're signed in to Mythra Code", "You can close this tab."];
const NOT_THIS_ONE: Said = [
  "Mythra Code isn't waiting for this sign-in",
  "Start again in Mythra Code.",
];

const STYLE =
  ":root{color-scheme:light dark}" +
  "body{font:16px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;" +
  "text-align:center}h1{font-size:22px;margin:0 0 4px}p{margin:0;opacity:.75}";

function answer(res: ServerResponse, status: number, [title, text]: Said): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    connection: "close",
  });
  res.end(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>` +
      `<style>${STYLE}</style><h1>${title}</h1><p>${text}</p></html>`,
  );
}
