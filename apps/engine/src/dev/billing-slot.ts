// The UI dev harness's billing choice for its Claude and Codex slots (M3.32): like the real
// adapters, a slot reports the choice Settings made, whether its key entry (the harness's in-memory
// keychain) holds a key, and "needs your key" until it does. A key that starts with "bad" stands in
// for one the provider refuses, so Settings can show a rejected key without any real call. The
// sessions bill what the engine opened them for (routed-adapter.ts). On the sign-in, a slot reports
// its plan's windows (M3.14) for the top of the Usage page; on a key it has none.
import { createHash } from "node:crypto";
import type { AuthSource } from "@mythra/protocol";
import type { LimitWindowReport, ProviderAdapter } from "@mythra/provider-kit";
import { readProviderKey, type SecretBackend } from "@mythra/voice";

export interface DevBilling {
  keys: SecretBackend;
  /** The sign-in choice in the provider's own words ("Your Claude sign-in"). */
  signInLabel: string;
  /** Who the sign-in bills ("Claude Max"). */
  plan: string;
  keyLabel: string;
  getKeyUrl: string;
  /** Whose API refuses a bad key ("Anthropic"). */
  vendor: string;
  /** The plan's windows as the sign-in would report them, read when the engine asks. */
  windows: () => LimitWindowReport[];
  /** Answer only the first read; later ones fail, as when the provider can't be reached. */
  once?: boolean | undefined;
}

export function withBillingChoice(adapter: ProviderAdapter, o: DevBilling): ProviderAdapter {
  let reads = 0;
  const signIn: AuthSource = {
    billing: "subscription",
    label: o.plan,
    fingerprint: `fake:${o.plan}`,
  };
  return {
    ...adapter,
    limits: {
      read: async (ctx) => {
        if ((ctx.billing ?? "subscription") !== "subscription") return null;
        if (o.once && reads++ > 0) throw new Error("the plan's limits didn't load (dev harness)");
        return { kind: "snapshot", windows: o.windows() };
      },
      subscribe: () => () => {},
    },
    async detect(ctx) {
      const selected = ctx.billing ?? "subscription";
      const key = await readProviderKey(o.keys);
      const found = await adapter.detect(ctx);
      const info = (rejected = false) => ({
        label: o.keyLabel,
        saved: key !== null,
        getKeyUrl: o.getKeyUrl,
        ...(rejected ? { rejected: true } : {}),
      });
      const offer = { billingOptions: { selected, signInLabel: o.signInLabel } };
      if (selected === "subscription") return { ...found, ...offer, apiKey: info(), auth: signIn };
      if (!key) {
        const auth: AuthSource = { billing: "apiKey", label: "API key", fingerprint: "" };
        return { ...found, ...offer, status: "needsSetup", apiKey: info(), auth };
      }
      const hash = createHash("sha256").update(key).digest("hex").slice(0, 12);
      const auth: AuthSource = { billing: "apiKey", label: "API key", fingerprint: `fake:${hash}` };
      if (!key.startsWith("bad")) return { ...found, ...offer, apiKey: info(), auth };
      const error = `${o.vendor} didn't accept the saved key (HTTP 401). Replace it in Settings › Providers.`;
      return { ...found, ...offer, status: "error", error, apiKey: info(true), auth };
    },
  };
}
