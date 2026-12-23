// What a Claude process is started with: its environment, binary, version gate, SDK options and
// permission answers, and the privacy of the committed fixtures.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readFixture } from "@mythra/provider-kit";
import { describe, expect, it } from "vitest";
import { claudeCapabilities } from "./adapter.ts";
import { withClaudeEnv } from "./env.ts";
import { FIXTURE_DIR } from "./fake/harness.ts";
import { checkToolDescription } from "./mcp.ts";
import { argvValue, buildSessionOptions, claudeEffort, OWN_AGENT_TOOLS } from "./options.ts";
import { autoDecision, permissionResult, promptFor } from "./permissions.ts";
import { resolveShim } from "./shims.ts";
import { isSupportedVersion, outdatedCliMessage, parseVersion } from "./version.ts";

describe("environment", () => {
  it("strips every credential override except the API key the user chose (CLAUDE-001, CLAUDE-007)", () => {
    const base = {
      Path: "C:\\Windows",
      anthropic_api_key: "sk-ant-x",
      ANTHROPIC_AUTH_TOKEN: "t",
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDECODE: "1",
      FORCE_CODE_TERMINAL: "1",
    };
    const sub = withClaudeEnv(base, { billing: "subscription", platform: "win32" });
    expect(Object.keys(sub).sort()).toEqual([
      "CLAUDE_CODE_AUTO_CONNECT_IDE",
      "CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL",
      "ENABLE_CLAUDEAI_MCP_SERVERS",
      "NoDefaultCurrentDirectoryInExePath",
      "Path",
    ]);
    const key = withClaudeEnv(base, {
      billing: "apiKey",
      platform: "win32",
      apiKey: "sk-ant-chosen",
    });
    expect(key.ANTHROPIC_API_KEY).toBe("sk-ant-chosen");
    expect(key.anthropic_api_key).toBeUndefined();
    expect(key.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });
});

describe("binary and version", () => {
  it("resolves pnpm, npm and WinGet shims to the real program (CLAUDE-056)", () => {
    const files: Record<string, string> = {
      "C:\\pnpm\\claude.cmd": '@"%~dp0\\..\\tools\\claude.exe" %*',
      "C:\\tools\\claude.exe": "",
      "C:\\npm\\claude.cmd":
        '@ECHO off\r\nnode "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
      "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js": "",
      "C:\\WinGet\\Links\\claude.cmd": "",
      "C:\\WinGet\\Packages\\Anthropic.ClaudeCode_abc\\claude.exe": "",
    };
    const fs = {
      exists: (p: string) => p in files,
      read: (p: string) => files[p] ?? "",
      list: (d: string) => (d === "C:\\WinGet\\Packages" ? ["Anthropic.ClaudeCode_abc"] : []),
    };
    expect(resolveShim("C:\\pnpm\\claude.cmd", fs)).toBe("C:\\tools\\claude.exe");
    expect(resolveShim("C:\\npm\\claude.cmd", fs)).toBe(
      "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
    );
    expect(resolveShim("C:\\WinGet\\Links\\claude.cmd", fs)).toBe(
      "C:\\WinGet\\Packages\\Anthropic.ClaudeCode_abc\\claude.exe",
    );
  });

  it("reads versions, gates on the minimum and names an outdated CLI (CLAUDE-052, CLAUDE-061)", () => {
    expect(parseVersion("2.1.346 (Claude Code)\n")).toBe("2.1.346");
    expect(parseVersion("Welcome to Claude Code")).toBeNull();
    expect(isSupportedVersion("2.1.325")).toBe(false);
    expect(isSupportedVersion("2.1.326")).toBe(true);
    expect(isSupportedVersion(null)).toBe(false);
    expect(outdatedCliMessage("error: unknown option '--thinking-display'")).toMatch(/out of date/);
    expect(outdatedCliMessage("some other failure")).toBeNull();
  });
});

describe("session options", () => {
  const input = (isolated: boolean) => ({
    open: {
      cwd: "C:\\w",
      model: "haiku",
      permissionMode: "default",
      env: {},
      launcher: {
        contained: false,
        spawn: () => {
          throw new Error("unused");
        },
      },
      instructions: ["Use Mythra."],
      mcpServers: [
        {
          name: "mythra",
          url: "http://127.0.0.1:1/mcp",
          headers: { Authorization: "Bearer secret" },
        },
      ],
    },
    executablePath: "C:\\claude.exe",
    isolated,
    sessionId: "6f1b0c1e-0000-4000-8000-000000000001",
    resume: true,
    canUseTool: async () => ({ behavior: "deny" as const, message: "" }),
    onElicitation: async () => ({ action: "decline" as const }),
    onUserDialog: async () => ({ behavior: "cancelled" as const }),
    spawn: () => {
      throw new Error("unused");
    },
    stderr: () => {},
    platform: "win32" as const,
  });

  it("keeps the user's settings unless isolated, and re-reads the prompt on resume (CLAUDE-003, CLAUDE-040)", () => {
    const o = buildSessionOptions(input(false));
    expect(o.settingSources).toEqual(["user", "project", "local"]);
    expect(buildSessionOptions(input(true)).settingSources).toEqual([]);
    expect(o.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: "Use Mythra.",
      snapshot: false,
    });
    expect(o.resume).toBe("6f1b0c1e-0000-4000-8000-000000000001");
  });

  it("sends MCP headers in the initialize request, never on argv (CLAUDE-049)", () => {
    const o = buildSessionOptions(input(false));
    expect(o.mcpServersDelivery).toBe("initialize");
    expect(JSON.stringify(o.extraArgs ?? {})).not.toContain("secret");
    // Mythra's tools are allowed by the callback; an allow-list entry would skip it.
    expect(o.allowedTools).toBeUndefined();
  });

  it("turns Claude Code's own sub-agents off in every session (CLAUDE-081)", () => {
    const o = input(false);
    for (const open of [o.open, { ...o.open, ephemeral: true }, { ...o.open, readsOnly: true }]) {
      expect(buildSessionOptions({ ...o, open }).disallowedTools).toEqual(OWN_AGENT_TOOLS);
    }
    // What the installed CLI offered the model with that list, and without it.
    const offered = (name: string) =>
      readFixture(join(FIXTURE_DIR, `${name}.jsonl`)).header.offered as string[];
    const agents = (name: string) => offered(name).filter((t) => OWN_AGENT_TOOLS.includes(t));
    expect(agents("subagents-on")).toEqual(["Agent", "ListAgents", "Workflow"]);
    expect(agents("subagents-off")).toEqual([]);
    expect(claudeCapabilities().nativeSubagents).toBe(false);
  });

  it("keeps no history of a one-off session, but a thread's session persists (CLAUDE-074)", () => {
    expect(buildSessionOptions(input(false)).persistSession).toBeUndefined();
    const once = input(false);
    const o = buildSessionOptions({ ...once, open: { ...once.open, ephemeral: true } });
    expect(o.persistSession).toBe(false);
  });

  it("gives a session that may only read three tools and none of the folder's settings (CLAUDE-035)", () => {
    expect(buildSessionOptions(input(false)).tools).toBeUndefined();
    const plain = input(false);
    const open = { ...plain.open, permissionMode: "readOnly", mcpServers: [], readsOnly: true };
    const o = buildSessionOptions({ ...plain, open, platform: "linux" });
    expect(o).toMatchObject({
      tools: ["Read", "Glob", "Grep"],
      settingSources: ["user"],
      strictMcpConfig: true,
      permissionMode: "default",
      mcpServers: {},
    });
  });

  it("refuses flag-like values and maps unknown efforts to medium (CLAUDE-060, CLAUDE-051)", () => {
    expect(() => argvValue("model", "--dangerously-skip-permissions")).toThrow();
    expect(claudeEffort("ultra")).toBe("max");
    expect(claudeEffort("turbo")).toBe("medium");
  });

  it("holds tool descriptions under the truncation budget, in UTF-16 units (CLAUDE-065)", () => {
    expect(() => checkToolDescription("ok", "x".repeat(3_800))).not.toThrow();
    expect(() => checkToolDescription("emoji", "😀".repeat(1_901))).toThrow();
  });
});

