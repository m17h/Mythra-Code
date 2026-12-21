// The UI dev harness's extra sign-ins (M3.38): the Claude and Codex slots take more than one account
// the way the real adapters do, each from a folder of its own named by a variable. The sign-in that
// Settings runs is a short script that marks that folder signed in, never the provider's own login,
// and each extra account reports a plan and windows of its own, so the Usage page pools them and a
// thread can stop at one account's limit while another has room. The user's own folder is the
// harness's fake home, which nothing here writes.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { LimitWindowReport, ProviderAdapter } from "@mythra/provider-kit";

/** Names an extra account's folder for the fake provider, as `CLAUDE_CONFIG_DIR` does for Claude. */
export const DEV_ACCOUNT_HOME = "MYTHRA_DEV_ACCOUNT_HOME";

export interface DevProfile {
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
}

/** What the fake sign-in prints while it "waits for the browser", then the mark it leaves. */
const SIGN_IN = `
const home = process.env.${DEV_ACCOUNT_HOME};
const say = (s) => process.stdout.write(s + "\\r\\n");
say("Opening the sign-in page in your browser…");
say("UI dev harness: nothing signs in for real, and no browser opens.");
setTimeout(() => {
  require("node:fs").writeFileSync(require("node:path").join(home, "signed-in"), "subscription\\n");
  say("");
  say("Signed in.");
}, 800);
`;

export function withDevAccounts(adapter: ProviderAdapter, o: DevAccounts): ProviderAdapter {
  const given = new Map<string, DevProfile>();
  /** The profile a signed-in folder stands for; null while it isn't signed in. */
  const profileOf = (home: string): DevProfile | null => {
    try {
      readFileSync(join(home, "signed-in"), "utf8");
    } catch {
      return null;
    }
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
      if (home === undefined) return { ...found, email: o.email };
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
              if (home === undefined) return limits.read(ctx);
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
      signIn: (binaryPath) => ({ file: binaryPath, args: ["-e", SIGN_IN] }),
    },
  };
}
