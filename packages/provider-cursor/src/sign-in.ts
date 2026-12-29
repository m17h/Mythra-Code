// Signing in to Cursor from Mythra (U2): the CLI's own browser login, which saves the sign-in where
// every Cursor process of this user looks for it. It runs on the user's own Cursor folders, never
// Mythra's: `cursor-agent login` also writes who signed in into `cli-config.json`, which the settings
// copy is made from. Never an API key, and never a logout.
import { buildProviderEnv, type SignInSupport } from "@mythra/provider-kit";

export function cursorSignIn(o: {
  platform: NodeJS.Platform;
  command(): { file: string; args: string[] };
  renewed(): Promise<void>;
}): SignInSupport {
  return {
    async prepare(ctx) {
      // CURSOR_API_KEY would make it an API-key sign-in: only the user's own folder goes along.
      // quirk: CURSOR-033
      const env = buildProviderEnv({
        parent: ctx.env,
        allow: ["CURSOR_CONFIG_DIR"],
        platform: o.platform,
      });
      env.CURSOR_INVOKED_AS = "cursor-agent";
      return {
        kind: "terminal",
        ...o.command(),
        env,
        // What it prints when it couldn't open a browser; otherwise the link is only a fallback.
        needsUser: (output) => /open a browser and navigate to this link/i.test(output),
      };
    },
    renewed: () => o.renewed(),
  };
}
