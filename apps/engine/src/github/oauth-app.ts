// Mythra's own GitHub OAuth App (decisions/0017, 7): its client ID and secret, which are never in this
// repository. A build has them inside (desktop.mjs reads them with this and puts them in the engine
// bundle); an engine run from source reads them when it starts. No message in here repeats a value, or
// any piece of the file.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface OAuthApp {
  clientId: string;
  /** Anyone with the app could dig it out of a build. Still never logged or committed. */
  clientSecret: string;
}

const oauthAppFile = () => join(homedir(), ".mythra-dev", "github-oauth.json");

const usable = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return /^[\w.-]{1,200}$/.test(s) ? s : null;
};

/** From `MYTHRA_GITHUB_CLIENT_ID` and `MYTHRA_GITHUB_CLIENT_SECRET`, else the file; or why there's none. */
export function readOAuthApp(
  env: NodeJS.ProcessEnv = process.env,
  file = oauthAppFile(),
): { app: OAuthApp; problem: null } | { app: null; problem: string } {
  let clientId = usable(env.MYTHRA_GITHUB_CLIENT_ID);
  let clientSecret = usable(env.MYTHRA_GITHUB_CLIENT_SECRET);
  if (!clientId || !clientSecret) {
    let text: string;
    try {
      text = readFileSync(file, "utf8").replace(/^﻿/, "");
    } catch {
      return { app: null, problem: `there's no ${file}` };
    }
    try {
      const kept = JSON.parse(text) as Record<string, unknown> | null;
      clientId ??= usable(kept?.clientId);
      clientSecret ??= usable(kept?.clientSecret);
    } catch {
      // JSON.parse's own message would quote the file.
      return { app: null, problem: `${file} isn't valid JSON` };
    }
  }
  if (!clientId) return { app: null, problem: `${file} has no usable "clientId"` };
  if (!clientSecret) return { app: null, problem: `${file} has no usable "clientSecret"` };
  return { app: { clientId, clientSecret }, problem: null };
}
