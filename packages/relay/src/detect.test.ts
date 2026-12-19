import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectRelay } from "./detect.ts";
import { relayConfigDir } from "./env.ts";
import { syncNow } from "./sync.ts";
import {
  type Fixture,
  linkDir,
  makeFixture,
  write,
  writeHelper,
  writeLibrary,
  writeSettings,
  writeSkill,
  writeState,
} from "./test-fixtures.ts";

let fx: Fixture;
beforeEach(() => {
  fx = makeFixture();
});
afterEach(() => fx.cleanup());

describe("detectRelay", () => {
  it("reports nothing when Relay is absent", async () => {
    const d = await detectRelay({ env: fx.env });
    expect(d.configured).toMatchObject({ ok: false, settingsFile: "missing", settings: null });
    expect(d.helper.present).toBe(false);
    expect(d.library).toMatchObject({ valid: false, status: "not-configured", skillCount: 0 });
    expect(d.deployedSkills).toEqual([]);
    expect(d.lastKnownSync.at).toBeNull();
  });

  it("never treats a helper marker alone as setup", async () => {
    writeHelper(fx.claudeSkills);
    const d = await detectRelay({ env: fx.env });
    expect(d.helper.present).toBe(true);
    expect(d.configured.ok).toBe(false);
    expect(d.library.valid).toBe(false);
  });

  it("separates configured, an empty library and the helper (this PC today)", async () => {
    writeSettings(fx);
    writeLibrary(fx);
    writeState(fx, { linkRegistry: {}, peers: [] });
    writeHelper(fx.claudeSkills);
    writeHelper(fx.agentsSkills);
    // A user folder named like the helper, without the marker, is not the helper.
    writeSkill(join(fx.codexSkills, "agent-relay"));
    const d = await detectRelay({ env: fx.env });
    expect(d.configured.ok).toBe(true);
    expect(d.library).toMatchObject({ valid: true, skillCount: 0 });
    expect(d.library.options).toEqual({
      defaultInvocation: "auto",
      manualMode: "builtin",
      instructionsBlock: false,
    });
    expect(d.deployedSkills).toEqual([]);
    expect(d.helper.roots.map((r) => [r.root, r.agents, r.present])).toEqual([
      [fx.claudeSkills, ["claude"], true],
      [fx.agentsSkills, ["codex"], true],
      [fx.codexSkills, [], false],
    ]);
  });

  it("reports unreadable settings and an invalid library without guessing", async () => {
    write(join(fx.configDir, "settings.json"), "{ not json");
    expect((await detectRelay({ env: fx.env })).configured.settingsFile).toBe("unreadable");
    writeSettings(fx);
    write(join(fx.library, "library.json"), JSON.stringify({ skills: {} }));
    const d = await detectRelay({ env: fx.env });
    expect(d.configured.ok).toBe(true);
    expect(d.library).toMatchObject({ valid: false, status: "invalid" });
  });

  it("checks each recorded deployment and rejects records outside the agent's folder", async () => {
    writeSettings(fx);
    writeLibrary(fx);
    const pdf = writeSkill(join(fx.library, "skills", "docs", "pdf-tools"));
    linkDir(pdf, join(fx.claudeSkills, "pdf-tools"));
    writeSkill(join(fx.agentsSkills, "pdf-tools"));
    const elsewhere = writeSkill(join(fx.root, "elsewhere"));
    linkDir(elsewhere, join(fx.claudeSkills, "repointed"));
    writeState(fx, {
      linkRegistry: {
        "claude/pdf-tools": { target: join(fx.claudeSkills, "pdf-tools"), mode: "junction" },
        "codex/pdf-tools": { target: join(fx.agentsSkills, "pdf-tools"), mode: "copy" },
        "claude/repointed": { target: join(fx.claudeSkills, "repointed"), mode: "junction" },
        "claude/gone": { target: join(fx.claudeSkills, "gone"), mode: "junction" },
        "claude/escape": { target: join(fx.home, ".ssh"), mode: "junction" },
        "claude/..": { target: fx.home, mode: "junction" },
      },
    });
    const d = await detectRelay({ env: fx.env });
    const status = Object.fromEntries(
      d.deployedSkills.map((s) => [`${s.agent}/${s.skillId}`, s.status]),
    );
    expect(status).toEqual({
      "claude/pdf-tools": "linked",
      "codex/pdf-tools": "copied",
      "claude/repointed": "repointed",
      "claude/gone": "missing",
      "claude/escape": "rejected",
      "claude/..": "rejected",
    });
    expect(d.library.skillCount).toBe(1);
  });

  it("takes the last known sync from git fetches and peers, not from the app's heartbeat", async () => {
    writeSettings(fx);
    writeLibrary(fx);
    writeState(fx, {
      peers: [
        { id: "a", name: "Mac", lastSync: "2026-12-01T10:00:00Z" },
        { id: "b", name: "Laptop", lastSync: "2026-12-02T10:00:00Z" },
      ],
    });
    write(
      join(fx.library, "machines", "m1", "machine.json"),
      JSON.stringify({ lastSeen: "2026-12-19T00:00:00Z" }),
    );
    const d = await detectRelay({ env: fx.env });
    expect(d.lastKnownSync).toMatchObject({
      at: "2026-12-02T10:00:00Z",
      peerSyncAt: "2026-12-02T10:00:00Z",
      appSeenAt: "2026-12-19T00:00:00Z",
      peers: 2,
    });
    mkdirSync(join(fx.library, ".git"), { recursive: true });
    write(join(fx.library, ".git", "FETCH_HEAD"), "x");
    const later = await detectRelay({ env: fx.env });
    expect(later.lastKnownSync.gitFetchAt).not.toBeNull();
    expect(later.lastKnownSync.at).toBe(later.lastKnownSync.gitFetchAt);
  });

  it("finds Relay's config in Roaming AppData on Windows and Application Support on macOS", () => {
    expect(relayConfigDir({ home: "/u", platform: "darwin" })).toBe(
      join("/u", "Library", "Application Support", "com.mythra.agentrelay"),
    );
    expect(
      relayConfigDir({ home: "C:/u", platform: "win32", appData: "C:/u/AppData/Roaming" }),
    ).toBe(join("C:/u/AppData/Roaming", "com.mythra.agentrelay"));
  });
});

