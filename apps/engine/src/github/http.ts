// One request to GitHub, made once. The answer says how far it got, because a repository may exist
// after a request whose reply was lost (GIT-035). No error text comes out of here, so a token in a
// request can't end up in a log or a message.

export interface GitHubSite {
  /** Sign-in and repositories. */
  web: string;
  api: string;
}

export const GITHUB: GitHubSite = { web: "https://github.com", api: "https://api.github.com" };

export type Reply =
  | { kind: "reply"; status: number; body: Record<string, unknown> }
  /** It never got through to GitHub, so nothing happened there. */
  | { kind: "offline" }
  /** It went out, and no whole answer came back in time. */
  | { kind: "noAnswer" };

export interface Ask {
  url: string;
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  token?: string;
  /** `user:password`, instead of a token. */
  basic?: string;
  json?: Record<string, unknown>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** What a connection that was never made fails with. */
const NOT_SENT =
  /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|ENETDOWN|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT|CERT_.*|.*_CERT.*|UNABLE_TO_.*)$/;

export async function ask(o: Ask): Promise<Reply> {
  const timeout = AbortSignal.timeout(o.timeoutMs ?? 20_000);
  try {
    const res = await fetch(o.url, {
      method: o.method ?? "GET",
      headers: {
        accept: "application/json",
        "user-agent": "Mythra-Code",
        ...(o.json ? { "content-type": "application/json" } : {}),
        ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
        ...(o.basic ? { authorization: `Basic ${Buffer.from(o.basic).toString("base64")}` } : {}),
      },
      ...(o.json ? { body: JSON.stringify(o.json) } : {}),
      // A token never follows a redirect.
      redirect: "manual",
      signal: o.signal ? AbortSignal.any([o.signal, timeout]) : timeout,
    });
    const text = await res.text();
    return { kind: "reply", status: res.status, body: object(text) };
  } catch (err) {
    const code = (err as { cause?: { code?: unknown } }).cause?.code;
    return { kind: typeof code === "string" && NOT_SENT.test(code) ? "offline" : "noAnswer" };
  }
}

function object(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
