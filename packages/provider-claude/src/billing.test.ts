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
        fingerprint: expect.stringMatching(/^claude:subscription:[0-9a-f]{16}$/),
      },
    });
  });

  // quirk: CLAUDE-086
  it("never shows a bare plan id, which is the same for Max and Ultra", () => {
    const check = checkBilling({ ...live, subscriptionType: "max" }, "subscription");
    expect(check).toMatchObject({ ok: true, auth: { label: "Claude subscription" } });
  });

  // Found in the M1.9 live smoke: the email and organization were in every persisted binding.
  it("keeps the account out of the fingerprint but still tells accounts apart", () => {
    const a = checkBilling(live, "subscription");
    const b = checkBilling({ ...live, email: "other@example.com" }, "subscription");
    if (!a.ok || !b.ok) throw new Error("expected both to pass");
    expect(a.auth.fingerprint).not.toMatch(/example/i);
    expect(a.auth.fingerprint).not.toBe(b.auth.fingerprint);
    expect(checkBilling({ ...live, email: "USER@example.com" }, "subscription")).toEqual(a);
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
    ["API key chosen, the sign-in would pay", live, "apiKey", "keyNotUsed"],
    [
      "API key chosen, signed out",
      { tokenSource: "none", apiKeySource: "none" },
      "apiKey",
      "noCredential",
    ],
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
