// Guards: edits never rewrite a file's line endings or BOM; a stale revision never overwrites; the
// write API can't be pointed outside the project's instruction files; AGENTS.md and CLAUDE.md that
// differ are never linked without an explicit choice.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverInstructions, writeInstructionFile } from "./instructions.ts";
import { linkInstructions, readSyncFiles } from "./sync.ts";
import { readTextFile, writeTextFile } from "./textfile.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mythra-pc-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Windows makes file links only in developer mode or as an admin; those tests run where it can.
function canLink(): boolean {
  const at = mkdtempSync(join(tmpdir(), "mythra-link-"));
  try {
    symlinkSync("a", join(at, "b"), "file");
    return true;
  } catch {
    return false;
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}

const BOM = "﻿";

describe("text files", () => {
  it("keeps CRLF and the BOM when the user edits LF text", async () => {
    const p = join(dir, "AGENTS.md");
    writeFileSync(p, `${BOM}# Rules\r\n\r\n- one\r\n`);
    const before = await readTextFile(p);
    expect(before).toMatchObject({ text: "# Rules\n\n- one\n", eol: "crlf", bom: true });
    const r = await writeTextFile(p, `${before.text}- two\n`, before.revision);
    expect(r.status).toBe("written");
    expect(readFileSync(p, "utf8")).toBe(`${BOM}# Rules\r\n\r\n- one\r\n- two\r\n`);
  });

  it("refuses a write based on a revision that's no longer on disk", async () => {
    const p = join(dir, "CLAUDE.md");
    writeFileSync(p, "mine\n");
    const seen = await readTextFile(p);
    writeFileSync(p, "edited in another editor\n");
    const r = await writeTextFile(p, "overwrite\n", seen.revision);
    expect(r.status).toBe("conflict");
    expect(readFileSync(p, "utf8")).toBe("edited in another editor\n");
    // "Create" (expected null) when someone created the file meanwhile is a conflict too.
    expect((await writeTextFile(p, "new\n", null)).status).toBe("conflict");
  });

  it("writes only instruction files inside the project", async () => {
    const refused = async (rel: string) => (await writeInstructionFile(dir, rel, "x", null)).status;
    expect(await refused("../AGENTS.md")).toBe("refused");
    expect(await refused("src/index.ts")).toBe("refused");
    expect(await refused(".git/CLAUDE.md")).toBe("refused");
    expect(await refused("pkg/.claude/CLAUDE.md")).toBe("written");
  });

  it.skipIf(!canLink())("never writes through a link that leaves the project", async () => {
    const project = join(dir, "project");
    mkdirSync(project);
    writeFileSync(join(dir, "outside.md"), "someone else's\n");
    symlinkSync(join(dir, "outside.md"), join(project, "AGENTS.md"), "file");
    const seen = await readTextFile(join(project, "AGENTS.md"));
    const r = await writeInstructionFile(project, "AGENTS.md", "mine\n", seen.revision);
    expect(r.status).toBe("refused");
    expect(readFileSync(join(dir, "outside.md"), "utf8")).toBe("someone else's\n");
  });
});

describe("AGENTS.md and CLAUDE.md sync", () => {
  it("never links diverged files without a resolution, and keepBoth loses nothing", async () => {
    writeFileSync(join(dir, "AGENTS.md"), "shared rules\n");
    writeFileSync(join(dir, "CLAUDE.md"), "claude-only notes\n");
    const { status } = await readSyncFiles(dir);
    expect(status.state).toBe("diverged");
    const expected = { agents: status.agents.revision, claude: status.claude.revision };

    expect((await linkInstructions(dir, { expected })).status).toBe("needsResolution");
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("claude-only notes\n");

    const stale = { agents: expected.agents, claude: null };
    const conflict = await linkInstructions(dir, { expected: stale, resolution: "useAgents" });
    expect(conflict.status).toBe("conflict");

    const r = await linkInstructions(dir, { expected, resolution: "keepBoth" });
    expect(r).toMatchObject({ status: "linked", sync: { state: "linked" } });
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n\nclaude-only notes\n");
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe("shared rules\n");
  });

  it.skipIf(!canLink())(
    "leaves the rules alone when CLAUDE.md is a link to AGENTS.md",
    async () => {
      writeFileSync(join(dir, "AGENTS.md"), "shared rules\n");
      symlinkSync("AGENTS.md", join(dir, "CLAUDE.md"), "file");
      const { status } = await readSyncFiles(dir);
      const expected = { agents: status.agents.revision, claude: status.claude.revision };
      expect((await linkInstructions(dir, { expected })).status).toBe("unchanged");
      expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe("shared rules\n");
    },
  );

  it("shows AGENTS.md as imported for Claude once CLAUDE.md links it", async () => {
    writeFileSync(join(dir, "AGENTS.md"), "rules\r\n");
    mkdirSync(join(dir, "pkg"));
    writeFileSync(join(dir, "pkg", "CLAUDE.md"), "nested\n");
    const env = { home: join(dir, "home"), platform: process.platform };
    const { status } = await readSyncFiles(dir);
    const expected = { agents: status.agents.revision, claude: null };
    expect((await linkInstructions(dir, { expected })).status).toBe("linked");
    // The new CLAUDE.md follows AGENTS.md's CRLF style.
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\r\n");

    const view = await discoverInstructions(dir, { env });
    const byRel = Object.fromEntries(view.layers.map((l) => [l.relPath, l.loads]));
    expect(byRel["AGENTS.md"]).toEqual({ claude: "imported", codex: "startup" });
    expect(byRel["CLAUDE.md"]).toEqual({ claude: "startup", codex: "no" });
    expect(byRel["pkg/CLAUDE.md"]).toEqual({ claude: "onDemand", codex: "no" });
  });
});
