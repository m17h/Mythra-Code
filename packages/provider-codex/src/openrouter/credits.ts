// OpenRouter's remaining credits (M3.34), from two free GETs with the key (OPENROUTER-009):
// `/key` gives the key's own spending limit (`limit`, `limit_remaining`, `limit_reset`), and
// `/credits` the account's balance (`total_credits` - `total_usage`). What's left to spend is the
// lower of the bounds that are known, named by which one it is. `/credits` answers 403 for an
// organization member's key, which says nothing about the key: its own limit then tells, and with
// none nothing does.
import type { CreditsReport } from "@mythra/provider-kit";
import { isObject } from "../wire.ts";
import type { CatalogDeps } from "./catalog.ts";

type Got = { ok: true; data: Record<string, unknown> } | { ok: false; status: number | null };

async function get(deps: CatalogDeps, path: string, key: string): Promise<Got> {
  let res: Response;
  try {
    res = await deps.fetch(`${deps.baseUrl}${path}`, {
      headers: { accept: "application/json", authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(deps.timeoutMs),
    });
  } catch {
    return { ok: false, status: null };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, status: res.status };
  }
  const json = (await res.json().catch(() => null)) as unknown;
  if (isObject(json) && isObject(json.data)) return { ok: true, data: json.data };
  return { ok: false, status: res.status };
}

const amount = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

const RESETS: readonly string[] = ["daily", "weekly", "monthly"];

/** The key's own limit, when it has one: null when it has none. */
function keyBound(data: Record<string, unknown>): CreditsReport | null {
  const left = amount(data.limit_remaining);
  const limit = amount(data.limit);
  if (limit === null || left === null) return null;
  const reset = data.limit_reset;
  return {
    remainingUsd: Math.max(0, left),
    totalUsd: Math.max(0, limit),
    bound: "key",
    ...(typeof reset === "string" && RESETS.includes(reset)
      ? { resets: reset as NonNullable<CreditsReport["resets"]> }
      : {}),
  };
}

/**
 * What's left to spend on `key`, or a throw when OpenRouter gave no number that can be trusted: a
 * refused key, no answer about the key (a balance alone could be more than its limit allows), or
 * neither a key limit nor a readable balance. Never a guess.
 * quirk: OPENROUTER-009
 */
export async function readCredits(deps: CatalogDeps, key: string): Promise<CreditsReport> {
  const [own, account] = await Promise.all([get(deps, "/key", key), get(deps, "/credits", key)]);
  if (!own.ok) {
    const refused = own.status === 401 || own.status === 403;
    throw new Error(
      refused
        ? `OpenRouter didn't accept the key (HTTP ${own.status})`
        : `OpenRouter's key details didn't load (${own.status ? `HTTP ${own.status}` : "no answer"})`,
    );
  }
  const bounds: CreditsReport[] = [];
  const limited = keyBound(own.data);
  if (limited) bounds.push(limited);
  if (account.ok) {
    const total = amount(account.data.total_credits);
    const used = amount(account.data.total_usage);
    if (total !== null && used !== null) {
      bounds.push({
        remainingUsd: Math.max(0, total - used),
        totalUsd: Math.max(0, total),
        bound: "account",
      });
    }
  }
  const lowest = bounds.sort((a, b) => a.remainingUsd - b.remainingUsd)[0];
  if (!lowest) throw new Error("OpenRouter didn't report the credits left");
  // A float's tail isn't a fact: a millionth of a dollar is finer than anything shown.
  const round = (usd: number) => Math.round(usd * 1e6) / 1e6;
  return {
    ...lowest,
    remainingUsd: round(lowest.remainingUsd),
    ...(lowest.totalUsd === undefined ? {} : { totalUsd: round(lowest.totalUsd) }),
  };
}
