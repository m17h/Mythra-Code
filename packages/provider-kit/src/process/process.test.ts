// Process utilities: env building, GUI PATH repair, UTF-8-safe line splitting, and the pipe
// behaviour of spawned providers. Each test is the proof named by the quirk it cites.
import { describe, expect, it } from "vitest";
import { buildProviderEnv, CREDENTIAL_ENV, credentialOverrides, HOST_SESSION_ENV } from "./env.ts";
import { LineSplitter } from "./lines.ts";
import { guiPath } from "./path.ts";
import { createProcessLauncher, type ProcessSpec } from "./spawn.ts";

describe("buildProviderEnv", () => {
  // quirk: CLAUDE-001, CLAUDE-007, CODEX-031, PLATFORM-023
  it("drops every credential, host-session and injection variable, in any case", () => {
    const concrete = (p: string) => p.replace(/\*/g, "X");
    const parent: Record<string, string> = { PATH: "/bin", HOME: "/home/u" };
    for (const name of [
      ...CREDENTIAL_ENV,
      ...HOST_SESSION_ENV,
      "NODE_OPTIONS",
      "npm_config_prefix",
    ]) {
      parent[concrete(name)] = "secret";
      parent[concrete(name).toLowerCase()] = "secret";
    }
    Object.assign(parent, {
      ANTHROPIC_API_KEY: "sk-ant-x",
      CLAUDE_CODE_USE_BEDROCK: "1",
      OPENAI_BASE_URL: "https://evil",
      CLAUDECODE: "1",
      ELECTRON_RUN_AS_NODE: "1",
      RANDOM_TOOL_SETTING: "x",
    });
    // An adapter's allow entry can't re-admit a credential.
    const env = buildProviderEnv({
      parent,
      allow: ["ANTHROPIC_*", "CODEX_HOME"],
      platform: "linux",
    });
    expect(env).toEqual({ PATH: "/bin", HOME: "/home/u" });
    expect(credentialOverrides(parent)).toContain("ANTHROPIC_API_KEY");
  });

  it("adds explicit values last, replacing a differently-cased name on Windows", () => {
    const env = buildProviderEnv({
      parent: { Path: "C:\\Windows", SystemRoot: "C:\\Windows", CODEX_HOME: "C:\\c" },
      allow: ["CODEX_HOME"],
      set: { PATH: "C:\\Windows;C:\\Git\\cmd", ANTHROPIC_API_KEY: "sk-ant-chosen" },
      platform: "win32",
    });
    expect(env).toEqual({
      SystemRoot: "C:\\Windows",
      CODEX_HOME: "C:\\c",
      PATH: "C:\\Windows;C:\\Git\\cmd",
      ANTHROPIC_API_KEY: "sk-ant-chosen",
    });
  });
});

describe("guiPath", () => {
  // quirk: PLATFORM-005
  it("keeps inherited entries first and adds Git, npm and the binary folder on Windows", () => {
    const path = guiPath({
      inherited: "C:\\Windows\\System32;c:\\program files\\git\\cmd\\",
      platform: "win32",
      env: { PROGRAMFILES: "C:\\Program Files", APPDATA: "C:\\Users\\u\\AppData\\Roaming" },
      homeDir: "C:\\Users\\u",
      binaryDir: "C:\\Users\\u\\.local\\bin",
    }).split(";");
    expect(path[0]).toBe("C:\\Windows\\System32");
    expect(path).toContain("C:\\Program Files\\Git\\bin");
    expect(path).toContain("C:\\Users\\u\\AppData\\Roaming\\npm");
    expect(
      path.filter((p) => p.toLowerCase().startsWith("c:\\program files\\git\\cmd")),
    ).toHaveLength(1);
    expect(path.filter((p) => p === "C:\\Users\\u\\.local\\bin")).toHaveLength(1);
  });
});

