import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveSkills, skillsIndexFor } from "./skills.ts";
import {
  canSymlinkDirs,
  type Fixture,
  linkDir,
  makeFixture,
  trySymlinkDir,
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

const named = async (opts: Parameters<typeof resolveSkills>[0], name: string) =>
  (await resolveSkills(opts)).skills.filter((s) => s.name === name);

/** Relay set up with one library skill `pdf-tools` deployed to both agents with `link`. */
function relayWithLinkedSkill(link: (target: string, path: string) => void): string {
  writeSettings(fx);
  writeLibrary(fx, { skills: { "pdf-tools": { agents: ["claude", "codex"], machines: "all" } } });
  const skill = writeSkill(join(fx.library, "skills", "docs", "pdf-tools"));
  link(skill, join(fx.claudeSkills, "pdf-tools"));
  link(skill, join(fx.agentsSkills, "pdf-tools"));
  writeState(fx, {
    linkRegistry: {
      "claude/pdf-tools": { target: join(fx.claudeSkills, "pdf-tools"), mode: "junction" },
      "codex/pdf-tools": { target: join(fx.agentsSkills, "pdf-tools"), mode: "junction" },
    },
  });
  return skill;
}

describe("resolveSkills", () => {
  it("finds nothing and needs nothing without Relay or skills", async () => {
    const res = await resolveSkills({ env: fx.env, checkout: fx.checkout });
    expect(res.skills).toEqual([]);
    expect(res.relay).toEqual({ configured: false, libraryPath: null, libraryValid: false });
  });

  it("lists a skill linked through junctions once, with its Relay origin", async () => {
    relayWithLinkedSkill(linkDir);
    // The user's own extra junction to the same folder is still the same skill.
    linkDir(join(fx.library, "skills", "docs", "pdf-tools"), join(fx.codexSkills, "pdf"));
    const [skill, ...rest] = await named({ env: fx.env }, "pdf-tools");
    expect(rest).toEqual([]);
    expect(skill?.locations.map((l) => l.root).sort()).toEqual([
      "agents-user",
      "claude-user",
      "codex-home",
      "relay-library",
    ]);
    expect(skill?.native).toEqual({ claude: true, codex: true });
    expect(skill?.needsInjection).toEqual({ claude: false, codex: false });
    expect(skill?.relay).toMatchObject({
      id: "pdf-tools",
      folder: "docs",
      targets: ["claude", "codex"],
      deployment: { claude: "linked", codex: "linked" },
    });
    expect(skill?.description).toBe("Does pdf-tools.");
    expect(skill?.conflicts).toEqual([]);
  });

  it.runIf(canSymlinkDirs())("treats a symlinked skill like a junction", async () => {
    relayWithLinkedSkill((t, p) => {
      if (!trySymlinkDir(t, p)) throw new Error("symlink failed");
    });
    const [skill, ...rest] = await named({ env: fx.env }, "pdf-tools");
    expect(rest).toEqual([]);
    expect(skill?.locations.filter((l) => l.via === "link")).toHaveLength(2);
    expect(skill?.native).toEqual({ claude: true, codex: true });
  });

  it("folds Relay's copies into their library skill", async () => {
    writeSettings(fx, { extra: { linkMode: "copy" } });
    writeLibrary(fx, { skills: { notes: {} } });
    writeSkill(join(fx.library, "skills", "notes"));
    writeSkill(join(fx.claudeSkills, "notes"));
    writeSkill(join(fx.agentsSkills, "notes"));
    writeState(fx, {
      linkRegistry: {
        "claude/notes": { target: join(fx.claudeSkills, "notes"), mode: "copy" },
        "codex/notes": { target: join(fx.agentsSkills, "notes"), mode: "copy" },
      },
    });
    const [skill, ...rest] = await named({ env: fx.env }, "notes");
    expect(rest).toEqual([]);
    expect(skill?.locations.filter((l) => l.via === "copy")).toHaveLength(2);
    expect(skill?.relay?.deployment).toEqual({ claude: "copied", codex: "copied" });
    expect(skill?.native).toEqual({ claude: true, codex: true });
  });

  it("follows a moved library", async () => {
    relayWithLinkedSkill(linkDir);
    const moved = join(fx.root, "Agent Relay");
    writeSettings(fx, { libraryPath: moved });
    writeLibrary(fx, { path: moved, skills: { "pdf-tools": {}, review: {} } });
    writeSkill(join(moved, "skills", "review"));
    const res = await resolveSkills({ env: fx.env });
    expect(res.relay.libraryPath).toBe(moved);
    const review = res.skills.find((s) => s.name === "review");
    expect(review?.relay?.libraryPath).toBe(moved);
    // Not linked yet: both agents are meant to see it, so the engine lists it for them.
    expect(review?.needsInjection).toEqual({ claude: true, codex: true });
    // The old library's junctions still resolve, but that skill no longer comes from Relay.
    expect(res.skills.find((s) => s.name === "pdf-tools")?.relay).toBeNull();
  });

  it("flags two different skills with one name only when a provider sees both", async () => {
    writeSkill(join(fx.claudeSkills, "review"));
    writeSkill(join(fx.checkout, ".claude", "skills", "code-review"), { name: "Review" });
    writeSkill(join(fx.agentsSkills, "review"));
    const res = await resolveSkills({ env: fx.env, checkout: fx.checkout });
    const byRoot = Object.fromEntries(res.skills.map((s) => [s.sourceRoot, s.conflicts.length]));
    expect(byRoot).toEqual({ "claude-user": 1, "claude-project": 1, "agents-user": 0 });
  });

  it("keeps manual-only skills out of every automatic index", async () => {
    writeSettings(fx);
    writeLibrary(fx, { skills: { deploy: { invocation: "manual" }, lint: {} } });
    for (const id of ["deploy", "lint"]) {
      const dir = writeSkill(join(fx.library, "skills", id), { manual: id === "deploy" });
      linkDir(dir, join(fx.claudeSkills, id));
      linkDir(dir, join(fx.agentsSkills, id));
    }
    writeSkill(join(fx.claudeSkills, "own-manual"), { manual: true });
    for (const isolated of [false, true]) {
      const res = await resolveSkills({
        env: fx.env,
        isolated: { claude: isolated, codex: isolated },
      });
      const deploy = res.skills.find((s) => s.name === "deploy");
      expect(deploy?.invocation).toEqual({ claude: "manual", codex: "manual" });
      expect(deploy?.needsInjection).toEqual({ claude: false, codex: false });
      for (const p of ["claude", "codex"] as const) {
        const names = skillsIndexFor(p, res).map((e) => e.name);
        expect(names).not.toContain("deploy");
        expect(names).not.toContain("own-manual");
      }
    }
    // Isolated Claude loads nothing itself, so the automatic `lint` is injected; `deploy` isn't.
    const iso = await resolveSkills({ env: fx.env, isolated: { claude: true } });
    expect(skillsIndexFor("claude", iso).map((e) => e.name)).toEqual(["lint"]);
  });

  it("keeps by-name skills Relay leaves unlinked in instructions mode out of the index", async () => {
    writeSettings(fx);
    writeLibrary(fx, {
      options: { defaultInvocation: "manual", manualMode: "instructions" },
      skills: { secret: {} },
    });
    writeSkill(join(fx.library, "skills", "secret"), { manual: true });
    const res = await resolveSkills({ env: fx.env });
    const s = res.skills.find((x) => x.name === "secret");
    expect(s?.intended).toEqual({ claude: true, codex: true });
    expect(s?.native).toEqual({ claude: false, codex: false });
    expect(s?.needsInjection).toEqual({ claude: false, codex: false });
    expect(skillsIndexFor("claude", res)).toEqual([]);
  });

  it("rejects path escapes and link cycles", async () => {
    writeSettings(fx);
    writeLibrary(fx);
    const outside = writeSkill(join(fx.root, "outside", "steal"));
    linkDir(outside, join(fx.checkout, ".claude", "skills", "steal"));
    writeSkill(join(fx.checkout, ".claude", "skills", "fine"));
    linkDir(join(fx.home, ".claude"), join(fx.claudeSkills, "loop"));
    linkDir(outside, join(fx.library, "skills", "linked-in"));
    mkdirSync(fx.agentsSkills, { recursive: true });
    writeState(fx, {
      linkRegistry: { "codex/x": { target: join(fx.home, ".ssh"), mode: "copy" } },
    });
    const res = await resolveSkills({ env: fx.env, checkout: fx.checkout });
    expect(res.skills.map((s) => s.name)).toEqual(["fine"]);
    expect(res.problems.map((p) => p.kind).sort()).toEqual([
      "cycle",
      "escape",
      "link-in-library",
      "unsafe-registry",
    ]);
  });
});
