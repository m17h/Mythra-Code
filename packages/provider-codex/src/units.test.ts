// Pure pieces of the Codex adapter, each guarding a codex.md quirk.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProcessLauncher, ProviderProcess } from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import { accountFromRead, billingRefusal, parseRateLimits, signedOutByUpdate } from "./account.ts";
import { mapServerRequest } from "./approvals.ts";
import {
  assertNoDelegationOverride,
  gitCommonDir,
  offeredEfforts,
  sandboxPolicy,
  threadParams,
} from "./config.ts";
import { codexCandidates, findCodex, probe } from "./discovery.ts";
import { codexChildEnv, configStamp, expandHome, reconcileConfigToml } from "./home.ts";
import { fakeOpenOptions } from "./testing/fake-script.ts";
import { deadlineMs } from "./wire.ts";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "mythra-codex-unit-"));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("config and sandbox", () => {
  // quirk: CODEX-006
  it("pins delegation off and refuses dotted overrides and the ultra effort", () => {
    expect(threadParams(fakeOpenOptions()).config).toMatchObject({ agents: { enabled: false } });
    expect(() => assertNoDelegationOverride({ "agents.enabled": true })).toThrow();
    expect(() => assertNoDelegationOverride({ "features.multi_agent_v2": true })).toThrow();
    expect(offeredEfforts(["low", "ultra", "max"])).toEqual(["low", "max"]);
    expect(() => threadParams(fakeOpenOptions({ effort: "ultra" }))).toThrow();
  });

  // quirk: CODEX-032
  it("writes the checkout and a linked worktree's common Git dir, nothing else", () => {
    const root = tmp();
    const main = join(root, "main");
    const wt = join(root, "wt");
    mkdirSync(join(main, ".git", "worktrees", "wt"), { recursive: true });
    mkdirSync(wt);
    writeFileSync(join(wt, ".git"), `gitdir: ${join(main, ".git", "worktrees", "wt")}\n`);
    writeFileSync(join(main, ".git", "worktrees", "wt", "commondir"), "../..\n");
    expect(gitCommonDir(main)).toBeNull();
    expect(gitCommonDir(root)).toBeNull();
    expect(sandboxPolicy("auto", wt, gitCommonDir(wt))).toMatchObject({
      writableRoots: [wt, join(main, ".git")],
    });
    expect(sandboxPolicy("read-only", wt, null)).toEqual({
      type: "readOnly",
      networkAccess: false,
    });
    expect(() => sandboxPolicy("auto", process.platform === "win32" ? "C:\\" : "/", null)).toThrow(
      /root/,
    );
  });

  // quirk: CODEX-033
  it("bounds every request; command/exec gets its own deadline", () => {
    expect(deadlineMs("thread/start", {})).toBe(120_000);
    expect(deadlineMs("command/exec", {})).toBe(330_000);
    expect(deadlineMs("command/exec", { disableTimeout: true })).toBeNull();
  });
});

describe("homes and environment", () => {
  // quirk: CODEX-031, CODEX-047
  it("strips billing switches, keeps the user's home in shared mode, expands ~", () => {
    const base = {
      PATH: "p",
      OPENAI_API_KEY: "sk-x",
      OPENAI_BASE_URL: "u",
      CODEX_HOME: "~/.codex-alt",
    };
    const shared = codexChildEnv(base, { mode: "shared", billing: "subscription", homeDir: "/h" });
    expect(shared).toEqual({ PATH: "p", CODEX_HOME: join("/h", ".codex-alt") });
    const iso = codexChildEnv(base, {
      mode: "isolated",
      billing: "apiKey",
      homeDir: "/h",
      isolatedHome: "~/m",
      apiKey: "sk-chosen",
    });
    expect(iso).toEqual({ PATH: "p", CODEX_HOME: join("/h", "m"), CODEX_API_KEY: "sk-chosen" });
    expect(expandHome("~", "/h")).toBe("/h");
  });

  // quirk: CODEX-004, CODEX-005
  it("reconciles an Isolated config.toml line by line, keeping comments", () => {
    const managed = [
      { table: null, key: "suppress_unstable_features_warning", value: "true" },
      { table: "features", key: "secret_auth_storage", value: "true" },
    ];
    const before =
      '# mine\nmodel = "x" # keep\n\n[features]\n# note\nsecret_auth_storage = false\n';
    expect(reconcileConfigToml(before, managed)).toBe(
      '# mine\nmodel = "x" # keep\n\nsuppress_unstable_features_warning = true\n[features]\n# note\nsecret_auth_storage = true\n',
    );
    expect(reconcileConfigToml("", managed)).toBe(
      "suppress_unstable_features_warning = true\n\n[features]\nsecret_auth_storage = true\n",
    );
  });

  // quirk: CODEX-048
  it("notices when Codex changes config.toml", () => {
    const home = tmp();
    writeFileSync(join(home, "config.toml"), "a = 1\n");
    const before = configStamp(home);
    writeFileSync(
      join(home, "config.toml"),
      "a = 1\n[projects.'c:\\x']\ntrust_level = \"trusted\"\n",
    );
    utimesSync(join(home, "config.toml"), new Date(), new Date(Date.now() + 5_000));
    expect(configStamp(home)).not.toBe(before);
  });
});

