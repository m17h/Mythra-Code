import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Provider } from "./env.ts";
import { INJECT_FILE_CAP, INJECT_TOTAL_CAP, resolveInstructions } from "./instructions.ts";
import { buildWhatThisAgentSees } from "./sees.ts";
import {
  type Fixture,
  linkDir,
  makeFixture,
  write,
  writeHelper,
  writeLibrary,
  writeSettings,
  writeSkill,
} from "./test-fixtures.ts";

let fx: Fixture;
beforeEach(() => {
  fx = makeFixture();
});
afterEach(() => fx.cleanup());

function countBy<T>(xs: T[]): Map<T, number> {
  const m = new Map<T, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
}

describe("every skill and instruction is visible exactly once", () => {
  function setup() {
    writeSettings(fx);
    writeLibrary(fx, { skills: { shared: {} } });
    const shared = writeSkill(join(fx.library, "skills", "shared"));
    linkDir(shared, join(fx.claudeSkills, "shared"));
    linkDir(shared, join(fx.agentsSkills, "shared"));
    writeHelper(fx.claudeSkills);
    writeHelper(fx.agentsSkills);
    writeSkill(join(fx.claudeSkills, "claude-only"));
    writeSkill(join(fx.codexSkills, "codex-home-only"));
    writeSkill(join(fx.agentsSkills, "agents-only"));
    writeSkill(join(fx.checkout, ".claude", "skills", "proj-claude"));
    writeSkill(join(fx.checkout, ".agents", "skills", "proj-codex"));
    write(join(fx.home, ".claude", "CLAUDE.md"), "# Claude global\n");
    write(join(fx.home, ".codex", "AGENTS.md"), "# Codex global\n");
    write(join(fx.checkout, "CLAUDE.md"), "# Project\n");
    write(join(fx.checkout, "CLAUDE.local.md"), "# Local\n");
    write(join(fx.checkout, "AGENTS.md"), "# Project\n");
  }

  const expected: Record<Provider, { skills: string[]; files: string[] }> = {
    claude: {
      skills: ["agent-relay", "claude-only", "proj-claude", "shared"],
      files: [".claude/CLAUDE.md", "repo/CLAUDE.md", "repo/CLAUDE.local.md"],
    },
    codex: {
      skills: ["agent-relay", "agents-only", "codex-home-only", "proj-codex", "shared"],
      files: [".codex/AGENTS.md", "repo/AGENTS.md"],
    },
  };

  for (const provider of ["claude", "codex"] as const) {
    for (const isolated of [false, true]) {
      it(`${provider}, ${isolated ? "isolated" : "native"}`, async () => {
        setup();
        const seen = await buildWhatThisAgentSees(provider, fx.checkout, { env: fx.env, isolated });
        const native = seen.skills.filter((s) => s.load === "native").map((s) => s.name);
        const injected = seen.injection.skillsIndex.map((s) => s.name);
        const counts = countBy([...native, ...injected]);
        expect([...counts.keys()].sort()).toEqual(expected[provider].skills);
        expect([...counts.values()].every((n) => n === 1)).toBe(true);
        expect(seen.skills.every((s) => s.conflicts.length === 0)).toBe(true);

        const files = seen.instructions.map((l) =>
          l.path.slice(fx.root.length + 1).replace(/\\/g, "/"),
        );
        expect(files.map((f) => f.replace(/^home\//, ""))).toEqual(expected[provider].files);
        for (const l of seen.instructions) expect(l.native).toBe(l.injection === null);

        if (!isolated) {
          expect(injected).toEqual([]);
          expect(seen.instructions.every((l) => l.native)).toBe(true);
        } else if (provider === "claude") {
          // No setting sources: Claude loads nothing itself, so everything is supplied once.
          expect(native).toEqual([]);
          expect(seen.instructions.every((l) => l.injection)).toBe(true);
        } else {
          // A private CODEX_HOME: only the user's Codex home layers need supplying.
          expect(injected.sort()).toEqual(["codex-home-only"]);
          expect(seen.instructions.filter((l) => l.injection).map((l) => l.scope)).toEqual([
            "global",
          ]);
        }
      });
    }
  }
});

describe("resolveInstructions", () => {
  it("caps injected content at 128 KiB per file and 256 KiB in total", async () => {
    write(join(fx.home, ".claude", "CLAUDE.md"), "g".repeat(200 * 1024));
    write(join(fx.checkout, "CLAUDE.md"), "p".repeat(100 * 1024));
    write(join(fx.checkout, ".claude", "CLAUDE.md"), "q".repeat(50 * 1024));
    write(join(fx.checkout, "CLAUDE.local.md"), "l".repeat(10));
    const res = await resolveInstructions({
      env: fx.env,
      checkout: fx.checkout,
      providers: ["claude"],
      isolated: { claude: true },
    });
    const sizes = res.layers.map((l) => [
      l.injection?.content.length ?? null,
      l.injection?.truncated ?? null,
      l.omitted,
    ]);
    expect(sizes).toEqual([
      [INJECT_FILE_CAP, true, false],
      [100 * 1024, false, false],
      [INJECT_TOTAL_CAP - INJECT_FILE_CAP - 100 * 1024, true, false],
      [null, null, true],
    ]);
    expect(res.injectedBytes.claude).toBe(INJECT_TOTAL_CAP);
  });

  it("follows Codex's override files and its repo-root-down order", async () => {
    write(join(fx.home, ".codex", "AGENTS.md"), "plain");
    write(join(fx.home, ".codex", "AGENTS.override.md"), "override");
    write(join(fx.checkout, "AGENTS.md"), "root");
    write(join(fx.checkout, "pkg", "AGENTS.md"), "pkg");
    write(join(fx.checkout, "pkg", "AGENTS.override.md"), "pkg override");
    const res = await resolveInstructions({
      env: fx.env,
      checkout: join(fx.checkout, "pkg"),
      providers: ["codex"],
    });
    expect(res.layers.map((l) => l.path)).toEqual([
      join(fx.home, ".codex", "AGENTS.override.md"),
      join(fx.checkout, "AGENTS.md"),
      join(fx.checkout, "pkg", "AGENTS.override.md"),
    ]);
  });

  it("injects a Relay global file the provider doesn't read, and marks Relay's block", async () => {
    const custom = join(fx.root, "Dropbox", "AGENTS.md");
    writeSettings(fx, { codex: { globalFilePath: custom } });
    write(custom, "# Mine\n<!-- agent-relay:start -->\nskills\n<!-- agent-relay:end -->\n");
    const res = await resolveInstructions({ env: fx.env, providers: ["codex"] });
    expect(res.layers).toMatchObject([
      {
        source: "relay-global",
        path: custom,
        native: false,
        needsInjection: true,
        relayBlock: true,
      },
    ]);
    writeSettings(fx, { codex: { globalFilePath: custom, enabled: false } });
    expect((await resolveInstructions({ env: fx.env, providers: ["codex"] })).layers).toEqual([]);
  });
});
