// A repository's file must not give its agents more sub-agents or threads than the user allows, and
// the user's own limits must win (decisions/0018).
import type { AgentPreset, AgentSettingsLayer } from "@mythra/protocol";
import { expect, it } from "vitest";
import { ownLimitsAfter } from "./limits.ts";
import { BUILTIN_DEFAULTS, BUILTIN_PRESETS, resolveAgentConfig } from "./resolve.ts";

const claudeOnly: AgentPreset = {
  id: "claude",
  label: "Claude only",
  description: "",
  builtin: false,
  settings: { subagents: { allowedTargets: [{ provider: "claude", model: "opus" }] } },
};

const active = (maxActiveChildren: number) => ({ subagents: { maxActiveChildren } });

type Row = [
  why: string,
  file: AgentSettingsLayer,
  personal: AgentSettingsLayer,
  path: string,
  value: unknown,
  source: string,
  refused?: object,
];

it.each<Row>([
  ["the user's own", {}, active(2), "subagents.maxActiveChildren", 2, "personal"],
  ["the repo is stricter", active(3), {}, "subagents.maxActiveChildren", 3, "project"],
  ["the repo is looser", active(9), {}, "subagents.maxActiveChildren", 6, "builtin", active(9)],
  ["the user beats the repo", active(9), active(2), "subagents.maxActiveChildren", 2, "personal"],
  ["the user chose more", active(3), active(9), "subagents.maxActiveChildren", 9, "personal"],
  ["and the repo asks the same", active(9), active(9), "subagents.maxActiveChildren", 9, "project"],
  [
    "the repo names a loose preset",
    { preset: "autonomous" },
    {},
    "subagents.maxLaunchesPerRun",
    12,
    "builtin",
    { subagents: { maxLaunchesPerRun: 20 } },
  ],
  [
    "the repo can't switch launches back on",
    { followUps: { agentsMayLaunch: true } },
    { preset: "careful" },
    "followUps.agentsMayLaunch",
    false,
    "preset",
    { followUps: { agentsMayLaunch: true } },
  ],
  [
    "the repo can't add targets",
    { subagents: { allowedTargets: [{ provider: "claude" }, { provider: "codex" }] } },
    { preset: "claude" },
    "subagents.allowedTargets",
    [{ provider: "claude", model: "opus" }],
    "preset",
    { subagents: { allowedTargets: [{ provider: "claude" }, { provider: "codex" }] } },
  ],
  // One level is all anyone gets (decisions/0008), so there's nothing to allow.
  ["the repo wants depth", { subagents: { maxDepth: 3 } }, {}, "subagents.maxDepth", 1, "builtin"],
])("%s", (_why, project, personal, path, value, source, refused) => {
  const r = resolveAgentConfig({ project, personal, customPresets: [claudeOnly] });
  const [section, key] = path.split(".") as ["subagents", "maxDepth"];
  expect([r.effective[section][key], r.origins[path]?.source, r.refusedLimits]).toEqual([
    value,
    source,
    refused,
  ]);
});

it("keeps a limit the user raises for the project, and only that", () => {
  const after = (
    patch: Record<string, unknown>,
    file: AgentSettingsLayer,
    personal: AgentSettingsLayer = {},
  ) => ownLimitsAfter(patch, file, personal, BUILTIN_PRESETS, BUILTIN_DEFAULTS);
  expect(after(active(9), active(9))).toEqual(active(9));
  expect(after({ preset: "autonomous" }, { preset: "autonomous" })).toEqual({
    subagents: { maxLaunchesPerRun: 20 },
  });
  // Another setting accepts nothing the file already asked for.
  expect(after({ followUps: { maxPending: 3 } }, active(9))).toEqual({});
  // Lowering it, or clearing it, takes the loose one away; the user's own stricter one stays.
  expect(after(active(4), active(4), active(9))).toEqual({});
  expect(after({ subagents: null }, {}, active(9))).toEqual({});
  expect(after(active(9), active(9), active(2))).toEqual(active(2));
});
