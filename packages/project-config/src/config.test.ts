// Guards: a read-modify-write keeps keys this version doesn't know; older files migrate and newer
// ones are never overwritten; one broken section doesn't block the rest; layers merge in order and
// every value says where it came from.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type Migration,
  migrateConfig,
  PROJECT_CONFIG_FILE,
  readProjectConfig,
  updateProjectConfig,
} from "./config-file.ts";
import { resolveAgentConfig } from "./resolve.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mythra-pc-"));
  mkdirSync(join(dir, ".mythra"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = () => join(dir, PROJECT_CONFIG_FILE);
const onDisk = () => JSON.parse(readFileSync(file(), "utf8"));

async function revision(): Promise<string | null> {
  const r = await readProjectConfig(dir);
  return r.status === "ok" ? r.revision : null;
}

describe("project config file", () => {
  it("keeps unknown keys at every level through an update", async () => {
    writeFileSync(
      file(),
      JSON.stringify({
        version: 1,
        futureTopLevel: { keep: true },
        subagents: { maxDepth: 1, futureLimit: 7 },
      }),
    );
    const r = await updateProjectConfig(dir, { subagents: { maxDepth: 2 } }, await revision());
    expect(r.status).toBe("written");
    expect(onDisk()).toEqual({
      version: 1,
      futureTopLevel: { keep: true },
      subagents: { maxDepth: 2, futureLimit: 7 },
    });
  });

  it("migrates older versions and refuses to write a newer one", async () => {
    const migrations: Record<number, Migration> = {
      1: (raw) => ({ ...raw, renamed: raw.old ?? null }),
    };
    const up = migrateConfig({ version: 1, old: "x", other: 1 }, migrations, 2);
    expect(up).toMatchObject({ newer: false, raw: { version: 2, renamed: "x", other: 1 } });

    writeFileSync(file(), JSON.stringify({ version: 99, access: "full", newThing: {} }));
    const read = await readProjectConfig(dir);
    expect(read).toMatchObject({ status: "ok", newer: true, settings: { access: "full" } });
    const r = await updateProjectConfig(dir, { access: "ask" }, await revision());
    expect(r).toEqual({ status: "newerVersion", version: 99 });
    expect(onDisk().access).toBe("full");
  });

  it("ignores a broken section but still updates the others", async () => {
    writeFileSync(
      file(),
      JSON.stringify({ version: 1, access: "sudo", followUps: { maxPending: 3 } }),
    );
    const read = await readProjectConfig(dir);
    expect(read).toMatchObject({ status: "ok", settings: { followUps: { maxPending: 3 } } });
    expect(read.status === "ok" && read.problems.map((p) => p.path)).toEqual(["access"]);
    const r = await updateProjectConfig(dir, { followUps: { maxPending: 5 } }, await revision());
    expect(r.status).toBe("written");
    expect(
      (await updateProjectConfig(dir, { followUps: { maxPending: -1 } }, await revision())).status,
    ).toBe("invalid");
  });
});

describe("resolveAgentConfig", () => {
  it("merges built-in → preset → project → personal and records each origin", () => {
    const r = resolveAgentConfig({
      project: {
        preset: "careful",
        roles: { main: { provider: "claude", model: "opus" } },
        subagents: { maxActiveChildren: 3 },
      },
      personal: { preset: "fast", access: "full", roles: { review: { provider: "codex" } } },
    });
    expect(r.preset).toEqual({ id: "fast", label: "Fast" });
    expect(r.effective.access).toBe("full");
    expect(r.origins.access).toEqual({ source: "personal" });
    expect(r.effective.subagents).toMatchObject({
      maxDepth: 1,
      maxActiveChildren: 3,
      maxLaunchesPerRun: 50,
    });
    expect(r.origins["subagents.maxDepth"]).toEqual({ source: "preset", presetId: "fast" });
    expect(r.origins["subagents.maxActiveChildren"]).toEqual({ source: "project" });
    expect(r.origins["subagents.maxLaunchesPerRun"]).toEqual({ source: "builtin" });
    // Roles inherit from main, but a role on another provider never takes main's model or effort.
    expect(r.effective.roles.test).toEqual({ provider: "claude", model: "opus", effort: "low" });
    expect(r.origins["roles.test.model"]).toEqual({ source: "project", inheritedFrom: "main" });
    expect(r.effective.roles.review).toEqual({ provider: "codex" });
  });

  it("reports an unknown preset and a bad personal override instead of failing", () => {
    const r = resolveAgentConfig({ project: { preset: "gone" }, personal: { access: 3 } });
    expect(r.preset).toBeNull();
    expect(r.effective.access).toBe("ask");
    expect(r.problems.map((p) => `${p.source}:${p.path}`)).toEqual([
      "personal:access",
      "project:preset",
    ]);
  });
});