describe("permissions", () => {
  const req = (tool_name: string, input: Record<string, unknown> = {}) => ({
    subtype: "can_use_tool" as const,
    tool_name,
    input,
  });

  it("read-only denies everything but questions; full access still asks questions (CLAUDE-033, CLAUDE-034)", () => {
    expect(autoDecision("readOnly", "Write")).toMatchObject({ behavior: "deny" });
    expect(autoDecision("readOnly", "AskUserQuestion")).toBeNull();
    expect(autoDecision("bypassPermissions", "Bash")).toEqual({ behavior: "allow" });
    expect(autoDecision("bypassPermissions", "ExitPlanMode")).toBeNull();
    // Mythra's own tools never ask, read-only included; another server's tools do.
    expect(autoDecision("readOnly", "mcp__mythra__mythra_report")).toEqual({ behavior: "allow" });
    expect(autoDecision("default", "mcp__mythra__mythra_delegate")).toEqual({ behavior: "allow" });
    expect(autoDecision("default", "mcp__github__create_issue")).toBeNull();
  });

  it("keeps what a command is for beside the command, when it's the title too", () => {
    const ask = { ...req("Bash", { command: "pnpm test" }), description: "Run the tests" };
    expect(promptFor(ask).prompt).toMatchObject({ command: "pnpm test", detail: "Run the tests" });
  });

  it("maps question answers by label and denies anything it can't map (CLAUDE-031)", () => {
    const ask = req("AskUserQuestion", {
      questions: [
        { question: "Which?", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: true },
      ],
    });
    expect(promptFor(ask).prompt.kind).toBe("question");
    const r = permissionResult(ask, {
      kind: "question",
      answers: [{ questionId: "q0", optionIds: ["o0", "o1"] }],
    });
    expect(r).toMatchObject({
      behavior: "allow",
      updatedInput: { answers: { "Which?": "Red, Blue" } },
    });
    // Words typed beside a pick reach Claude too, and a skipped question says so.
    expect(
      permissionResult(ask, {
        kind: "question",
        answers: [{ questionId: "q0", optionIds: ["o0"], text: "or teal" }],
      }),
    ).toMatchObject({ updatedInput: { answers: { "Which?": "Red, or teal" } } });
    expect(permissionResult(ask, { kind: "question", answers: [] })).toMatchObject({
      behavior: "deny",
      message: expect.stringContaining("skipped"),
    });
    expect(permissionResult(req("Bash"), { kind: "approval", optionId: "bogus" })).toMatchObject({
      behavior: "deny",
    });
  });
});

describe("committed fixtures", () => {
  it("carry no account ids, real emails or personal paths", () => {
    for (const f of readdirSync(FIXTURE_DIR)) {
      const text = readFileSync(join(FIXTURE_DIR, f), "utf8");
      expect(text).not.toMatch(/organization_uuid|account_uuid|stored_login|sk-ant-|Bearer /i);
      expect(text).not.toMatch(/[A-Za-z]:\\\\+Users\\\\+(?!user\\\\)/);
      for (const email of text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? [])
        expect(email).toBe("user@example.com");
    }
  });
});
