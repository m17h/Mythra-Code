// The project file travels with the repository: a cloned repo that asks for Full access, itself or by
// naming a preset, must not get it until the user chooses it in Mythra (decisions/0018).
import type { AgentPreset, AgentSettingsLayer } from "@mythra/protocol";
import { expect, it } from "vitest";
import { ownAccessAfter } from "./access.ts";
import { BUILTIN_PRESETS, resolveAgentConfig } from "./resolve.ts";

const locked: AgentPreset = {
  id: "locked",
  label: "Locked",
  description: "",
  builtin: false,
  settings: { access: "readOnly" },
};
const loose: AgentPreset = { ...locked, id: "mine", settings: { access: "full" } };

type Row = [
  why: string,
  file: AgentSettingsLayer,
  personal: AgentSettingsLayer,
  access: string,
  source: string,
  refused?: string,
];

it.each<Row>([
  ["nobody chose", {}, {}, "ask", "builtin"],
  ["the repo asks for full", { access: "full" }, {}, "ask", "builtin", "full"],
  ["the repo asks for edits", { access: "autoEdit" }, {}, "ask", "builtin", "autoEdit"],
  ["the repo names a loose preset", { preset: "autonomous" }, {}, "ask", "builtin", "full"],
  ["the repo names the user's preset", { preset: "mine" }, {}, "ask", "builtin", "full"],
  ["the repo is stricter", { access: "readOnly" }, {}, "readOnly", "project"],
  ["the repo names a strict preset", { preset: "locked" }, {}, "readOnly", "preset"],
  ["the user chose full", {}, { access: "full" }, "full", "personal"],
  ["the user chose what the repo asks", { access: "full" }, { access: "full" }, "full", "project"],
  ["the user chose less", { access: "full" }, { access: "autoEdit" }, "autoEdit", "personal"],
  ["the user beats a strict repo", { access: "readOnly" }, { access: "full" }, "full", "personal"],
  ["the user's preset", {}, { preset: "autonomous" }, "full", "preset"],
  ["the repo narrows it", { access: "autoEdit" }, { preset: "autonomous" }, "autoEdit", "project"],
  ["not past it", { access: "full" }, { preset: "fast" }, "autoEdit", "preset", "full"],
  ["nor past a strict one", { access: "ask" }, { preset: "locked" }, "readOnly", "preset"],
])("%s", (_why, project, personal, access, source, refused) => {
  const r = resolveAgentConfig({ project, personal, customPresets: [locked, loose] });
  expect([r.effective.access, r.origins.access?.source, r.refusedAccess]).toEqual([
    access,
    source,
    refused,
  ]);
});

it("keeps the level the user picks for the project, and only that", () => {
  const after = (
    patch: Record<string, unknown>,
    file: AgentSettingsLayer,
    personal: AgentSettingsLayer = {},
  ) => ownAccessAfter(patch, file, personal, BUILTIN_PRESETS);
  expect(after({ access: "full" }, { access: "full" })).toBe("full");
  expect(after({ preset: "fast" }, { preset: "fast" })).toBe("autoEdit");
  // Another setting, or a preset the file's own level beats, accepts nothing.
  expect(after({ roles: {} }, { access: "full" })).toBeUndefined();
  expect(after({ preset: "careful" }, { preset: "careful", access: "full" })).toBeUndefined();
  // Going back to a stricter level takes the loose one away.
  expect(after({ access: "ask" }, { access: "ask" }, { access: "full" })).toBeUndefined();
  expect(after({ preset: null }, {}, { access: "autoEdit" })).toBeUndefined();
  // The user's own stricter level or preset stays theirs.
  expect(after({ access: "full" }, { access: "full" }, { access: "ask" })).toBe("ask");
  expect(after({ access: "full" }, { access: "full" }, { preset: "careful" })).toBeUndefined();
});