describe("syncNow", () => {
  it("runs nothing without Relay's helper, even if a same-named folder exists", async () => {
    writeHelper(fx.claudeSkills, false);
    let ran = false;
    const report = await syncNow({
      env: fx.env,
      run: async () => {
        ran = true;
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      },
    });
    expect(report).toMatchObject({ ran: false, reason: "no-helper" });
    expect(ran).toBe(false);
  });

  it("runs the platform's helper script with a time limit and returns its report", async () => {
    writeHelper(fx.agentsSkills);
    const calls: [string, string[], number][] = [];
    const run = async (cmd: string, args: string[], timeout: number) => {
      calls.push([cmd, args, timeout]);
      return { exitCode: 0, stdout: "Synced. 1 new skill.\n", stderr: "", timedOut: false };
    };
    const win = await syncNow({ env: fx.env, run, timeoutMs: 5000 });
    expect(win).toMatchObject({ ran: true, ok: true, report: "Synced. 1 new skill." });
    expect(calls[0]?.[0]).toBe("powershell.exe");
    expect(calls[0]?.[1].slice(-2)).toEqual([
      join(fx.agentsSkills, "agent-relay", "scripts", "relay.ps1"),
      "sync",
    ]);
    expect(calls[0]?.[2]).toBe(5000);
    await syncNow({ env: { ...fx.env, platform: "darwin" }, run });
    expect(calls[1]?.[1]).toEqual([
      join(fx.agentsSkills, "agent-relay", "scripts", "relay.sh"),
      "sync",
    ]);
    const slow = await syncNow({
      env: fx.env,
      run: async () => ({ exitCode: null, stdout: "", stderr: "", timedOut: true }),
    });
    expect(slow).toMatchObject({ ran: true, ok: false, timedOut: true });
  });
});
