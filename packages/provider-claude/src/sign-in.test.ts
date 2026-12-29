// Signing in to Claude Code from Mythra (U2). Naming the user's own folder in CLAUDE_CONFIG_DIR isn't
// the same as leaving it out: the sign-in then lands where the user's sessions don't look. And a
// sign-in that ends mid-turn comes without a code, so only the CLI's words tell it from any failure.
import { join } from "node:path";
import type { DetectContext } from "@mythra/provider-kit";
import { expect, it } from "vitest";
import { claudeSignIn } from "./sign-in.ts";
import { classifyFailure } from "./usage.ts";

// quirk: CLAUDE-008, CLAUDE-009
it("runs the subscription sign-in in the environment the user's sessions have", async () => {
  const support = claudeSignIn(async () => ({ path: join("bin", "claude") }), process.platform);
  const login = async (env: Record<string, string>) => {
    const ctx = { env, homeDir: "home", platform: process.platform } as unknown as DetectContext;
    const signIn = await support.prepare(ctx);
    if (signIn.kind !== "terminal") throw new Error("expected a terminal sign-in");
    return signIn;
  };
  const own = await login({ HOME: "home", ANTHROPIC_API_KEY: "sk-ant-x" });
  expect(own.args).toEqual(["--setting-sources", "", "auth", "login", "--claudeai"]);
  expect(own.env).toMatchObject({ HOME: "home" });
  expect(own.env).not.toHaveProperty("CLAUDE_CONFIG_DIR");
  expect(own.env).not.toHaveProperty("ANTHROPIC_API_KEY");
  expect((await login({ CLAUDE_CONFIG_DIR: "work" })).env.CLAUDE_CONFIG_DIR).toBe("work");
});

// quirk: CLAUDE-094
it("knows a refused sign-in from any other failure", () => {
  const kind = (result: string) =>
    classifyFailure({ result }, { assistantError: null, rejected: false, rejectedResetsAt: null })
      .kind;
  for (const text of [
    "Login expired · Please run /login",
    "OAuth token revoked · Please run /login",
    "Not logged in · Please run /login",
  ]) {
    expect(kind(text)).toBe("auth");
  }
  expect(kind("API Error: 500 The server had an error.")).toBe("unknown");
});
