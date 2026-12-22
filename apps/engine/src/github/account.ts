// The GitHub account Mythra is signed in to: who it is, how it's kept in the OS keychain, and the
// name and email its commits get.
import type { GitIdentity } from "@mythra/git";
import { ask } from "./http.ts";
import type { Tokens } from "./tokens.ts";

export interface Account {
  id: number;
  login: string;
  name: string | null;
}

/** What the one keychain entry holds, and nothing else does: both tokens, so they change together. */
export interface SignIn extends Tokens {
  account: Account;
}

export function encodeSignIn(s: SignIn): string {
  return JSON.stringify({ v: 1, kind: "github", ...s });
}

/** Null when the entry holds nothing usable (absent, or written by something else). */
export function decodeSignIn(raw: string | null): SignIn | null {
  if (raw === null) return null;
  try {
    const d = JSON.parse(raw) as Record<string, unknown>;
    const account = accountFrom(d.account);
    if (d.v !== 1 || d.kind !== "github" || typeof d.token !== "string" || !account) return null;
    return {
      token: d.token,
      expiresAt: typeof d.expiresAt === "number" ? d.expiresAt : null,
      refreshToken: typeof d.refreshToken === "string" ? d.refreshToken : null,
      refreshExpiresAt: typeof d.refreshExpiresAt === "number" ? d.refreshExpiresAt : null,
      account,
    };
  } catch {
    return null;
  }
}

function accountFrom(v: unknown): Account | null {
  const a = (v ?? {}) as Record<string, unknown>;
  if (typeof a.id !== "number" || typeof a.login !== "string") return null;
  if (!/^[\w-]{1,100}$/.test(a.login)) return null;
  const name = typeof a.name === "string" ? a.name.trim() : "";
  return { id: a.id, login: a.login, name: name || null };
}

export type WhoReply =
  | { kind: "account"; account: Account }
  /** GitHub doesn't take the token (any more). */
  | { kind: "rejected" }
  | { kind: "unknown" };

export async function whoAmI(api: string, token: string): Promise<WhoReply> {
  const r = await ask({ url: `${api}/user`, token });
  if (r.kind !== "reply") return { kind: "unknown" };
  if (r.status === 401) return { kind: "rejected" };
  const account = r.status === 200 ? accountFrom(r.body) : null;
  return account ? { kind: "account", account } : { kind: "unknown" };
}

/**
 * The name and email for commits: the account's public name, and its GitHub no-reply address, never
 * the user's own. Git drops `<`, `>` and line breaks, and refuses a name that's only punctuation.
 */
export function identityOf(a: Account): GitIdentity {
  const name = (a.name ?? "").replace(/[\p{Cc}<>]/gu, "").trim();
  return {
    name: /[\p{L}\p{N}]/u.test(name) ? name : a.login,
    email: `${a.id}+${a.login}@users.noreply.github.com`,
  };
}