describe("LineSplitter", () => {
  // quirk: CODEX-016
  it("never splits a UTF-8 character, wherever the chunk boundary falls", () => {
    const line = '{"t":"é漢🚀"}';
    const bytes = new TextEncoder().encode(`${line}\r\nnext\n`);
    for (let cut = 0; cut <= bytes.length; cut++) {
      const s = new LineSplitter();
      const out = [...s.push(bytes.subarray(0, cut)), ...s.push(bytes.subarray(cut)), ...s.end()];
      expect(out, `cut at ${cut}`).toEqual([line, "next"]);
    }
  });

  // quirk: PLATFORM-014
  it("drops only the stream's leading BOM and bounds runaway lines", () => {
    const dropped: number[] = [];
    const s = new LineSplitter({ maxLineBytes: 8, onOverflow: (n) => dropped.push(n) });
    expect(s.push("\uFEFFok\n\uFEFFx\n")).toEqual(["ok", "\uFEFFx"]);
    expect(s.push("0123456789")).toEqual([]);
    expect(s.push("abc\nshort")).toEqual([]);
    expect(dropped).toEqual([13]);
    expect(s.end()).toEqual(["short"]);
  });
});

const launcher = createProcessLauncher();
const nodeSpec = (code: string, extra: Partial<ProcessSpec> = {}): ProcessSpec => ({
  command: process.execPath,
  args: ["-e", code],
  cwd: process.cwd(),
  env: buildProviderEnv({ parent: process.env }),
  ...extra,
});
const collect = async (lines: AsyncIterable<string>) => {
  const out: string[] = [];
  for await (const l of lines) out.push(l);
  return out;
};

describe("spawnProviderProcess", () => {
  // quirk: PLATFORM-015
  it("writes a big stdin payload while the child floods stderr first", async () => {
    const child = launcher.spawn(
      nodeSpec(`
        process.stderr.write("e".repeat(1 << 20));
        let n = 0;
        process.stdin.on("data", (c) => { n += c.length; });
        process.stdin.on("end", () => { console.log(String(n)); });
      `),
    );
    await child.write("x".repeat(1 << 20), { timeoutMs: 5_000 });
    child.endInput();
    expect(await collect(child.lines)).toEqual([String(1 << 20)]);
    expect((await child.exited).code).toBe(0);
    expect(child.stderrTail().length).toBe(64 * 1024);
  });

  // quirk: PLATFORM-015
  it("bounds a write to a child that never reads", async () => {
    const child = launcher.spawn(nodeSpec("setTimeout(() => {}, 5000)"));
    await expect(child.write("x".repeat(8 << 20), { timeoutMs: 300 })).rejects.toMatchObject({
      code: "writeTimeout",
    });
    child.kill();
    expect((await child.exited).code).not.toBe(0);
  });

  // quirk: PLATFORM-001
  it("ends stdout soon after exit while a grandchild still holds the pipe", async () => {
    // Detached, or Node would end it with the child, which no real provider does. It ends by itself.
    const grandchild = "setTimeout(() => {}, 4_000)";
    const child = launcher.spawn(
      nodeSpec(
        `
        const { spawn } = require("node:child_process");
        const options = { stdio: "inherit", detached: true, windowsHide: true };
        const g = spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], options);
        console.log(g.pid);
        setTimeout(() => process.exit(0), 50);
      `,
        { drainMs: 300 },
      ),
    );
    const [pid] = await collect(child.lines);
    expect(() => process.kill(Number(pid), 0)).not.toThrow(); // it still runs
  });

  it("reports a missing executable as a spawn error, not a hang", async () => {
    const child = launcher.spawn(nodeSpec("", { command: `${process.execPath}-missing` }));
    const exit = await child.exited;
    expect(exit.spawnError).toBeTruthy();
    expect(await collect(child.lines)).toEqual([]);
    await expect(child.write("x")).rejects.toMatchObject({ code: "closed" });
  });
});