describe("account", () => {
  // quirk: CODEX-003, CODEX-027, CODEX-028
  it("maps accounts, refuses mismatched billing, and clears empty quota updates", () => {
    const chatgpt = accountFromRead({
      account: { type: "chatgpt", email: "a@b.c", planType: "plus" },
    });
    expect(chatgpt.auth?.fingerprint).not.toContain("a@b.c");
    expect(billingRefusal("shared", "subscription", chatgpt)).toBeNull();
    expect(
      billingRefusal("shared", "apiKey", accountFromRead({ account: { type: "apiKey" } }))?.code,
    ).toBe("billingAmbiguous");
    expect(
      billingRefusal("isolated", "apiKey", accountFromRead({ account: { type: "apiKey" } })),
    ).toBeNull();
    expect(billingRefusal("shared", "subscription", accountFromRead({ account: null }))?.code).toBe(
      "signedOut",
    );
    expect(signedOutByUpdate({ authMode: null })).toBe(true);
    expect(signedOutByUpdate({ authMode: "chatgpt" })).toBe(false);
    expect(parseRateLimits({ rateLimits: {} }).windows).toEqual([]);
  });
});

describe("approval choices", () => {
  // quirk: CODEX-040
  it("labels Codex-rule amendments and hides session-wide network approval", () => {
    const amend = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["npm", "test"] } };
    const cmd = mapServerRequest(
      1,
      0,
      "item/commandExecution/requestApproval",
      { command: "npm test", availableDecisions: ["accept", amend, "cancel"] },
      () => undefined,
    );
    expect(cmd?.opened.options.map((o) => o.id)).toEqual(["accept", "execpolicy", "cancel"]);
    expect(cmd?.opened.options[1]?.label).toMatch(/terminal Codex/);
    expect(cmd?.pending.decisions.get("execpolicy")).toBe(amend);
    const net = mapServerRequest(
      1,
      1,
      "item/commandExecution/requestApproval",
      { networkApprovalContext: { host: "x" } },
      () => undefined,
    );
    expect(net?.opened.options.map((o) => o.id)).toEqual(["accept", "decline", "cancel"]);
    expect(
      mapServerRequest(1, 2, "item/permissions/requestApproval", {}, () => undefined),
    ).toBeNull();
  });
});

describe("discovery", () => {
  const stub = (onSpawn: () => void, version: string | null): ProcessLauncher => ({
    contained: false,
    spawn: () => {
      onSpawn();
      const lines = (async function* () {
        if (version) yield `codex-cli ${version}`;
      })();
      return {
        pid: 1,
        contained: false,
        lines,
        exited: Promise.resolve(
          version ? { code: 0, signal: null } : { code: null, signal: null, spawnError: "ENOENT" },
        ),
        hasExited: () => true,
        write: async () => {},
        endInput: () => {},
        stderrTail: () => "",
        kill: () => {},
      } satisfies ProviderProcess;
    },
  });

  // quirk: CODEX-030
  it("orders candidates and stops on a broken official install", async () => {
    const env = { LOCALAPPDATA: "L", APPDATA: "A", PATH: "C:\\x\\WindowsApps;C:\\bin" };
    const c = codexCandidates(env, "win32", "C:\\h");
    expect(c[0]).toEqual({
      path: "L\\Programs\\OpenAI\\Codex\\bin\\codex.exe",
      source: "official",
    });
    expect(c.some((x) => /WindowsApps/.test(x.path))).toBe(false);
    expect(c.at(-1)).toEqual({ path: "C:\\bin\\codex.exe", source: "path" });
    expect(c.some((x) => x.path.endsWith(".cmd"))).toBe(false);
    expect(codexCandidates({}, "darwin", "/u")[0]?.path).toBe(
      "/Applications/ChatGPT.app/Contents/Resources/codex",
    );

    const exe = join(tmp(), "codex.exe");
    writeFileSync(exe, "x");
    const broken = await findCodex({
      env: { MYTHRA_CODE_CODEX_PATH: exe },
      platform: "win32",
      homeDir: tmp(),
      launcher: stub(() => {}, null),
    });
    expect(broken).toMatchObject({ error: expect.stringContaining("didn't start") });
  });

  // quirk: CODEX-029
  it("discards a version probed while the file changed", async () => {
    const exe = join(tmp(), "codex.exe");
    writeFileSync(exe, "v1");
    let n = 0;
    const swap = stub(() => writeFileSync(exe, "x".repeat(++n * 3)), "0.177.1");
    expect(await probe(exe, { launcher: swap, env: {}, homeDir: tmp() })).toBeNull();
    const steady = stub(() => {}, "0.177.1");
    expect(await probe(exe, { launcher: steady, env: {}, homeDir: tmp() })).toMatchObject({
      version: "0.177.1",
    });
  });
});
