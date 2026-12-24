// Moving folders in Agent Relay: the resolution follows at once and the watcher re-arms.
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildWhatThisAgentSees } from "./sees.ts";
import { resolveSkills, skillsIndexFor } from "./skills.ts";
import {
  type Fixture,
  linkDir,
  makeFixture,
  writeLibrary,
  writeSettings,
  writeSkill,
} from "./test-fixtures.ts";
import { onRelayChange, type RelayChange } from "./watch.ts";

let fx: Fixture;
const closers: (() => void)[] = [];
beforeEach(() => {
  fx = makeFixture();
});
afterEach(() => {
  for (const c of closers.splice(0)) c();
  fx.cleanup();
});

/** Relay deploys library skill `tidy` into `dir` for both agents, as Relay itself would. */
function deploy(lib: string, claudeDir: string, codexDir: string) {
  writeLibrary(fx, { path: lib, skills: { tidy: {} } });
  const skill = writeSkill(join(lib, "skills", "tidy"));
  linkDir(skill, join(claudeDir, "tidy"));
  linkDir(skill, join(codexDir, "tidy"));
}

const tidy = async () =>
  (await resolveSkills({ env: fx.env })).skills.find((s) => s.name === "tidy");

describe("Relay folder changes", () => {
  it("injects skills from a custom skillsDir the provider doesn't scan", async () => {
    const custom = join(fx.root, "Skills for Codex");
    writeSettings(fx, { codex: { skillsDir: custom } });
    deploy(fx.library, fx.claudeSkills, custom);
    const s = await tidy();
    expect(s?.native).toEqual({ claude: true, codex: false });
    expect(s?.needsInjection).toEqual({ claude: false, codex: true });
    const seen = await buildWhatThisAgentSees("codex", null, { env: fx.env });
    expect(seen.injection.skillsIndex).toEqual([
      { name: "tidy", description: "Does tidy.", path: join(s?.path ?? "", "SKILL.md") },
    ]);
    expect(seen.skills.find((x) => x.name === "tidy")?.load).toBe("injected");

    // Moved back to a folder Codex scans: native again, nothing injected.
    writeSettings(fx);
    linkDir(join(fx.library, "skills", "tidy"), join(fx.agentsSkills, "tidy"));
    expect((await tidy())?.needsInjection).toEqual({ claude: false, codex: false });
  });

  it("follows libraryPath to the new library", async () => {
    writeSettings(fx);
    deploy(fx.library, fx.claudeSkills, fx.agentsSkills);
    const moved = join(fx.root, "Agent Relay");
    writeSettings(fx, { libraryPath: moved });
    writeLibrary(fx, { path: moved, skills: { fresh: {} } });
    writeSkill(join(moved, "skills", "fresh"));
    const res = await resolveSkills({ env: fx.env });
    expect(res.relay.libraryPath).toBe(moved);
    expect(res.skills.find((s) => s.name === "fresh")?.relay?.libraryPath).toBe(moved);
    expect(skillsIndexFor("codex", res).map((e) => e.name)).toEqual(["fresh"]);
  });

  it("stops wanting a disabled agent's custom folder and wants it again when re-enabled", async () => {
    const custom = join(fx.root, "codex-skills");
    writeSettings(fx, { codex: { skillsDir: custom } });
    deploy(fx.library, fx.claudeSkills, custom);
    writeSkill(join(custom, "only-here"));
    const only = async () =>
      (await resolveSkills({ env: fx.env })).skills.find((s) => s.name === "only-here");
    expect((await only())?.needsInjection.codex).toBe(true);

    writeSettings(fx, { codex: { skillsDir: custom, enabled: false } });
    expect(await only()).toBeUndefined();
    expect((await tidy())?.intended).toEqual({ claude: true, codex: false });
    expect((await tidy())?.needsInjection.codex).toBe(false);

    writeSettings(fx, { codex: { skillsDir: custom, enabled: true } });
    expect((await only())?.needsInjection.codex).toBe(true);
    expect((await tidy())?.needsInjection.codex).toBe(true);
  });
});

describe("onRelayChange", () => {
  it("reports which Relay fields changed with a fresh resolution, and re-arms on new folders", async () => {
    writeSettings(fx);
    writeLibrary(fx);
    const events: RelayChange[] = [];
    const w = onRelayChange((c) => events.push(c), { env: fx.env, debounceMs: 10_000 });
    closers.push(w.close);
    await w.ready;
    expect(w.watched()).toContain(fx.configDir);

    const custom = join(fx.root, "custom-codex");
    writeSkill(join(custom, "lint"));
    writeSettings(fx, { codex: { skillsDir: custom } });
    const change = await w.refresh();
    expect(change.settingsChanged).toEqual(["agents.codex.skillsDir"]);
    expect(change.resolution.skills.find((s) => s.name === "lint")?.needsInjection.codex).toBe(
      true,
    );
    expect(w.watched()).toContain(custom);
    expect(events).toHaveLength(1);

    const moved = join(fx.root, "lib2");
    writeLibrary(fx, { path: moved });
    writeSettings(fx, { libraryPath: moved, codex: { skillsDir: custom, enabled: false } });
    expect((await w.refresh()).settingsChanged).toEqual(["agents.codex.enabled", "libraryPath"]);
    expect(w.watched()).toContain(moved);
    expect(w.watched()).not.toContain(custom);
  });

  it("emits when settings.json changes on disk", async () => {
    writeSettings(fx);
    writeLibrary(fx);
    const got = new Promise<RelayChange>((resolve) => {
      const w = onRelayChange(resolve, { env: fx.env, debounceMs: 20 });
      closers.push(w.close);
      // Saved again until it's heard: on a busy Mac a watch starts a moment after it says it has.
      const save = () => writeSettings(fx, { libraryPath: join(fx.root, "elsewhere") });
      void w.ready.then(() => {
        save();
        const again = setInterval(save, 500);
        closers.push(() => clearInterval(again));
      });
    });
    const change = await got;
    expect(change.settingsChanged).toEqual(["libraryPath"]);
    expect(change.paths.some((p) => p.endsWith("settings.json"))).toBe(true);
  });
});
