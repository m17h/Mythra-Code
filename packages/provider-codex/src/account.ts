// Who pays: Codex's `account/read`, the thread's native model provider, and rate-limit windows.
import { createHash } from "node:crypto";
import type { AuthSource } from "@mythra/protocol";
import { type LimitsReport, ProviderError, windowName } from "@mythra/provider-kit";
import { chatgptLabel } from "./plan.ts";
import { isObject, type JsonObject, str } from "./wire.ts";

export type CodexMode = "shared" | "isolated";
/** The billing a profile was set up for. Shared mode is always `subscription` (CODEX-003). */
export type CodexBilling = "subscription" | "apiKey";

export interface AccountInfo {
  /** Null when Codex reports no account: signed out. */
  auth: AuthSource | null;
  type: string | null;
  planType: string | null;
  /** The ChatGPT sign-in's address, shown to the user only (M3.38). Never logged. */
  email?: string;
}

const short = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** Maps an `account/read` result. The fingerprint never carries the email itself. */
export function accountFromRead(result: unknown): AccountInfo {
  const r = isObject(result) ? result : {};
  const acc = isObject(r.account) ? r.account : null;
  if (!acc) return { auth: null, type: null, planType: null };
  const type = str(acc.type) ?? "unknown";
  const plan = str(acc.planType) ?? null;
  const routing = isObject(r.workspaceRouting) ? r.workspaceRouting : {};
  const who = str(routing.chatgptAccountId) ?? str(acc.email) ?? str(r.userId) ?? "";
  switch (type) {
    case "chatgpt":
      return {
        type,
        planType: plan,
        ...(str(acc.email)?.includes("@") ? { email: str(acc.email) as string } : {}),
        auth: {
          billing: "subscription",
          // Its plan by name, never Codex's id ("prolite"). quirk: CODEX-077
          label: chatgptLabel(plan),
          fingerprint: `codex:chatgpt:${short(who)}`,
        },
      };
    case "apiKey":
      return {
        type,
        planType: null,
        auth: { billing: "apiKey", label: "OpenAI API key", fingerprint: "codex:apiKey" },
      };
    case "amazonBedrock":
    case "gcp":
      return {
        type,
        planType: null,
        auth: { billing: "cloud", label: `Codex via ${type}`, fingerprint: `codex:${type}` },
      };
    default:
      return {
        type,
        planType: plan,
        auth: { billing: "unknown", label: `Codex (${type})`, fingerprint: `codex:${type}` },
      };
  }
}

/**
 * `account/updated { authMode: null }` means signed out; `account/login/completed` alone doesn't
 * change the account (the caller re-reads it). quirk: CODEX-027
 */
export function signedOutByUpdate(params: JsonObject): boolean {
  return "authMode" in params && params.authMode === null;
}

/**
 * The billing that actually applies to a thread comes from its native model provider, not from
 * a UI label: any provider other than OpenAI's is the user's own config. quirk: CODEX-024
 */
export function threadAuth(account: AuthSource, modelProvider: string | undefined): AuthSource {
  if (modelProvider === undefined || modelProvider === "openai") return account;
  return {
    billing: "unknown",
    label: `Codex via "${modelProvider}" (your Codex config)`,
    fingerprint: `codex:provider:${modelProvider}`,
  };
}

/**
 * Refuses a billed request whose account doesn't match the profile's billing. Shared mode bills the
 * ChatGPT sign-in; an API key goes through Mythra's own route (M3.32), never Codex's sign-in.
 * quirk: CODEX-003
 */
export function billingRefusal(
  mode: CodexMode,
  expected: CodexBilling,
  account: AccountInfo,
): ProviderError | null {
  if (!account.auth) return new ProviderError("signedOut", "Codex is signed out.");
  const want: CodexBilling = mode === "shared" ? "subscription" : expected;
  if (account.auth.billing === want) return null;
  const hint =
    mode === "shared" && account.auth.billing === "apiKey"
      ? " Your Codex is signed in with an API key. To bill an API key, choose API key for Codex in Settings › Providers and save the key there."
      : "";
  return new ProviderError(
    "billingAmbiguous",
    `Codex would bill ${account.auth.label}, but this profile is set to ${want}.${hint}`,
  );
}

export interface RateWindow {
  id: string;
  usedPercent: number;
  windowMinutes: number | null;
  resetsAt: string | null;
}

export interface RateLimits {
  /** The metered bucket; null on servers that don't name it. */
  limitId: string | null;
  /** In a read, empty means "no quota known" and clears the display; in a push, "no change". */
  windows: RateWindow[];
  reached: string | null;
  creditsBalance: string | null;
}

/**
 * One parser for the push (`account/rateLimits/updated`) and the poll (`account/rateLimits/read`).
 * quirk: CODEX-028
 */
export function parseRateLimits(payload: unknown): RateLimits {
  const p = isObject(payload) ? payload : {};
  const snap = isObject(p.rateLimits) ? p.rateLimits : p;
  const windows: RateWindow[] = [];
  for (const id of ["primary", "secondary"] as const) {
    const w = snap[id];
    if (!isObject(w) || typeof w.usedPercent !== "number") continue;
    windows.push({
      id,
      usedPercent: w.usedPercent,
      windowMinutes: typeof w.windowDurationMins === "number" ? w.windowDurationMins : null,
      resetsAt: typeof w.resetsAt === "number" ? new Date(w.resetsAt * 1000).toISOString() : null,
    });
  }
  const credits = isObject(snap.credits) ? str(snap.credits.balance) : undefined;
  return {
    limitId: str(snap.limitId) ?? null,
    windows,
    reached: str(snap.rateLimitReachedType) ?? null,
    creditsBalance: credits ?? null,
  };
}

/** The bucket the legacy single-bucket view carries: ordinary included usage. */
const DEFAULT_LIMIT_ID = "codex";

/**
 * Codex windows as plan limits. A read is the whole picture (an empty one clears, CODEX-028); a
 * push is sparse and names one metered bucket, so it only updates the windows it carries, and a
 * push for another bucket (a per-model quota) never overwrites the plan's own windows.
 * quirk: CODEX-028, CODEX-054
 */
export function limitsReport(r: RateLimits, kind: LimitsReport["kind"]): LimitsReport | null {
  if (kind === "update" && r.limitId !== null && r.limitId !== DEFAULT_LIMIT_ID) return null;
  return {
    kind,
    windows: r.windows.map((w) => ({
      window: w.windowMinutes === null ? w.id : windowName(w.windowMinutes),
      usedPercent: w.usedPercent,
      ...(kind === "snapshot" || w.resetsAt !== null ? { resetsAt: w.resetsAt } : {}),
    })),
  };
}
