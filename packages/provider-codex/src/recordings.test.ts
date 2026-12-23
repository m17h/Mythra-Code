// The recordings as evidence: a real ChatGPT sign-in's handshake goes through the adapter, a login
// too large for Windows Credential Manager works in the homes Mythra prepares, and no recording
// says whose machine or account it came from.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFixture } from "@mythra/provider-kit";
import { afterAll, expect, it } from "vitest";
import { codexAccounts } from "./accounts.ts";
import { prepareIsolatedHome } from "./home.ts";
import { FakeCodex, FIXTURES_DIR, fakeOpenOptions, recordedScript } from "./testing/fake-script.ts";

/** The most one Windows Credential Manager entry holds, in bytes. */
const CREDENTIAL_LIMIT = 2_560;

const fake = new FakeCodex();
afterAll(() => fake.cleanup());

it("reads a real ChatGPT sign-in, its models and its plan limits from the recorded handshake", async () => {
  const a = fake.adapter(recordedScript("login"));
  const ctx = { ...fakeOpenOptions(), platform: process.platform, homeDir: tmpdir() };
  expect(await a.detect(ctx)).toMatchObject({
    status: "ready",
    // Recorded as `prolite`. quirk: CODEX-077
    auth: { billing: "subscription", label: "ChatGPT Pro 100" },
  });
  const models = await a.models(ctx);
  expect(models.filter((m) => m.default)).toHaveLength(1);
  expect(models.find((m) => m.id === "gpt-6-luna")?.efforts).toContain("low");
  // Real models list it. quirk: CODEX-006
  expect(models.flatMap((m) => m.efforts)).not.toContain("ultra");
  expect((await a.limits?.read(ctx))?.windows).toMatchObject([
    { window: "weekly", usedPercent: 25 },
  ]);
});

interface Home {
  config: string;
  signIn: { exitCode: number; said: string };
  detected: { status: string };
}

// Recorded with `codex login` on Windows (scripts/record-loopback.ts windowslogin). If one of the
// configs below no longer matches, what Mythra writes changed: record it again.
// quirk: CODEX-004, PLATFORM-018
it("prepares homes in which a login too large for Credential Manager signs in", () => {
  const recorded = JSON.parse(readFileSync(join(FIXTURES_DIR, "windowslogin.json"), "utf8")) as {
    loginBytes: number;
    userConfig: string;
    homes: Record<"asIs" | "isolated" | "account", Home>;
  };
  // A real login is this large too.
  expect(readFixture(join(FIXTURES_DIR, "login.jsonl")).header.loginBytes).toBeGreaterThan(
    CREDENTIAL_LIMIT,
  );
  expect(recorded.loginBytes).toBeGreaterThan(CREDENTIAL_LIMIT);
  const { asIs, isolated, account } = recorded.homes;
  expect(asIs.signIn).toMatchObject({ exitCode: 1, said: expect.stringContaining("2560") });
  expect(asIs.detected.status).toBe("signedOut");
  for (const home of [isolated, account]) {
    expect(home.signIn.exitCode).toBe(0);
    expect(home.detected.status).toBe("ready");
  }

  const root = mkdtempSync(join(tmpdir(), "mythra-codex-login-"));
  try {
    const config = (dir: string) => readFileSync(join(dir, "config.toml"), "utf8");
    writeFileSync(join(root, "config.toml"), recorded.userConfig);
    codexAccounts.prepare(join(root, "account"), root);
    expect(config(join(root, "account"))).toBe(account.config);
    prepareIsolatedHome(root, "win32");
    expect(config(root)).toBe(isolated.config);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** What gives a machine or an account away, and the stand-ins a recording may hold instead. */
const PRIVATE: [string, RegExp, RegExp?][] = [
  ["a path", /[A-Za-z]:\\[^\s"'|]*/g, /^C:\\(?:$|\\?(?:work|private|Windows)(?:\\|$))/],
  ["a home folder", /~[\\/]|\/(?:Users|home)\/\w+/g],
  ["an email address", /[\w.+-]+@[\w-]+\.[\w.]+/g, /^user@example\.com$/],
  ["a token", /\beyJ[\w-]{8,}|\b(?:sk|rt)[-_]\w{8,}|\bBearer \S+/g],
  ["an id", /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, /^0{8}-0000-7000-8000-\d{12}$/],
  ["a long id", /\b[a-z]{2,6}_[0-9A-Za-z]{16,}\b/g],
];

it("holds nothing that says whose machine or account a recording came from", () => {
  const found: string[] = [];
  const check = (file: string, text: string) => {
    for (const [what, pattern, allowed] of PRIVATE) {
      for (const [hit] of text.matchAll(pattern)) {
        if (!allowed?.test(hit)) found.push(`${file}: ${what}, ${hit}`);
      }
    }
  };
  for (const file of readdirSync(FIXTURES_DIR)) {
    const text = readFileSync(join(FIXTURES_DIR, file), "utf8");
    const values = file.endsWith(".jsonl") ? text.trim().split("\n") : [text];
    const walk = (v: unknown): void => {
      if (typeof v === "string") check(file, v);
      // A key can be a path: Codex lists the folders it trusts that way.
      else if (v && typeof v === "object") Object.entries(v).flat().forEach(walk);
    };
    for (const value of values) walk(JSON.parse(value));
    // Codex names the machine here (or an MCP server: these are the recorder's own), and says which
    // programs the account is in.
    const known = ["this-pc", "notes", "words", "lines", "post", "codex_apps"];
    for (const [, name = ""] of text.matchAll(/"serverName":"([^"]*)"/g)) {
      if (!known.includes(name)) found.push(`${file}: a host name, ${name}`);
    }
    if (text.includes("availableAccessPrograms")) found.push(`${file}: access programs`);
  }
  expect(found).toEqual([]);
});
