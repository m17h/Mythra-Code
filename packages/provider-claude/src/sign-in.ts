// Signing in to Claude Code from Mythra (U2): its own subscription sign-in (claude.ai), for the
// user's own sign-in and for an extra account alike. Never `--console`, which bills a key, and never
// a logout.
import { dirname } from "node:path";
import { type DetectContext, ProviderError, type SignInSupport } from "@mythra/provider-kit";
import { buildClaudeEnv } from "./env.ts";

/**
 * No settings file is read while it runs, so none can force another login or inject a credential.
 * The environment is the one sessions get: CLAUDE_CONFIG_DIR is there only when the user set it, or
 * for an extra account. Naming the default folder isn't the same as not naming one: it moves
 * `.claude.json`, and the macOS keychain entry. HOME stays the user's.
 * quirk: CLAUDE-008, CLAUDE-009
 */
export function claudeSignIn(
  find: (ctx: DetectContext) => Promise<{ path: string } | null>,
  platform: NodeJS.Platform,
): SignInSupport {
  return {
    async prepare(ctx) {
      const bin = await find(ctx);
      if (!bin) throw new ProviderError("notInstalled", "Claude Code wasn't found.");
      return {
        kind: "terminal",
        file: bin.path,
        args: ["--setting-sources", "", "auth", "login", "--claudeai"],
        env: buildClaudeEnv({
          parent: ctx.env,
          homeDir: ctx.homeDir,
          binaryDir: dirname(bin.path),
          billing: "subscription",
          platform,
        }),
      };
    },
  };
}
