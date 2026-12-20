// The layers a provider session gets from Relay's resolution (M3.6): native instruction files with
// their digest, the injected files, the skills index and the disabled-skills note, in the order the
// provider gets them. `relay.preview`, the session context and "What this agent sees" all read
// from here, so the three can't disagree.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { engine } from "@mythra/core";
import type { ContextPreview } from "@mythra/protocol";
import {
  BUILTIN_SKILL,
  type InstructionSource,
  type SeenSkill,
  type SkillRootKind,
  type WhatThisAgentSees,
} from "@mythra/relay";

type Layer = NonNullable<engine.SessionContext["layers"]>[number];
type Skill = NonNullable<engine.SessionContext["skills"]>[number];

export const sha256 = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

const ORIGIN: Record<SkillRootKind, "relay" | "user" | "project"> = {
  "claude-project": "project",
  "agents-project": "project",
  "claude-user": "user",
  "codex-home": "user",
  "agents-user": "user",
  "relay-agent": "relay",
  "relay-library": "relay",
};

const LAYER_KIND = {
  global: "globalInstructions",
  project: "projectInstructions",
  local: "localInstructions",
} as const;

const VIA: Record<InstructionSource, "user" | "relay" | "project"> = {
  "claude-user": "user",
  "codex-home": "user",
  "relay-global": "relay",
  project: "project",
};

export const SKILLS_INDEX_ID = "mythra:skills-index";

/** The engine-written block listing skills the provider doesn't find itself. */
function skillsBlock(sees: WhatThisAgentSees, disabled: ReadonlySet<string>): string | null {
  const index = sees.injection.skillsIndex.filter((s) => !disabled.has(s.name.toLowerCase()));
  if (index.length === 0) return null;
  const lines = index.map(
    (s) => `- ${s.name}${s.description ? `: ${s.description}` : ""} (${s.path})`,
  );
  return [
    "## Skills",
    "These skills are available. Read a skill's SKILL.md before you use it.",
    ...lines,
  ].join("\n");
}

function disabledBlock(sees: WhatThisAgentSees, disabled: ReadonlySet<string>): string | null {
  const names = sees.skills.filter((s) => disabled.has(s.name.toLowerCase())).map((s) => s.name);
  if (names.length === 0) return null;
  return `Don't use these skills in this project: ${[...new Set(names)].join(", ")}.`;
}

function block(id: string, kind: Layer["kind"], source: Layer["source"], text: string): Layer {
  return {
    id,
    kind,
    source,
    origin: "injected",
    bytes: Buffer.byteLength(text),
    digest: sha256(text),
    truncated: false,
    text,
  };
}

function skill(s: SeenSkill, disabled: ReadonlySet<string>): Skill {
  const off = disabled.has(s.name.toLowerCase());
  return {
    name: s.name,
    description: s.description ?? "",
    path: s.path,
    realPath: s.path,
    origin: s.name === BUILTIN_SKILL ? "builtin" : ORIGIN[s.source],
    invocation: s.invocation,
    visibility: off || s.load === "by-name" ? "hidden" : s.load,
    ...(s.conflicts[0] ? { duplicateOf: s.conflicts[0] } : {}),
    root: s.root,
    disabled: off,
  };
}

export interface RelayContext {
  layers: Layer[];
  skills: Skill[];
  /** The injected layers' text, in order: what the session's instructions get from Relay. */
  instructions: string[];
  /** Covers native files too, so an edited CLAUDE.md or AGENTS.md reopens the session. */
  digest: string;
  injectedBytes: number;
  problems: ContextPreview["problems"];
}

export async function relayContext(
  sees: WhatThisAgentSees,
  disabled: ReadonlySet<string>,
): Promise<RelayContext> {
  const layers: Layer[] = [];
  const problems: ContextPreview["problems"] = [];
  for (const l of sees.instructions) {
    if (l.omitted) {
      problems.push({ kind: "overCap", detail: `${l.path} is past the 256 KiB injection cap` });
      continue;
    }
    const bytes = await readFile(l.realPath).catch(() => null);
    if (!bytes) {
      problems.push({ kind: "unreadable", detail: `${l.path} can't be read` });
      continue;
    }
    layers.push({
      id: `file:${l.path}`,
      kind: LAYER_KIND[l.scope],
      source: { type: "file", path: l.path, via: VIA[l.source] },
      origin: l.native ? "native" : "injected",
      bytes: l.bytes,
      digest: sha256(l.injection ? l.injection.content : bytes),
      truncated: l.injection?.truncated ?? false,
      ...(l.injection ? { text: l.injection.content } : {}),
    });
  }
  const index = skillsBlock(sees, disabled);
  if (index) layers.push(block(SKILLS_INDEX_ID, "skillsIndex", { type: "mythra" }, index));
  const policy = disabledBlock(sees, disabled);
  if (policy) {
    const source = { type: "setting", setting: "disabledSkills" } as const;
    layers.push(block("mythra:skills-disabled", "skillPolicy", source, policy));
  }
  for (const s of sees.skills) {
    if (s.conflicts.length > 0) {
      problems.push({
        kind: "nameConflict",
        detail: `${s.name}: also at ${s.conflicts.join(", ")}`,
      });
    }
  }
  for (const p of sees.problems)
    problems.push({ kind: "unreadable", detail: `${p.path}: ${p.message}` });
  const instructions = layers.flatMap((l) => (l.origin === "injected" && l.text ? [l.text] : []));
  return {
    layers,
    skills: sees.skills.map((s) => skill(s, disabled)),
    instructions,
    digest: sha256(JSON.stringify(layers.map((l) => [l.id, l.digest]))),
    injectedBytes: sees.injection.instructionBytes + (index ? Buffer.byteLength(index) : 0),
    problems,
  };
}

/** The older `relay.preview` shape (the handoff briefing and the project page read it). */
export function toPreview(sees: WhatThisAgentSees, ctx: RelayContext): ContextPreview {
  const layers: ContextPreview["layers"] = [];
  for (const l of ctx.layers) {
    if (l.source.type !== "file" && l.kind !== "skillsIndex") continue;
    layers.push({
      kind: l.kind === "skillsIndex" ? "injected" : (l.kind as ContextPreview["layers"][0]["kind"]),
      path: l.source.type === "file" ? l.source.path : "mythra:skills-index",
      origin: l.origin,
      bytes: l.bytes,
      digest: l.digest,
      truncated: l.truncated,
    });
  }
  return {
    provider: sees.provider,
    isolated: sees.isolated,
    layers,
    skills: ctx.skills.map(({ root: _r, disabled: _d, ...s }) => s),
    injectedBytes: ctx.injectedBytes,
    problems: ctx.problems,
  };
}
