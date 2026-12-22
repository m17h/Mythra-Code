// Getting, renewing and ending Mythra's token at GitHub, with the OAuth App's ID and secret.
import { ask, type GitHubSite } from "./http.ts";
import type { OAuthApp } from "./oauth-app.ts";

export interface Tokens {
  token: string;
  /** Milliseconds since 1970; null for a token that doesn't expire. */
  expiresAt: number | null;
  refreshToken: string | null;
  /** When the refresh token ends, or null when GitHub didn't say. */
  refreshExpiresAt: number | null;
}

export type TokenReply =
  | { kind: "tokens"; tokens: Tokens }
  /** `error` is GitHub's word for it (`bad_refresh_token`), never free text. */
  | { kind: "refused"; error: string }
  | { kind: "offline" };

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

const until = (seconds: unknown): number | null =>
  typeof seconds === "number" ? Date.now() + seconds * 1000 : null;

/** GitHub's word for an error, when it looks like one. */
export const errorWord = (v: unknown): string | null =>
  typeof v === "string" && /^[a-z_]{1,60}$/.test(v) ? v : null;

async function askForTokens(
  site: GitHubSite,
  app: OAuthApp,
  what: Record<string, string>,
): Promise<TokenReply> {
  const r = await ask({
    url: `${site.web}/login/oauth/access_token`,
    method: "POST",
    json: { client_id: app.clientId, client_secret: app.clientSecret, ...what },
  });
  if (r.kind !== "reply" || r.status >= 500) return { kind: "offline" };
  const token = text(r.body.access_token);
  if (!token) return { kind: "refused", error: errorWord(r.body.error) ?? `HTTP ${r.status}` };
  return {
    kind: "tokens",
    tokens: {
      token,
      expiresAt: until(r.body.expires_in),
      refreshToken: text(r.body.refresh_token),
      refreshExpiresAt: until(r.body.refresh_token_expires_in),
    },
  };
}

/** What GitHub gave the browser, and what proves that Mythra asked for it (PKCE). */
export interface Grant {
  code: string;
  verifier: string;
  redirectUri: string;
}

/** The tokens for a code, which GitHub takes once. */
export const exchangeCode = (site: GitHubSite, app: OAuthApp, g: Grant): Promise<TokenReply> =>
  askForTokens(site, app, {
    code: g.code,
    redirect_uri: g.redirectUri,
    code_verifier: g.verifier,
  });

// quirk: GIT-038
/**
 * New tokens for a refresh token, which GitHub takes only once. Asked once: after a lost answer the
 * old one may be used up, and the next try finds out (`bad_refresh_token`).
 */
export const refreshTokens = (
  site: GitHubSite,
  app: OAuthApp,
  refreshToken: string,
): Promise<TokenReply> =>
  askForTokens(site, app, { grant_type: "refresh_token", refresh_token: refreshToken });

/** Asks GitHub, once, to end this one token. Whether it did changes nothing here. */
export async function revokeToken(site: GitHubSite, app: OAuthApp, token: string): Promise<void> {
  await ask({
    url: `${site.api}/applications/${app.clientId}/token`,
    method: "DELETE",
    basic: `${app.clientId}:${app.clientSecret}`,
    json: { access_token: token },
  });
}
