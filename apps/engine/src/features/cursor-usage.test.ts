// The whole of Cursor's usage read (U7) without Cursor: its recorded screen, played by a stand-in for
// node-pty through the real hidden terminal and the real adapter. Guards what must never happen: a key
// pressed on the sign-in screen (it starts a login), a prompt sent to a model, a terminal left open.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HiddenTerminals } from "@mythra/exec";
import { createCursorAdapter } from "@mythra/provider-cursor";
import { createProcessLauncher, type DetectContext } from "@mythra/provider-kit";
import { afterAll, describe, expect, it, vi } from "vitest";

type Step = { out: string } | { in: string };
const { steps: RECORDED } = JSON.parse(
  readFileSync(
    new URL(
      "../../../../packages/provider-cursor/fixtures/cursor/usage-screen.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { steps: Step[] };

const dir = mkdtempSync(join(tmpdir(), "mythra-cursor-usage-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let runs = 0;

/** One read of a Cursor that prints `steps`, going on past an `in` once that was typed. */
async function read(steps: Step[], o: { limitMs?: number; auth?: object } = {}) {
  const root = join(dir, String(++runs));
  const authFile = join(root, "Roaming", "Cursor", "auth.json");
  if (o.auth) {
    mkdirSync(dirname(authFile), { recursive: true });
    writeFileSync(authFile, JSON.stringify(o.auth));
  }
  const typed: string[] = [];
  const seen = {
    opened: 0,
    killed: 0,
    cwd: "",
    args: [] as string[],
    env: {} as NodeJS.ProcessEnv,
  };
  const terminals = new HiddenTerminals({
    loadPty: async () => ({
      spawn(_file, args, { cwd, env }) {
        Object.assign(seen, { opened: seen.opened + 1, cwd, args, env });
        let data = (_: string) => {};
        let exit = (_: { exitCode: number }) => {};
        const left = [...steps];
        const play = () => {
          for (let s = left[0]; s && "out" in s; s = left[0]) {
            left.shift();
            data(s.out);
          }
        };
        queueMicrotask(play);
        return {
          pid: 0,
          onData: (l) => {
            data = l;
          },
          onExit: (l) => {
            exit = l;
          },
          write(text) {
            typed.push(text);
            const next = left[0];
            if (!next || !("in" in next) || next.in !== text) return;
            left.shift();
            queueMicrotask(play);
          },
          resize() {},
          kill() {
            seen.killed++;
            exit({ exitCode: 1 });
          },
        };
      },
    }),
  });
  const env = {
    APPDATA: join(root, "Roaming"),
    SYSTEMROOT: "C:\\Windows",
    USERPROFILE: join(root, "user"),
    PATH: "C:\\Program Files\\Git\\cmd",
    CURSOR_API_KEY: "never",
  };
  const adapter = createCursorAdapter({
    command: { path: "node.exe", args: ["index.js", "acp"], version: "2026.08.11-fake" },
    home: join(root, "mythra"),
    homeDir: join(root, "user"),
    platform: "win32",
    userEnv: env,
    ...(o.limitMs ? { usageLimitMs: o.limitMs } : {}),
  });
  const ctx: DetectContext = {
    env,
    platform: "win32",
    homeDir: join(root, "user"),
    launcher: createProcessLauncher(),
    terminal: (t) => terminals.open(t),
  };
  const result = await adapter.limits?.read(ctx).catch((e: Error) => e.message);
  return { result, typed, seen, root };
}

const before = (steps: Step[], input: string) =>
  steps.slice(
    0,
    steps.findIndex((s) => "in" in s && s.in === input),
  );
const screen = (text: string): Step[] => [{ out: text.replaceAll("\n", "\r\n") }];

// The program gets Windows' folders and paths; the read isn't offered anywhere else.
describe.runIf(process.platform === "win32")("Cursor's usage read", () => {
  it("runs /usage in a folder and a home of Mythra's, and leaves nothing", async () => {
    // quirk: CURSOR-034
    // The screen leaves the year out, so the recorded date needs its own time of year.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-29T12:00:00Z") });
    const { result, typed, seen, root } = await read(RECORDED);
    expect(result).toMatchObject({
      kind: "snapshot",
      windows: [
        { window: "monthly", usedPercent: 42, resetsAt: expect.stringMatching(/^2027-01-1[23]T/) },
        { window: "monthly Auto", usedPercent: 57 },
        { window: "monthly API", usedPercent: 8 },
      ],
    });
    expect(typed).toEqual(["/usage", "\r"]);
    expect(seen.args).toEqual(["index.js", "--trust", "--disable-auto-update"]);
    const own = join(root, "mythra", "usage");
    expect(seen.cwd).toBe(join(own, "catalog"));
    expect(seen.env).toMatchObject({
      USERPROFILE: join(own, "home"),
      CURSOR_CONFIG_DIR: join(own, "config"),
      CURSOR_DATA_DIR: join(own, "data"),
      PATH: "C:\\Windows\\System32",
      NO_OPEN_BROWSER: "1",
    });
    expect(seen.env.CURSOR_API_KEY).toBeUndefined();
    expect(seen.killed).toBe(1);
    expect(existsSync(own)).toBe(false);
  });

  it.each<[string, Step[], string]>([
    ["signed out", screen("Cursor Agent\n\nPress any key to log in..."), "signed out"],
    ["at a question", screen("Workspace Trust Required\n\n[a] Trust this workspace"), "a question"],
  ])("types nothing when Cursor is %s", async (_, steps, problem) => {
    const { result, typed, seen } = await read(steps);
    expect(result).toContain(problem);
    expect(typed).toEqual([]);
    expect(seen.killed).toBe(1);
  });

  it("never presses Enter when Cursor has no such command, and gives up at its limit", async () => {
    const { result, typed, seen } = await read(before(RECORDED, "/usage"), { limitMs: 50 });
    expect(result).toContain("never showed the usage command");
    expect(typed).toEqual(["/usage"]);
    expect(seen.killed).toBe(1);
  });

  it("never starts Cursor while its saved sign-in holds an API key", async () => {
    // quirk: CURSOR-004
    const { result, seen } = await read(RECORDED, { auth: { apiKey: "crsr_x" } });
    expect(result).toContain("holds an API key");
    expect(seen.opened).toBe(0);
  });
});
