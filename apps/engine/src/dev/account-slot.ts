// The UI dev harness's extra sign-ins (M3.38): the Claude and Codex slots take more than one account
// the way the real adapters do, each from a folder of its own named by a variable. The sign-in is
// sign-in-slot.ts's, for the user's own (the harness's fake home) and for an extra one alike, and
// each extra account reports a plan and windows of its own, so the Usage page pools them and a
// thread can stop at one account's limit while another has room.
import { mkdirSync } from "node:fs";
import type { LimitWindowReport, ProviderAdapter } from "@mythra/provider-kit";
import { type DevSignIn, devSignedIn, devSignIn } from "./sign-in-slot.ts";

/** Names an extra account's folder for the fake provider, as `CLAUDE_CONFIG_DIR` does for Claude. */
const DEV_ACCOUNT_HOME = "MYTHRA_DEV_ACCOUNT_HOME";

interface DevProfile {
  email: string;
  plan: string;
  windows: () => LimitWindowReport[];
}

export interface DevAccounts {
  /** The user's own folder: the harness's fake `~/.claude` or `~/.codex`. */
  mainHome: string;
  /** The user's own sign-in, as its detection reports it. */
  email: string;
  /** Who each extra account turns out to be, in the order the accounts sign in. */
  profiles: DevProfile[];
  signIn: Omit<DevSignIn, "homeOf">;
}

export function withDevAccounts(adapter: ProviderAdapter, o: DevAccounts): ProviderAdapter {
  const given = new Map<string, DevProfile>();
  /** The profile a signed-in folder stands for; null while it isn't signed in. */
  const profileOf = (home: string): DevProfile | null => {
    if (!devSignedIn(home, false)) return null;
    const known = given.get(home);
    if (known) return known;
    const next = o.profiles[given.size % o.profiles.length];
    if (!next) return null;
    given.set(home, next);
    return next;
  };
  const limits = adapter.limits;
  return {
    ...adapter,
    async detect(ctx) {
      const found = await adapter.detect(ctx);
      const home = ctx.env[DEV_ACCOUNT_HOME];
      if (home === undefined) {
        const out = !devSignedIn(o.mainHome, true);
        // A key pays whatever the sign-in is.
        if (out && (ctx.billing ?? "subscription") === "subscription") {
          const { auth: _, ...rest } = found;
          return { ...rest, status: "signedOut" };
        }
        return { ...found, email: o.email };
      }
      const p = profileOf(home);
      if (!p) return { status: "signedOut" };
      // Who pays stays the provider's choice: under its key, every account bills the key.
      if ((ctx.billing ?? "subscription") !== "subscription") return { ...found, email: p.email };
      const auth = {
        billing: "subscription" as const,
        label: p.plan,
        fingerprint: `fake:${p.email}`,
      };
      return { ...found, auth, email: p.email };
    },
    ...(limits
      ? {
          limits: {
            read: async (ctx) => {
              const home = ctx.env[DEV_ACCOUNT_HOME];
              if (home === undefined) {
                return devSignedIn(o.mainHome, true) ? limits.read(ctx) : null;
              }
              if ((ctx.billing ?? "subscription") !== "subscription") return null;
              const p = profileOf(home);
              return p ? { kind: "snapshot", windows: p.windows() } : null;
            },
            subscribe: limits.subscribe,
          },
        }
      : {}),
    accounts: {
      homeEnv: DEV_ACCOUNT_HOME,
      mainHome: () => o.mainHome,
      prepare: (home) => {
        mkdirSync(home, { recursive: true });
      },
    },
    signIn: devSignIn({ ...o.signIn, homeOf: (ctx) => ctx.env[DEV_ACCOUNT_HOME] ?? o.mainHome }),
  };
}
