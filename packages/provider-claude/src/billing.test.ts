// CLAUDE-002: only the account the running process reports decides who pays, and every ambiguity
// refuses before any user content is sent.
import { describe, expect, it } from "vitest";
import { checkBilling } from "./billing.ts";

// The shape CLI 2.1.346 reported live for a subscription login (no token or key source fields).
const live = {
  email: "User@Example.com",
  organization: "Example",
  subscriptionType: "Claude Ultra",
  apiProvider: "firstParty",
};

describe("checkBilling", () => {
  it("accepts the live subscription shape and binds the identity", () => {
    expect(checkBilling(live, "subscription")).toEqual({
      ok: true,
      auth: {
        billing: "subscription",
        label: "Claude Ultra",
        fingerprint: "claude:subscription:user@example.com|example",
      },
    });
  });

  it.each([
    ["no account", null, "subscription", "unreported"],
    ["a non-string field", { ...live, email: 42 }, "subscription", "unreported"],
    ["a cloud provider", { ...live, apiProvider: "bedrock" }, "subscription", "provider"],
    [
      "an overriding API key",
      { ...live, apiKeySource: "ANTHROPIC_API_KEY" },
      "subscription",
      "credential",
    ],
    [
      "a settings helper key",
      { ...live, apiKeySource: "apiKeyHelper" },
      "subscription",
      "credential",
    ],
    [
      "an env token",
      { ...live, tokenSource: "ANTHROPIC_AUTH_TOKEN" },
      "subscription",
      "credential",
    ],
    ["signed out", { tokenSource: "none", apiKeySource: "none" }, "subscription", "noCredential"],
    [
      "a Console login",
      { email: "a@b.co", apiProvider: "firstParty" },
      "subscription",
      "subscriptionMismatch",
    ],
    ["API key chosen, none present", live, "apiKey", "noCredential"],
    [
      "API key chosen, helper key",
      { ...live, apiKeySource: "apiKeyHelper" },
      "apiKey",
      "credential",
    ],
  ] as const)("refuses %s", (_name, account, selected, refusal) => {
    const r = checkBilling(account, selected);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal).toBe(refusal);
  });

  it("accepts the chosen API key even beside a stored claude.ai login", () => {
    const r = checkBilling(
      { ...live, apiKeySource: "ANTHROPIC_API_KEY", tokenSource: "claude.ai" },
      "apiKey",
    );
    expect(r.ok && r.auth.billing).toBe("apiKey");
  });
});
