// A saved API key, checked when its provider is detected (M3.32, decisions/0011): one GET of the
// provider's model list, which bills nothing. A refused key (401 or 403) is the user's to replace.
// Any other answer, or none, says nothing about the key: detection goes on, and the session's own
// start decides. The key travels only in the request's headers, never in a message.

export interface KeyCheckRequest {
  url: string;
  /** The headers that carry the key, in the provider's own scheme. */
  headers: Record<string, string>;
  fetch?: typeof fetch;
  /** Default 15 s. */
  timeoutMs?: number;
}

export type KeyCheck =
  /** `body`: the model list as JSON, or null when it wasn't JSON. */
  | { result: "accepted"; body: unknown }
  | { result: "rejected"; status: number }
  | { result: "unknown" };

export async function checkApiKey(r: KeyCheckRequest): Promise<KeyCheck> {
  let res: Response;
  try {
    res = await (r.fetch ?? globalThis.fetch)(r.url, {
      headers: { accept: "application/json", ...r.headers },
      signal: AbortSignal.timeout(r.timeoutMs ?? 15_000),
    });
  } catch {
    return { result: "unknown" };
  }
  if (!res.ok) await res.body?.cancel().catch(() => {});
  if (res.status === 401 || res.status === 403) return { result: "rejected", status: res.status };
  if (!res.ok) return { result: "unknown" };
  return { result: "accepted", body: await res.json().catch(() => null) };
}
