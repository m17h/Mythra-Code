import { CallError } from "@mythra/client";
import { describe, expect, it, vi } from "vitest";
import {
  applyPatch,
  depthChoices,
  depthFor,
  MAX_DEPTH,
  shownDepth,
  unlinkClaude,
} from "./config.ts";
import { saveInstructionFile } from "./data.ts";

describe("saving an instruction file", () => {
  it("never overwrites a file that changed since it was read", async () => {
    const write = vi.fn(async () => {
      throw new CallError("REVISION_CONFLICT", "AGENTS.md changed since it was read");
    });
    const args = {
      projectId: "prj_1" as never,
      relPath: "AGENTS.md",
      text: "mine",
      expectedRevision: "a".repeat(64),
    };
    const out = await saveInstructionFile(write, args);
    expect(out).toEqual({ kind: "conflict" });
    // One attempt, against the revision the user edited: no retry, no write without a revision.
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(args);
  });
});

describe("sub-agent depth (decisions/0008)", () => {
  it("is never offered or written above one level", () => {
    expect(MAX_DEPTH).toBe(1);
    expect(Math.max(...depthChoices())).toBe(1);
    expect(depthFor(true)).toBe(1);
    expect(depthFor(false)).toBe(0);
    // A project file asking for more still shows as one level, and flipping writes 1, not 3.
    expect(shownDepth(3)).toBe(1);
  });
});

describe("turning CLAUDE.md sync off", () => {
  it("replaces only the import, keeping Claude-only text below it", () => {
    const claude = "@AGENTS.md\n\n## Claude only\n- Use plan mode.\n";
    const agents = "# Rules\n- Run pnpm check.\n";
    expect(unlinkClaude(claude, agents)).toBe(
      "# Rules\n- Run pnpm check.\n\n## Claude only\n- Use plan mode.\n",
    );
    expect(unlinkClaude("# Own rules\n", agents)).toBeNull();
  });
});

describe("the personal override", () => {
  it("takes the project file's patch rules: null removes, objects merge", () => {
    const layer = { access: "full" as const, roles: { main: { model: "a", effort: "high" } } };
    expect(applyPatch(layer, { access: null, roles: { main: { effort: null } } })).toEqual({
      roles: { main: { model: "a" } },
    });
    expect(applyPatch(layer, { roles: { main: null } })).toEqual({ access: "full" });
  });
});
