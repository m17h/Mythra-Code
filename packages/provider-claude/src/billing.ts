// Who pays for a Claude session, read from the running process's own initialize answer before any
// user content is written. Settings files can inject credentials that beat the process env
// (CLAUDE-003), so the env we build (CLAUDE-001) is not proof: only this answer is. A refusal
// closes the process and the send is recorded as never sent.
// quirk: CLAUDE-001, CLAUDE-002, CLAUDE-003
import { createHash } from "node:crypto";
import type { AuthSource } from "@mythra/protocol";

/** The billing method the user selected for Claude. Never inferred from the environment. */
export type ClaudeBilling = "subscription" | "apiKey";

/** The `account` object of the initialize answer (SDK `AccountInfo`), as untrusted input. */
export interface ReportedAccount {
  email?: unknown;
  organization?: unknown;
  subscriptionType?: unknown;
  tokenSource?: unknown;
  apiKeySource?: unknown;
  apiProvider?: unknown;
}

export type BillingRefusal =
  "unreported" | "provider" | "credential" | "noCredential" | "subscriptionMismatch" | "keyNotUsed";

export type BillingCheck =
  { ok: true; auth: AuthSource } | { ok: false; refusal: BillingRefusal; message: string };

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

const MESSAGES: Record<BillingRefusal, string> = {
  unreported:
    "Claude Code didn't report which account it would bill, so Mythra didn't send anything.",
  provider:
    "Claude Code is set up to use a cloud provider or gateway instead of your Claude account, so Mythra didn't send anything.",
  credential:
    "Claude Code would bill a different credential than the one you chose (an API key or token from your environment or settings), so Mythra didn't send anything.",
  noCredential: "Claude Code isn't signed in. Sign in, then try again. Nothing was sent.",
  subscriptionMismatch:
    "Claude Code is signed in, but not with a Claude subscription, so Mythra didn't send anything.",
  keyNotUsed:
    "Claude Code would bill your Claude sign-in instead of the API key you chose, so Mythra didn't send anything.",
};

const isStr = (v: unknown): v is string => typeof v === "string";

/**
 * Applies the 1.x `validate_claude_initialized_account` rules (CLAUDE-002) to the reported account.
 * `selected` is the user's choice; a mismatch or any ambiguity is a refusal, never a fallback.
 */
export function checkBilling(account: unknown, selected: ClaudeBilling): BillingCheck {
  const refuse = (refusal: BillingRefusal): BillingCheck => ({
    ok: false,
    refusal,
    message: MESSAGES[refusal],
  });
  if (!account || typeof account !== "object" || Array.isArray(account))
    return refuse("unreported");
  const a = account as ReportedAccount;
  for (const key of [
    "email",
    "organization",
    "subscriptionType",
    "tokenSource",
    "apiKeySource",
    "apiProvider",
  ] as const) {
    if (a[key] !== undefined && a[key] !== null && !isStr(a[key])) return refuse("unreported");
  }
  // Absent before CLI 2.1.77; tolerated. Anything but first-party bills someone else.
  if (isStr(a.apiProvider) && a.apiProvider !== "firstParty") return refuse("provider");
  const apiKeySource = isStr(a.apiKeySource) ? a.apiKeySource : undefined;
  const tokenSource = isStr(a.tokenSource) ? a.tokenSource : undefined;
  const subscriptionType = isStr(a.subscriptionType) ? a.subscriptionType.trim() : "";
  const who = [a.email, a.organization].filter(isStr).join(" · ");

  if (selected === "apiKey") {
    // A stored claude.ai login still shows up as tokenSource beside an overriding key; that's fine.
    if (apiKeySource !== "ANTHROPIC_API_KEY") {
      if (apiKeySource !== undefined && apiKeySource !== "none") return refuse("credential");
      // The key never reached Claude Code: the sign-in would pay. Never a silent fall-back.
      const signedIn = subscriptionType !== "" || tokenSource === "claude.ai" || who !== "";
      return refuse(signedIn ? "keyNotUsed" : "noCredential");
    }
    return {
      ok: true,
      auth: { billing: "apiKey", label: "API key", fingerprint: "claude:apiKey:ANTHROPIC_API_KEY" },
    };
  }

  if (apiKeySource !== undefined && apiKeySource !== "none") return refuse("credential");
  if (tokenSource !== undefined && tokenSource !== "claude.ai" && tokenSource !== "none") {
    return refuse("credential");
  }
  if (subscriptionType === "" && tokenSource !== "claude.ai") {
    return tokenSource === "none" || !who ? refuse("noCredential") : refuse("subscriptionMismatch");
  }
  // The CLI names the plan itself ("Claude Ultra"). A bare id ("max") would name the wrong one: it's
  // `max` for Ultra too. quirk: CLAUDE-086
  const named = subscriptionType !== "" && !/^[a-z0-9_]+$/.test(subscriptionType);
  const plan = named ? subscriptionType : "Claude subscription";
  const identity = [a.email, a.organization]
    .filter(isStr)
    .map((s) => s.toLowerCase())
    .join("|");
  return {
    ok: true,
    auth: {
      billing: "subscription",
      label: plan,
      // Binds a session to the account it reported; a partial identity is never reused. CLAUDE-004
      // A hash (protocol.md §5.2): every binding and client carries it, never the email itself.
      fingerprint: identity
        ? `claude:subscription:${hash(identity)}`
        : "claude:subscription:unknown",
    },
  };
}
